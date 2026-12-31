import { ConflictException, NotFoundException } from "@nestjs/common";
import {
  redact,
  redactDeep,
  RUN_EVENT_MAX_PAYLOAD_BYTES,
  RUN_EVENT_MAX_PER_RUN,
  TOOL_APPROVAL_INPUT_SUMMARY_MAX,
  TOOL_APPROVAL_TTL_MS,
  type RunEvent,
  type RunEventKind,
  type RunToolApproval,
  type ToolApprovalStatus,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";

/**
 * SDK-2a (ADR-013 §2.5, §2.6): shared logic for tool approvals and run events of sdk_agent runs, and the milestones of
 * remote_coding runs (RUN-PROGRESS-1).
 * Every query is filtered by org_id; callers pass the org from the session or the runner credential, never from a body.
 */

const TTL_SQL = `interval '${TOOL_APPROVAL_TTL_MS / 1000} seconds'`;

export interface HeldRun {
  runId: string;
  orgId: string;
  instanceId: string;
  claimToken: string;
}

/**
 * The calling instance must hold the run (lease owner + claim token) and the run's worker must be `sdk_agent`, or
 * another type the caller allows. `requireRunning` is false for reads so a runner still learns the final status of an
 * approval after a cancel.
 */
export async function assertHeldSdkRun(
  pool: Pool,
  held: HeldRun,
  requireRunning: boolean,
  allowedTypes: readonly string[] = ["sdk_agent"],
): Promise<void> {
  const r = await pool.query<{ status: string; worker_type: string; lease_owner: string | null; claim_token: string | null }>(
    `SELECT r.status, w.type AS worker_type, r.lease_owner, r.claim_token
       FROM agent_runs r
       JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
      WHERE r.id = $1 AND r.org_id = $2`,
    [held.runId, held.orgId],
  );
  const row = r.rows[0];
  if (!row) throw new NotFoundException();
  if (!allowedTypes.includes(row.worker_type)) throw new ConflictException({ statusCode: 409, message: "run_not_sdk_agent" });
  if (row.lease_owner !== held.instanceId || row.claim_token !== held.claimToken) {
    throw new ConflictException({ statusCode: 409, message: "run_not_held" });
  }
  if (requireRunning && row.status !== "RUNNING") throw new ConflictException({ statusCode: 409, message: "run_not_running" });
}

/** awaiting_approval_since = oldest pending request of the run, or NULL when none is pending. */
export async function syncAwaitingApproval(pool: Pool | PoolClient, runId: string, orgId: string): Promise<void> {
  await pool.query(
    `UPDATE agent_runs r
        SET awaiting_approval_since = (
          SELECT min(a.requested_at) FROM run_tool_approvals a
           WHERE a.run_id = r.id AND a.org_id = r.org_id AND a.status = 'pending'
        )
      WHERE r.id = $1 AND r.org_id = $2`,
    [runId, orgId],
  );
}

/**
 * Pending approvals older than 30 minutes become `expired` (note `timeout`). Called by the reaper loop (all orgs),
 * by the worker long-poll (one run) and before user listings (one org), so a stale request never looks decidable.
 */
export async function expireStaleToolApprovals(
  pool: Pool | PoolClient,
  scope: { orgId?: string; runId?: string } = {},
): Promise<number> {
  const res = await pool.query<{ id: string; run_id: string; org_id: string; tool: string }>(
    `UPDATE run_tool_approvals
        SET status = 'expired', decided_at = now(), note = 'timeout'
      WHERE status = 'pending'
        AND requested_at < now() - ${TTL_SQL}
        AND ($1::uuid IS NULL OR org_id = $1)
        AND ($2::uuid IS NULL OR run_id = $2)
      RETURNING id, run_id, org_id, tool`,
    [scope.orgId ?? null, scope.runId ?? null],
  );
  const runs = new Map<string, string>();
  for (const row of res.rows) {
    runs.set(row.run_id, row.org_id);
    await writeAudit(pool, {
      orgId: row.org_id,
      action: "run_tool_approval.expired",
      targetType: "run_tool_approval",
      targetId: row.id,
      metadata: { runId: row.run_id, approvalId: row.id, tool: row.tool, reason: "timeout" },
    });
  }
  for (const [runId, orgId] of runs) await syncAwaitingApproval(pool, runId, orgId);
  return res.rowCount ?? 0;
}

/** At most this many pending approvals per run (parallel tool calls); more is a runner bug → 409. */
export const MAX_PENDING_APPROVALS_PER_RUN = 5;

export async function createToolApproval(
  pool: Pool,
  held: HeldRun,
  input: { tool: string; inputSummary: string; reason?: string },
): Promise<{ id: string; expiresAt: string }> {
  const parts = [redact(input.inputSummary)];
  if (input.reason) parts.push(`Lý do: ${redact(input.reason)}`);
  const summary = parts.join("\n").slice(0, TOOL_APPROVAL_INPUT_SUMMARY_MAX);
  // The pending cap is checked and the row inserted in one statement, so two parallel requests cannot pass it together
  // beyond a small race window that the cap tolerates.
  const res = await pool.query<{ id: string; requested_at: Date }>(
    `INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary)
     SELECT $1, $2, $3, $4
      WHERE (SELECT count(*) FROM run_tool_approvals WHERE run_id = $1 AND org_id = $2 AND status = 'pending') < $5
     RETURNING id, requested_at`,
    [held.runId, held.orgId, input.tool, summary, MAX_PENDING_APPROVALS_PER_RUN],
  );
  const row = res.rows[0];
  if (!row) throw new ConflictException({ statusCode: 409, message: "too_many_pending_approvals" });
  await syncAwaitingApproval(pool, held.runId, held.orgId);
  await writeAudit(pool, {
    orgId: held.orgId,
    action: "run_tool_approval.requested",
    targetType: "run_tool_approval",
    targetId: row.id,
    metadata: { runId: held.runId, approvalId: row.id, tool: input.tool, instanceId: held.instanceId },
  });
  return { id: row.id, expiresAt: new Date(row.requested_at.getTime() + TOOL_APPROVAL_TTL_MS).toISOString() };
}

export async function readToolApprovalStatus(
  pool: Pool,
  orgId: string,
  runId: string,
  approvalId: string,
): Promise<{ id: string; status: ToolApprovalStatus; decidedAt: string | null; note: string | null } | null> {
  const r = await pool.query<{ id: string; status: ToolApprovalStatus; decided_at: Date | null; note: string | null }>(
    "SELECT id, status, decided_at, note FROM run_tool_approvals WHERE id = $1 AND run_id = $2 AND org_id = $3",
    [approvalId, runId, orgId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { id: row.id, status: row.status, decidedAt: row.decided_at?.toISOString() ?? null, note: row.note };
}

// ---------- events ----------

/**
 * Redact the payload (redactDeep: strings scrubbed, sensitive keys replaced) and keep it within 8 KB of UTF-8 JSON.
 * A larger payload is replaced by `{ preview: <cut JSON text> }` and flagged truncated.
 */
export function prepareEventPayload(payload: Record<string, unknown>): { payload: Record<string, unknown>; truncated: boolean } {
  const redacted = redactDeep(payload);
  const obj = redacted !== null && typeof redacted === "object" && !Array.isArray(redacted) ? (redacted as Record<string, unknown>) : {};
  const json = JSON.stringify(obj);
  if (Buffer.byteLength(json, "utf8") <= RUN_EVENT_MAX_PAYLOAD_BYTES) return { payload: obj, truncated: false };
  let budget = RUN_EVENT_MAX_PAYLOAD_BYTES - 64;
  for (;;) {
    const preview = Buffer.from(json, "utf8").subarray(0, budget).toString("utf8").replace(/\uFFFD+$/, "");
    const out = { preview };
    if (Buffer.byteLength(JSON.stringify(out), "utf8") <= RUN_EVENT_MAX_PAYLOAD_BYTES) return { payload: out, truncated: true };
    budget = Math.floor(budget * 0.8);
  }
}

/**
 * The run row is locked (FOR SHARE) and checked again in the statement that inserts, so a cancel, finish or lease loss
 * committed in between wins and nothing is written after the run is settled.
 */
export async function appendRunEvents(
  pool: Pool,
  held: HeldRun,
  events: { seq: number; kind: RunEventKind; payload: Record<string, unknown> }[],
): Promise<{ accepted: number; duplicates: number; truncated: number }> {
  const count = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM run_events WHERE run_id = $1 AND org_id = $2", [
    held.runId,
    held.orgId,
  ]);
  if ((count.rows[0]?.n ?? 0) + events.length > RUN_EVENT_MAX_PER_RUN) {
    throw new ConflictException({ statusCode: 409, message: "run_events_limit" });
  }
  const prepared = events.map((e) => ({ ...e, ...prepareEventPayload(e.payload) }));
  const res = await pool.query<{ held: number; accepted: number; truncated: number }>(
    `WITH held AS (
       SELECT id FROM agent_runs
        WHERE id = $1 AND org_id = $2 AND status = 'RUNNING' AND lease_owner = $7 AND claim_token = $8
        FOR SHARE
     ), inserted AS (
       INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted, truncated)
       SELECT held.id, $2, e.seq, e.kind, e.payload, e.truncated
         FROM held, unnest($3::int[], $4::text[], $5::jsonb[], $6::bool[]) AS e(seq, kind, payload, truncated)
       ON CONFLICT (run_id, seq) DO NOTHING
       RETURNING truncated
     )
     SELECT (SELECT count(*)::int FROM held) AS held,
            (SELECT count(*)::int FROM inserted) AS accepted,
            (SELECT count(*) FILTER (WHERE truncated)::int FROM inserted) AS truncated`,
    [
      held.runId,
      held.orgId,
      prepared.map((e) => e.seq),
      prepared.map((e) => e.kind),
      prepared.map((e) => JSON.stringify(e.payload)),
      prepared.map((e) => e.truncated),
      held.instanceId,
      held.claimToken,
    ],
  );
  const row = res.rows[0]!;
  if (row.held === 0) throw new ConflictException({ statusCode: 409, message: "run_not_running" });
  return { accepted: row.accepted, duplicates: events.length - row.accepted, truncated: row.truncated };
}

export async function listRunEvents(pool: Pool, orgId: string, runId: string, after: number, limit: number): Promise<RunEvent[]> {
  const r = await pool.query<{ seq: number; kind: RunEventKind; payload_redacted: Record<string, unknown>; truncated: boolean; created_at: Date }>(
    `SELECT seq, kind, payload_redacted, truncated, created_at FROM run_events
      WHERE org_id = $1 AND run_id = $2 AND seq > $3
      ORDER BY seq LIMIT $4`,
    [orgId, runId, after, limit],
  );
  return r.rows.map((e) => ({
    seq: e.seq,
    kind: e.kind,
    payload: e.payload_redacted,
    truncated: e.truncated,
    createdAt: e.created_at.toISOString(),
  }));
}

// ---------- user-facing reads ----------

export interface ReadableRun {
  id: string;
  projectId: string;
  projectSlug: string;
  taskNumber: number;
  status: string;
  workerType: string;
}

/** Worker type of a run of `orgId`, or null. */
export async function loadRunWorkerType(pool: Pool, orgId: string, runId: string): Promise<string | null> {
  const r = await pool.query<{ type: string }>(
    `SELECT w.type FROM agent_runs r JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
      WHERE r.id = $1 AND r.org_id = $2`,
    [runId, orgId],
  );
  return r.rows[0]?.type ?? null;
}

/** Run of the session org (404 otherwise); the caller applies verifyProjectScope on projectId. */
export async function loadRunInOrg(pool: Pool, orgId: string, runId: string): Promise<ReadableRun | null> {
  const r = await pool.query<{ id: string; project_id: string; project_slug: string; task_number: number; status: string; worker_type: string }>(
    `SELECT r.id, p.id AS project_id, p.slug AS project_slug, t.number AS task_number, r.status, w.type AS worker_type
       FROM agent_runs r
       JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
       JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
       JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
      WHERE r.org_id = $1 AND r.id = $2`,
    [orgId, runId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    projectSlug: row.project_slug,
    taskNumber: row.task_number,
    status: row.status,
    workerType: row.worker_type,
  };
}

interface ApprovalRow {
  id: string;
  run_id: string;
  project_slug: string;
  task_number: number;
  tool: string;
  input_summary: string;
  status: ToolApprovalStatus;
  requested_at: Date;
  decided_by_github_user_id: string | null;
  decided_at: Date | null;
  note: string | null;
}

export const SELECT_APPROVAL = `SELECT a.id, a.run_id, p.slug AS project_slug, t.number AS task_number, a.tool, a.input_summary,
              a.status, a.requested_at, a.decided_by_github_user_id::text, a.decided_at, a.note
         FROM run_tool_approvals a
         JOIN agent_runs r ON r.id = a.run_id AND r.org_id = a.org_id
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id`;

export function toApprovalDto(row: ApprovalRow): RunToolApproval {
  return {
    id: row.id,
    runId: row.run_id,
    projectSlug: row.project_slug,
    taskNumber: row.task_number,
    tool: row.tool,
    inputSummary: row.input_summary,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    expiresAt: new Date(row.requested_at.getTime() + TOOL_APPROVAL_TTL_MS).toISOString(),
    decidedByGithubUserId: row.decided_by_github_user_id === null ? null : Number(row.decided_by_github_user_id),
    decidedAt: row.decided_at?.toISOString() ?? null,
    note: row.note,
  };
}

export async function queryApprovals(pool: Pool, whereSql: string, params: unknown[]): Promise<RunToolApproval[]> {
  const r = await pool.query<ApprovalRow>(`${SELECT_APPROVAL} WHERE ${whereSql}`, params);
  return r.rows.map(toApprovalDto);
}
