import { Body, ConflictException, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req, Res } from "@nestjs/common";
import {
  redact,
  RunEventsQuerySchema,
  RunEventsStreamQuerySchema,
  ToolApprovalDecisionRequestSchema,
  type RunEventsResponse,
  type RunToolApproval,
  type RunToolApprovalsResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import { writeAudit } from "../audit";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { hasOrgWideAccess, verifyProjectScope, type ProjectAccess } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";
import {
  expireStaleToolApprovals,
  listRunEvents,
  loadRunInOrg,
  queryApprovals,
  syncAwaitingApproval,
  type ReadableRun,
} from "./run-agent.service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);
/** One SSE connection lasts at most this long (below the 30 s web proxy timeout); the browser reconnects with after=. */
export const SSE_MAX_MS = 25_000;
export const SSE_POLL_MS = 1000;
const SSE_PING_MS = 10_000;

/**
 * SDK-2a (ADR-013 §2.5, §2.6): user-facing tool approvals and run events (session auth, RBAC default deny).
 * The org always comes from the session; a run of another org is 404.
 */
@Controller()
export class RunAgentController {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  @RequirePermission("run:read")
  @Get("runs/:id/tool-approvals")
  async listForRun(@Req() req: Request, @Param("id") id: string): Promise<RunToolApprovalsResponse> {
    const run = await this.requireRun(req, id, "read");
    const org = getOrg(req);
    await expireStaleToolApprovals(this.pool, { orgId: org.orgId, runId: run.id });
    const items = await queryApprovals(this.pool, "a.org_id = $1 AND a.run_id = $2 ORDER BY a.requested_at DESC, a.id LIMIT 200", [
      org.orgId,
      run.id,
    ]);
    return { items };
  }

  /** Inbox: pending approvals of the active org that the user may decide (org-wide writers see every project). */
  @RequirePermission("run_tool_approval:decide")
  @Get("tool-approvals")
  async inbox(@Req() req: Request): Promise<RunToolApprovalsResponse> {
    const org = getOrg(req);
    const auth = getAuth(req);
    await expireStaleToolApprovals(this.pool, { orgId: org.orgId });
    const params: unknown[] = [org.orgId];
    let scope = "";
    if (!hasOrgWideAccess(org.roles, "write")) {
      params.push(auth.userId);
      scope = ` AND EXISTS (SELECT 1 FROM project_assignments pa
                     WHERE pa.org_id = a.org_id AND pa.project_id = p.id AND pa.user_id = $2 AND pa.access = 'write')`;
    }
    const items = await queryApprovals(
      this.pool,
      `a.org_id = $1 AND a.status = 'pending'${scope} ORDER BY a.requested_at, a.id LIMIT 200`,
      params,
    );
    return { items };
  }

  @RequirePermission("run_tool_approval:decide")
  @Post("runs/:id/tool-approvals/:approvalId/decision")
  @HttpCode(200)
  async decide(
    @Req() req: Request,
    @Param("id") id: string,
    @Param("approvalId") approvalId: string,
    @Body() body: unknown,
  ): Promise<RunToolApproval> {
    // The run is resolved in the session org first, so a run of another org is 404 whatever the body says.
    const run = await this.requireRun(req, id, "write");
    if (!UUID_RE.test(approvalId)) throw new NotFoundException({ statusCode: 404, message: "approval_not_found" });
    const input = parseOr422(ToolApprovalDecisionRequestSchema, body);
    const org = getOrg(req);
    const auth = getAuth(req);
    await expireStaleToolApprovals(this.pool, { orgId: org.orgId, runId: run.id });

    const existing = await this.pool.query<{ status: string; tool: string }>(
      "SELECT status, tool FROM run_tool_approvals WHERE id = $1 AND run_id = $2 AND org_id = $3",
      [approvalId, run.id, org.orgId],
    );
    const prev = existing.rows[0];
    if (!prev) throw new NotFoundException({ statusCode: 404, message: "approval_not_found" });

    const status = input.decision === "allow" ? "allowed" : "denied";
    const note = input.note ? redact(input.note).slice(0, 500) : null;
    const upd = await this.pool.query(
      `UPDATE run_tool_approvals
          SET status = $4, decided_by_github_user_id = $5, decided_at = now(), note = $6
        WHERE id = $1 AND run_id = $2 AND org_id = $3 AND status = 'pending'`,
      [approvalId, run.id, org.orgId, status, auth.githubUserId, note],
    );
    if ((upd.rowCount ?? 0) === 0) throw new ConflictException({ statusCode: 409, message: "approval_not_pending" });
    await syncAwaitingApproval(this.pool, run.id, org.orgId);

    await writeAudit(this.pool, {
      orgId: org.orgId,
      actorUserId: auth.userId,
      actorGithubUserId: auth.githubUserId,
      action: "run_tool_approval.decided",
      targetType: "run_tool_approval",
      targetId: approvalId,
      requestId: (req.headers["x-request-id"] as string | undefined)?.slice(0, 128) ?? null,
      metadata: { runId: run.id, approvalId, tool: prev.tool, decision: status, withNote: note !== null },
    });

    const items = await queryApprovals(this.pool, "a.org_id = $1 AND a.id = $2", [org.orgId, approvalId]);
    return items[0]!;
  }

  @RequirePermission("run:read")
  @Get("runs/:id/events")
  async listEvents(@Req() req: Request, @Param("id") id: string, @Query() query: unknown): Promise<RunEventsResponse> {
    const q = parseOr422(RunEventsQuerySchema, query ?? {});
    const run = await this.requireRun(req, id, "read");
    const items = await listRunEvents(this.pool, getOrg(req).orgId, run.id, q.after, q.limit);
    return { workerType: run.workerType, items, nextAfter: items.length ? items[items.length - 1]!.seq : q.after };
  }

  /**
   * Live events as text/event-stream. Each connection polls the database once a second for up to 25 s, then sends
   * `event: end` and closes; the browser reopens with `after=<last seq>`. `event: approvals` tells the page to reload
   * the approval queue. `end` carries `final: true` once the run is finished and every event was sent.
   */
  @RequirePermission("run:read")
  @Get("runs/:id/events/stream")
  async stream(@Req() req: Request, @Res() res: Response, @Param("id") id: string, @Query() query: unknown): Promise<void> {
    const q = parseOr422(RunEventsStreamQuerySchema, query ?? {});
    const run = await this.requireRun(req, id, "read");
    const orgId = getOrg(req).orgId;

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let closed = false;
    req.on("close", () => {
      closed = true;
    });
    const write = (chunk: string) => {
      if (!closed) res.write(chunk);
    };

    const started = Date.now();
    let lastPing = started;
    let after = q.after;
    let approvalsKey: string | null = null;
    write(": connected\n\n");
    try {
      while (!closed && Date.now() - started < SSE_MAX_MS) {
        const statusRes = await this.pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1 AND org_id = $2", [
          run.id,
          orgId,
        ]);
        const runStatus = statusRes.rows[0]?.status ?? "CANCELLED";
        const events = await listRunEvents(this.pool, orgId, run.id, after, 200);
        for (const e of events) {
          write(`id: ${e.seq}\nevent: run_event\ndata: ${JSON.stringify(e)}\n\n`);
          after = e.seq;
        }
        const ap = await this.pool.query<{ key: string; pending: number }>(
          `SELECT count(*)::text || ':' || coalesce(max(coalesce(decided_at, requested_at))::text, '') AS key,
                  count(*) FILTER (WHERE status = 'pending')::int AS pending
             FROM run_tool_approvals WHERE run_id = $1 AND org_id = $2`,
          [run.id, orgId],
        );
        const key = `${ap.rows[0]?.key ?? ""}|${runStatus}`;
        if (key !== approvalsKey) {
          write(`event: approvals\ndata: ${JSON.stringify({ pending: ap.rows[0]?.pending ?? 0, runStatus })}\n\n`);
          approvalsKey = key;
        }
        if (TERMINAL.has(runStatus) && events.length < 200) {
          write(`event: end\ndata: ${JSON.stringify({ final: true, after })}\n\n`);
          return;
        }
        if (Date.now() - lastPing >= SSE_PING_MS) {
          write(": ping\n\n");
          lastPing = Date.now();
        }
        await new Promise((resolve) => setTimeout(resolve, SSE_POLL_MS));
      }
      write(`event: end\ndata: ${JSON.stringify({ final: false, after })}\n\n`);
    } catch {
      // Headers are sent: report a generic error event (no details) and let the browser reconnect.
      write("event: error\ndata: {}\n\n");
    } finally {
      res.end();
    }
  }

  private async requireRun(req: Request, id: string, access: ProjectAccess): Promise<ReadableRun> {
    if (!UUID_RE.test(id)) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const org = getOrg(req);
    const auth = getAuth(req);
    const run = await loadRunInOrg(this.pool, org.orgId, id);
    if (!run) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: access,
      projectId: run.projectId,
    });
    return run;
  }
}
