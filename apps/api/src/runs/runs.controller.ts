import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  CreateAssistedRunSchema,
  DispatchRunSchema,
  LinkAssistedPrSchema,
  RunListQuerySchema,
  RunsQuerySchema,
  type AssistedBriefResponse,
  type Run,
  type RunPatchProposal,
  type RunPatchProposalsResponse,
  type RunsResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import { writeAudit } from "../audit";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { hasOrgWideAccess, verifyProjectScope } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";
import { RunDispatchService, type RunRow, SELECT_RUN, toRunDto } from "./run-dispatch.service";

const NUMBER_RE = /^[1-9][0-9]{0,8}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;

@Controller()
export class RunsController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly runDispatchService: RunDispatchService,
  ) {}

  @RequirePermission("dispatch:execute")
  @Post("projects/:projectSlug/tasks/:number/dispatch")
  @HttpCode(201)
  async dispatch(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
    @Body() body: unknown,
  ): Promise<Run> {
    if (!NUMBER_RE.test(numberStr)) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
    const number = Number(numberStr);
    const input = parseOr422(DispatchRunSchema, body);
    const org = getOrg(req);
    const auth = getAuth(req);

    const rawKey = req.headers["idempotency-key"];
    let idempotencyKey: string | undefined;
    if (rawKey !== undefined) {
      if (Array.isArray(rawKey) || !IDEMPOTENCY_KEY_RE.test(rawKey)) {
        throw new UnprocessableEntityException({ statusCode: 422, message: "idempotency_key_invalid" });
      }
      idempotencyKey = rawKey;
    }

    const result = await this.runDispatchService.dispatch({
      orgId: org.orgId,
      userId: auth.userId,
      githubUserId: auth.githubUserId,
      roles: org.roles,
      projectSlug,
      taskNumber: number,
      workerSlug: input.workerSlug,
      idempotencyKey,
      requestId: (req.headers["x-request-id"] as string) ?? null,
    });

    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.run;
  }

  @RequirePermission("dispatch:execute")
  @Post("projects/:projectSlug/tasks/:number/assisted-runs")
  @HttpCode(201)
  async createAssistedRun(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
    @Body() body: unknown,
  ): Promise<Run> {
    if (!NUMBER_RE.test(numberStr)) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
    const number = Number(numberStr);
    const input = parseOr422(CreateAssistedRunSchema, body);
    const org = getOrg(req);
    const auth = getAuth(req);

    return this.runDispatchService.createAssistedRun({
      orgId: org.orgId,
      userId: auth.userId,
      githubUserId: auth.githubUserId,
      roles: org.roles,
      projectSlug,
      taskNumber: number,
      tool: input.tool,
      requestId: (req.headers["x-request-id"] as string) ?? null,
    });
  }

  @RequirePermission("run:read")
  @Get("projects/:projectSlug/tasks/:number/runs")
  async listForTask(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") numberStr: string,
    @Query() query: unknown,
  ): Promise<{ items: Run[]; limit: number; offset: number }> {
    if (!NUMBER_RE.test(numberStr)) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
    const number = Number(numberStr);
    const q = parseOr422(RunListQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);

    await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug,
    });

    // Verify project and task exist in org
    const taskRes = await this.pool.query<{ id: string }>(
      `SELECT t.id
         FROM tasks t
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
        WHERE t.org_id = $1 AND p.slug = $2 AND t.number = $3`,
      [org.orgId, projectSlug, number],
    );
    if (!taskRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
    const taskId = taskRes.rows[0].id;

    const r = await this.pool.query<RunRow>(
      `${SELECT_RUN}
        WHERE r.org_id = $1 AND r.task_id = $2 AND ($3::text IS NULL OR r.status = $3)
        ORDER BY r.queued_at DESC, r.id DESC
        LIMIT $4 OFFSET $5`,
      [org.orgId, taskId, q.status ?? null, q.limit, q.offset],
    );

    return { items: r.rows.map(toRunDto), limit: q.limit, offset: q.offset };
  }

  @RequirePermission("run:read")
  @Get("runs")
  async listRuns(@Req() req: Request, @Query() query: unknown): Promise<RunsResponse> {
    const q = parseOr422(RunsQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);

    const params: unknown[] = [org.orgId];
    const whereClauses: string[] = ["r.org_id = $1"];

    if (!hasOrgWideAccess(org.roles, "read")) {
      params.push(auth.userId);
      whereClauses.push(
        `EXISTS (
          SELECT 1 FROM project_assignments pa
           WHERE pa.org_id = r.org_id
             AND pa.project_id = p.id
             AND pa.user_id = $${params.length}
        )`,
      );
    }

    if (q.status && q.status.length > 0) {
      params.push(q.status);
      whereClauses.push(`r.status = ANY($${params.length}::text[])`);
    }

    if (q.project) {
      params.push(q.project);
      whereClauses.push(`p.slug = $${params.length}`);
    }

    if (q.worker) {
      params.push(q.worker);
      whereClauses.push(`w.slug = $${params.length}`);
    }

    const whereSql = whereClauses.join(" AND ");

    const countSql = `SELECT count(*)::int AS total
      FROM agent_runs r
      JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
      JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
      LEFT JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
     WHERE ${whereSql}`;

    const limitParamIndex = params.length + 1;
    const offsetParamIndex = params.length + 2;

    const dataSql = `${SELECT_RUN}
     WHERE ${whereSql}
     ORDER BY r.queued_at DESC, r.id
     LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}`;

    const [countRes, rowsRes] = await Promise.all([
      this.pool.query<{ total: number }>(countSql, params),
      this.pool.query<RunRow>(dataSql, [...params, q.limit, q.offset]),
    ]);

    const total = countRes.rows[0]?.total ?? 0;
    return {
      items: rowsRes.rows.map(toRunDto),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  @RequirePermission("run:read")
  @Get("runs/:id")
  async getRun(@Req() req: Request, @Param("id") id: string): Promise<Run> {
    const row = await this.requireReadableRun(req, id);
    return toRunDto(row);
  }

  @RequirePermission("run:read")
  @Get("runs/:id/patch-proposals")
  async listPatchProposals(@Req() req: Request, @Param("id") id: string): Promise<RunPatchProposalsResponse> {
    const org = getOrg(req);
    await this.requireReadableRun(req, id);

    const res = await this.pool.query<{
      id: string;
      run_id: string;
      summary: string;
      patch: string;
      touched_paths: string[];
      notes: string[];
      redacted: boolean;
      created_at: Date;
    }>(
      `SELECT id, run_id, summary, patch, touched_paths, notes, redacted, created_at
         FROM run_patch_proposals
        WHERE org_id = $1 AND run_id = $2
        ORDER BY created_at DESC, id DESC`,
      [org.orgId, id],
    );

    const items: RunPatchProposal[] = res.rows.map((p) => ({
      id: p.id,
      runId: p.run_id,
      summary: p.summary,
      patch: p.patch,
      touchedPaths: p.touched_paths,
      notes: p.notes,
      redacted: p.redacted,
      createdAt: p.created_at.toISOString(),
    }));
    return { items };
  }

  private async requireReadableRun(req: Request, id: string): Promise<RunRow & { project_id: string }> {
    if (!UUID_RE.test(id)) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const org = getOrg(req);
    const auth = getAuth(req);

    const r = await this.pool.query<RunRow & { project_id: string }>(
      `SELECT r.id, p.id AS project_id, p.slug AS project_slug, t.number AS task_number, w.slug AS worker_slug,
              r.execution_mode, r.assisted_tool, r.assisted_pr_url,
              r.status, r.attempt, r.queued_at, r.started_at, r.finished_at,
              r.output_summary, r.log, r.error_code,
              r.retry_of, r.retry_count, r.dead_lettered_at, r.dead_letter_reason,
              r.fix_review_id,
              acv.version AS agent_config_version,
              acv.model AS agent_config_version_model
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
         LEFT JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
         LEFT JOIN agent_config_versions acv ON acv.id = r.agent_config_version_id AND acv.org_id = r.org_id
        WHERE r.org_id = $1 AND r.id = $2`,
      [org.orgId, id],
    );
    if (!r.rows[0]) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });

    await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectId: r.rows[0].project_id,
    });

    return r.rows[0];
  }

  @RequirePermission("dispatch:execute")
  @HttpCode(200)
  @Post("runs/:id/cancel")
  async cancel(@Req() req: Request, @Param("id") id: string): Promise<Run> {
    if (!UUID_RE.test(id)) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const org = getOrg(req);
    const auth = getAuth(req);

    // Verify run exists in org
    const existing = await this.pool.query<{ id: string; status: string; task_number: number; project_id: string }>(
      `SELECT r.id, r.status, t.number AS task_number, p.id AS project_id
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
        WHERE r.org_id = $1 AND r.id = $2`,
      [org.orgId, id],
    );
    if (!existing.rows[0]) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const prev = existing.rows[0];

    await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectId: prev.project_id,
    });

    if (prev.status !== "QUEUED" && prev.status !== "RUNNING") {
      throw new ConflictException({ statusCode: 409, message: "run_not_cancellable" });
    }

    const updateRes = await this.pool.query<{ id: string }>(
      `UPDATE agent_runs
          SET status = 'CANCELLED', finished_at = now()
        WHERE org_id = $1 AND id = $2 AND status IN ('QUEUED', 'RUNNING')
       RETURNING id`,
      [org.orgId, id],
    );
    if (updateRes.rowCount === 0) {
      throw new ConflictException({ statusCode: 409, message: "run_not_cancellable" });
    }

    const fetchRes = await this.pool.query<RunRow>(
      `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
      [id, org.orgId],
    );
    const row = fetchRes.rows[0]!;

    await writeAudit(this.pool, {
      orgId: org.orgId,
      actorUserId: auth.userId,
      actorGithubUserId: auth.githubUserId,
      action: "run.cancelled",
      targetType: "agent_run",
      targetId: row.id,
      metadata: {
        runId: row.id,
        taskNumber: row.task_number,
        from: prev.status,
        to: "CANCELLED",
      },
    });

    return toRunDto(row);
  }

  @RequirePermission("run:read")
  @Get("runs/:id/assisted-brief")
  async getAssistedBrief(@Req() req: Request, @Param("id") id: string): Promise<AssistedBriefResponse> {
    if (!UUID_RE.test(id)) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const org = getOrg(req);
    const auth = getAuth(req);
    return this.runDispatchService.getAssistedBrief({
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      runId: id,
    });
  }

  @RequirePermission("dispatch:execute")
  @HttpCode(200)
  @Post("runs/:id/assisted-pr")
  async linkAssistedPr(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<Run> {
    if (!UUID_RE.test(id)) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });
    const input = parseOr422(LinkAssistedPrSchema, body);
    const org = getOrg(req);
    const auth = getAuth(req);
    return this.runDispatchService.linkAssistedPr({
      orgId: org.orgId,
      userId: auth.userId,
      githubUserId: auth.githubUserId,
      roles: org.roles,
      runId: id,
      prUrl: input.prUrl,
      requestId: (req.headers["x-request-id"] as string) ?? null,
    });
  }
}
