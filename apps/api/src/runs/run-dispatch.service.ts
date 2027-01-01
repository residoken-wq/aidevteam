import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  GITHUB_PR_URL_RE,
  redact,
  type AssistedBriefResponse,
  type AssistedTool,
  type Run,
  type RunExecutionMode,
  type RunStatus,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { buildAssistedBrief } from "./assisted-brief";
import { parseApprovedContract } from "./coding-runner";
import { isRemoteCodingDispatchEnabled } from "./remote-dispatch-gate";

export interface RunRow {
  id: string;
  project_slug: string;
  task_number: number;
  worker_slug: string | null;
  execution_mode: RunExecutionMode;
  assisted_tool: AssistedTool | null;
  assisted_pr_url: string | null;
  status: RunStatus;
  attempt: number;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  output_summary: string | null;
  log: string | null;
  error_code: string | null;
  retry_of: string | null;
  retry_count: number;
  dead_lettered_at: Date | null;
  dead_letter_reason: "max_retries" | "circuit_open" | null;
  fix_review_id: string | null;
  agent_config_version: number | null;
  agent_config_version_model: string | null;
}

export const SELECT_RUN = `SELECT r.id, p.slug AS project_slug, t.number AS task_number, w.slug AS worker_slug,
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
                      LEFT JOIN agent_config_versions acv ON acv.id = r.agent_config_version_id AND acv.org_id = r.org_id`;

export const toRunDto = (r: RunRow): Run => ({
  id: r.id,
  projectSlug: r.project_slug,
  taskNumber: r.task_number,
  workerSlug: r.worker_slug ?? null,
  executionMode: r.execution_mode ?? "worker",
  assistedTool: r.assisted_tool ?? null,
  assistedPrUrl: r.assisted_pr_url ?? null,
  status: r.status,
  attempt: r.attempt,
  queuedAt: r.queued_at.toISOString(),
  startedAt: r.started_at ? r.started_at.toISOString() : null,
  finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
  outputSummary: r.output_summary ? redact(r.output_summary) : null,
  log: r.log ? redact(r.log) : null,
  errorCode: r.error_code,
  retryOf: r.retry_of ?? null,
  retryCount: r.retry_count ?? 0,
  deadLetteredAt: r.dead_lettered_at ? r.dead_lettered_at.toISOString() : null,
  deadLetterReason: r.dead_letter_reason ?? null,
  fixReviewId: r.fix_review_id ?? null,
  agentConfigVersion:
    r.agent_config_version !== null && r.agent_config_version !== undefined
      ? { version: r.agent_config_version, model: r.agent_config_version_model ?? null }
      : null,
});

export interface DispatchRunParams {
  orgId: string;
  userId: string;
  githubUserId: number;
  roles: readonly string[];
  projectSlug: string;
  taskNumber: number;
  workerSlug: string;
  idempotencyKey?: string;
  fixReviewId?: string | null;
  requestId?: string | null;
}

export interface DispatchRunResult {
  run: Run;
  created: boolean;
}

@Injectable()
export class RunDispatchService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async dispatch(params: DispatchRunParams): Promise<DispatchRunResult> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await this.dispatchInTransaction(client, params);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Shared dispatch gate + run creation logic executed inside an existing transaction.
   * Used by both POST .../dispatch and POST .../reviews/:reviewId/fix.
   */
  async dispatchInTransaction(client: PoolClient, params: DispatchRunParams): Promise<DispatchRunResult> {
    // Advisory lock per org to serialize queue checks and worker concurrency
    await client.query("SELECT pg_advisory_xact_lock(hashtext('runs:' || $1::text))", [params.orgId]);

    const projectScope = await verifyProjectScope({
      pool: client,
      orgId: params.orgId,
      userId: params.userId,
      roles: params.roles,
      requiredAccess: "write",
      projectSlug: params.projectSlug,
    });

    const projRes = await client.query<{ id: string }>(
      "SELECT id FROM projects WHERE org_id = $1 AND id = $2 AND archived_at IS NULL",
      [params.orgId, projectScope.id],
    );
    if (!projRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "project_not_found" });
    const projectId = projRes.rows[0].id;

    const taskRes = await client.query<{
      id: string;
      status: string;
      number: number;
      agent_id: string | null;
      contract: unknown;
      contract_approved_sha256: string | null;
    }>(
      `SELECT id, status, number, agent_id, contract, contract_approved_sha256
         FROM tasks
        WHERE org_id = $1 AND project_id = $2 AND number = $3`,
      [params.orgId, projectId, params.taskNumber],
    );
    if (!taskRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
    const task = taskRes.rows[0];

    const workerRes = await client.query<{ id: string; enabled: boolean; type: string; project_id: string | null }>(
      "SELECT id, enabled, type, project_id FROM workers WHERE org_id = $1 AND slug = $2 AND archived_at IS NULL",
      [params.orgId, params.workerSlug],
    );
    if (!workerRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "worker_not_found" });
    const worker = workerRes.rows[0];

    if (params.idempotencyKey) {
      const existingRes = await client.query<{ id: string; task_id: string; worker_id: string }>(
        "SELECT id, task_id, worker_id FROM agent_runs WHERE org_id = $1 AND idempotency_key = $2",
        [params.orgId, params.idempotencyKey],
      );
      if (existingRes.rows.length > 0) {
        const existing = existingRes.rows[0]!;
        if (existing.task_id === task.id && existing.worker_id === worker.id) {
          const fetchRes = await client.query<RunRow>(
            `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
            [existing.id, params.orgId],
          );
          return { run: toRunDto(fetchRes.rows[0]!), created: false };
        } else {
          throw new ConflictException({ statusCode: 409, message: "idempotency_key_reused" });
        }
      }
    }

    if (task.status !== "TODO" && task.status !== "IN_PROGRESS") {
      throw new ConflictException({ statusCode: 409, message: "task_not_dispatchable" });
    }

    const blockedRes = await client.query(
      `SELECT 1
         FROM task_dependencies td
         JOIN tasks dt ON dt.id = td.depends_on_task_id
        WHERE td.org_id = $1 AND td.project_id = $2 AND td.task_id = $3 AND dt.status <> 'DONE'
        LIMIT 1`,
      [params.orgId, projectId, task.id],
    );
    if ((blockedRes.rowCount ?? 0) > 0) {
      throw new ConflictException({ statusCode: 409, message: "task_blocked" });
    }

    // D6-6a: "remote_coding" runs wait in the queue until the remote worker claims them via the Worker API.
    if (!worker.enabled || (worker.type !== "mock" && worker.type !== "remote_coding")) {
      throw new ConflictException({ statusCode: 409, message: "worker_not_dispatchable" });
    }

    if (worker.type === "remote_coding" && !isRemoteCodingDispatchEnabled(this.config)) {
      throw new ConflictException({ statusCode: 409, message: "remote_worker_disabled" });
    }

    if (worker.project_id !== null && worker.project_id !== projectId) {
      throw new ConflictException({ statusCode: 409, message: "worker_project_mismatch" });
    }

    if (worker.type === "remote_coding" && !parseApprovedContract(task.contract, task.contract_approved_sha256)) {
      throw new UnprocessableEntityException({ statusCode: 422, message: "contract_not_approved" });
    }

    if (task.agent_id !== null) {
      const agentRes = await client.query<{
        id: string;
        enabled: boolean;
        archived_at: Date | null;
        provider_account_id: string | null;
        pa_archived_at: Date | null;
        pa_license_status: string | null;
      }>(
        `SELECT a.id, a.enabled, a.archived_at, a.provider_account_id,
                pa.archived_at AS pa_archived_at, pa.license_status AS pa_license_status
           FROM agents a
           LEFT JOIN provider_accounts pa ON pa.id = a.provider_account_id AND pa.org_id = a.org_id
          WHERE a.id = $1 AND a.org_id = $2`,
        [task.agent_id, params.orgId],
      );
      const agent = agentRes.rows[0];
      if (!agent || agent.archived_at !== null || !agent.enabled) {
        throw new ConflictException({ statusCode: 409, message: "agent_not_dispatchable" });
      }
      if (agent.provider_account_id !== null) {
        if (agent.pa_archived_at !== null || agent.pa_license_status !== "approved") {
          throw new ConflictException({ statusCode: 409, message: "provider_account_not_licensed" });
        }
      }
    }

    const queueRes = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM agent_runs WHERE org_id = $1 AND status = 'QUEUED'",
      [params.orgId],
    );
    if (queueRes.rows[0] && queueRes.rows[0].count >= 20) {
      throw new HttpException({ statusCode: 429, message: "queue_full" }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const activeTaskRunRes = await client.query<{ id: string }>(
      "SELECT id FROM agent_runs WHERE org_id = $1 AND task_id = $2 AND status IN ('QUEUED', 'RUNNING') LIMIT 1",
      [params.orgId, task.id],
    );
    if (activeTaskRunRes.rows.length > 0) {
      throw new ConflictException({ statusCode: 409, message: "task_run_active" });
    }

    const busyRes = await client.query<{ id: string }>(
      "SELECT id FROM agent_runs WHERE org_id = $1 AND worker_id = $2 AND status IN ('QUEUED', 'RUNNING') LIMIT 1",
      [params.orgId, worker.id],
    );
    if (busyRes.rows.length > 0) {
      throw new ConflictException({ statusCode: 409, message: "worker_busy" });
    }

    const attemptRes = await client.query<{ next_attempt: number }>(
      "SELECT COALESCE(MAX(attempt), 0) + 1 AS next_attempt FROM agent_runs WHERE org_id = $1 AND task_id = $2",
      [params.orgId, task.id],
    );
    const attempt = attemptRes.rows[0]?.next_attempt ?? 1;

    let runId: string;
    try {
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO agent_runs (
           org_id, task_id, worker_id, status, attempt, created_by_user_id, idempotency_key, fix_review_id
         )
         VALUES ($1, $2, $3, 'QUEUED', $4, $5, $6, $7)
         RETURNING id`,
        [
          params.orgId,
          task.id,
          worker.id,
          attempt,
          params.userId,
          params.idempotencyKey ?? null,
          params.fixReviewId ?? null,
        ],
      );
      runId = insertRes.rows[0]!.id;
    } catch (err: unknown) {
      const pgErr =
        typeof err === "object" && err !== null ? (err as { code?: string; constraint?: string }) : null;
      if (pgErr?.code === "23505") {
        if (pgErr.constraint === "agent_runs_one_active_per_task_uniq") {
          throw new ConflictException({ statusCode: 409, message: "task_run_active" });
        }
        if (params.idempotencyKey) {
          throw new ConflictException({ statusCode: 409, message: "idempotency_key_reused" });
        }
      }
      throw err;
    }

    const fetchRes = await client.query<RunRow>(
      `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
      [runId, params.orgId],
    );
    const row = fetchRes.rows[0]!;

    await writeAudit(client as unknown as Pool, {
      orgId: params.orgId,
      actorUserId: params.userId,
      actorGithubUserId: params.githubUserId,
      action: "run.dispatched",
      targetType: "agent_run",
      targetId: row.id,
      requestId: params.requestId ?? null,
      metadata: {
        runId: row.id,
        taskNumber: row.task_number,
        from: null,
        to: "QUEUED",
      },
    });

    return { run: toRunDto(row), created: true };
  }

  /**
   * MO-16C: Create an assisted run executed locally by a human (no worker, no LLM API call, no provider_usage).
   */
  async createAssistedRun(params: {
    orgId: string;
    userId: string;
    githubUserId: number;
    roles: readonly string[];
    projectSlug: string;
    taskNumber: number;
    tool: AssistedTool;
    requestId?: string | null;
  }): Promise<Run> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('runs:' || $1::text))", [params.orgId]);

      const projectScope = await verifyProjectScope({
        pool: client,
        orgId: params.orgId,
        userId: params.userId,
        roles: params.roles,
        requiredAccess: "write",
        projectSlug: params.projectSlug,
      });

      const projRes = await client.query<{ id: string }>(
        "SELECT id FROM projects WHERE org_id = $1 AND id = $2 AND archived_at IS NULL",
        [params.orgId, projectScope.id],
      );
      if (!projRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "project_not_found" });
      const projectId = projRes.rows[0].id;

      const taskRes = await client.query<{ id: string; status: string; number: number }>(
        `SELECT id, status, number
           FROM tasks
          WHERE org_id = $1 AND project_id = $2 AND number = $3`,
        [params.orgId, projectId, params.taskNumber],
      );
      if (!taskRes.rows[0]) throw new NotFoundException({ statusCode: 404, message: "task_not_found" });
      const task = taskRes.rows[0];

      if (task.status !== "TODO" && task.status !== "IN_PROGRESS") {
        throw new ConflictException({ statusCode: 409, message: "task_not_dispatchable" });
      }

      const blockedRes = await client.query(
        `SELECT 1
           FROM task_dependencies td
           JOIN tasks dt ON dt.id = td.depends_on_task_id
          WHERE td.org_id = $1 AND td.project_id = $2 AND td.task_id = $3 AND dt.status <> 'DONE'
          LIMIT 1`,
        [params.orgId, projectId, task.id],
      );
      if ((blockedRes.rowCount ?? 0) > 0) {
        throw new ConflictException({ statusCode: 409, message: "task_blocked" });
      }

      const activeTaskRunRes = await client.query<{ id: string }>(
        "SELECT id FROM agent_runs WHERE org_id = $1 AND task_id = $2 AND status IN ('QUEUED', 'RUNNING') LIMIT 1",
        [params.orgId, task.id],
      );
      if (activeTaskRunRes.rows.length > 0) {
        throw new ConflictException({ statusCode: 409, message: "task_run_active" });
      }

      const attemptRes = await client.query<{ next_attempt: number }>(
        "SELECT COALESCE(MAX(attempt), 0) + 1 AS next_attempt FROM agent_runs WHERE org_id = $1 AND task_id = $2",
        [params.orgId, task.id],
      );
      const attempt = attemptRes.rows[0]?.next_attempt ?? 1;

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO agent_runs (
           org_id, task_id, worker_id, execution_mode, assisted_tool, status, attempt, created_by_user_id
         )
         VALUES ($1, $2, NULL, 'assisted', $3, 'QUEUED', $4, $5)
         RETURNING id`,
        [params.orgId, task.id, params.tool, attempt, params.userId],
      );
      const runId = insertRes.rows[0]!.id;

      await client.query(
        `UPDATE agent_runs r
            SET status = 'RUNNING',
                started_at = now(),
                agent_config_version_id = (
                  SELECT v.id
                    FROM tasks t
                    JOIN agent_config_versions v ON v.org_id = t.org_id AND v.agent_id = t.agent_id
                   WHERE t.id = r.task_id AND t.org_id = r.org_id
                   ORDER BY v.version DESC
                   LIMIT 1
                )
          WHERE r.org_id = $1 AND r.id = $2 AND r.status = 'QUEUED'`,
        [params.orgId, runId],
      );

      if (task.status === "TODO") {
        await client.query(
          `UPDATE tasks
              SET status = 'IN_PROGRESS', updated_at = now()
            WHERE org_id = $1 AND id = $2 AND status = 'TODO'`,
          [params.orgId, task.id],
        );
      }

      const fetchRes = await client.query<RunRow>(
        `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
        [runId, params.orgId],
      );
      const row = fetchRes.rows[0]!;

      await writeAudit(client as unknown as Pool, {
        orgId: params.orgId,
        actorUserId: params.userId,
        actorGithubUserId: params.githubUserId,
        action: "run.assisted_created",
        targetType: "agent_run",
        targetId: row.id,
        requestId: params.requestId ?? null,
        metadata: {
          runId: row.id,
          taskNumber: row.task_number,
          tool: params.tool,
          executionMode: "assisted",
        },
      });

      await client.query("COMMIT");
      return toRunDto(row);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * MO-16C: Build a safe, redacted task brief for an assisted run (no secrets, no provider keys).
   */
  async getAssistedBrief(params: {
    orgId: string;
    userId: string;
    roles: readonly string[];
    runId: string;
  }): Promise<AssistedBriefResponse> {
    const res = await this.pool.query<{
      id: string;
      execution_mode: RunExecutionMode;
      assisted_tool: AssistedTool | null;
      project_id: string;
      project_slug: string;
      task_number: number;
      title: string;
      description: string | null;
      contract: unknown;
    }>(
      `SELECT r.id, r.execution_mode, r.assisted_tool,
              p.id AS project_id, p.slug AS project_slug,
              t.number AS task_number, t.title, t.description, t.contract
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
        WHERE r.org_id = $1 AND r.id = $2`,
      [params.orgId, params.runId],
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });

    await verifyProjectScope({
      pool: this.pool,
      orgId: params.orgId,
      userId: params.userId,
      roles: params.roles,
      requiredAccess: "read",
      projectId: row.project_id,
    });

    if (row.execution_mode !== "assisted" || !row.assisted_tool) {
      throw new ConflictException({ statusCode: 409, message: "run_not_assisted" });
    }

    const repoRes = await this.pool.query<{ full_name: string }>(
      `SELECT gr.full_name
         FROM project_repositories pr
         JOIN github_repositories gr ON gr.id = pr.repo_id
        WHERE pr.org_id = $1 AND pr.project_id = $2
        ORDER BY pr.created_at ASC
        LIMIT 1`,
      [params.orgId, row.project_id],
    );

    return buildAssistedBrief({
      runId: row.id,
      projectSlug: row.project_slug,
      taskNumber: row.task_number,
      tool: row.assisted_tool,
      repoFullName: repoRes.rows[0]?.full_name ?? null,
      title: row.title,
      description: row.description,
      contract: row.contract,
    });
  }

  /**
   * MO-16C: Link a GitHub PR URL to an assisted run, verify it belongs to the project's bound repo,
   * move the run to SUCCEEDED, and move the task to IN_REVIEW if IN_PROGRESS.
   */
  async linkAssistedPr(params: {
    orgId: string;
    userId: string;
    githubUserId: number;
    roles: readonly string[];
    runId: string;
    prUrl: string;
    requestId?: string | null;
  }): Promise<Run> {
    const runMetaRes = await this.pool.query<{
      id: string;
      status: RunStatus;
      execution_mode: RunExecutionMode;
      project_id: string;
      task_id: string;
      task_number: number;
      task_status: string;
    }>(
      `SELECT r.id, r.status, r.execution_mode,
              p.id AS project_id, t.id AS task_id, t.number AS task_number, t.status AS task_status
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
        WHERE r.org_id = $1 AND r.id = $2`,
      [params.orgId, params.runId],
    );
    const runMeta = runMetaRes.rows[0];
    if (!runMeta) throw new NotFoundException({ statusCode: 404, message: "run_not_found" });

    await verifyProjectScope({
      pool: this.pool,
      orgId: params.orgId,
      userId: params.userId,
      roles: params.roles,
      requiredAccess: "write",
      projectId: runMeta.project_id,
    });

    if (runMeta.execution_mode !== "assisted") {
      throw new ConflictException({ statusCode: 409, message: "run_not_assisted" });
    }
    if (runMeta.status !== "RUNNING") {
      throw new ConflictException({ statusCode: 409, message: "run_not_linkable" });
    }

    const rejectWithAudit = async (reason: string, message: string): Promise<never> => {
      await writeAudit(this.pool, {
        orgId: params.orgId,
        actorUserId: params.userId,
        actorGithubUserId: params.githubUserId,
        action: "run.assisted_pr_rejected",
        targetType: "agent_run",
        targetId: runMeta.id,
        requestId: params.requestId ?? null,
        metadata: {
          runId: runMeta.id,
          taskNumber: runMeta.task_number,
          reason,
        },
      });
      throw new UnprocessableEntityException({ statusCode: 422, message, reason });
    };

    const match = GITHUB_PR_URL_RE.exec(params.prUrl.trim());
    if (!match) {
      return rejectWithAudit("malformed_pr_url", "invalid_pr_url");
    }

    const [, owner, repo, prNumberStr] = match;
    const submittedFullName = `${owner}/${repo}`;

    const reposRes = await this.pool.query<{ full_name: string }>(
      `SELECT gr.full_name
         FROM project_repositories pr
         JOIN github_repositories gr ON gr.id = pr.repo_id
        WHERE pr.org_id = $1 AND pr.project_id = $2`,
      [params.orgId, runMeta.project_id],
    );
    if (reposRes.rows.length === 0) {
      return rejectWithAudit("project_repo_not_linked", "project_repo_not_linked");
    }

    const matchedRepo = reposRes.rows.find(
      (r) => r.full_name.toLowerCase() === submittedFullName.toLowerCase(),
    );
    if (!matchedRepo) {
      return rejectWithAudit("repo_mismatch", "pr_repo_mismatch");
    }

    const normalizedPrUrl = `https://github.com/${matchedRepo.full_name}/pull/${prNumberStr}`;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const updRes = await client.query<{ id: string }>(
        `UPDATE agent_runs
            SET status = 'SUCCEEDED',
                finished_at = now(),
                assisted_pr_url = $3,
                output_summary = $4
          WHERE org_id = $1 AND id = $2 AND status = 'RUNNING' AND execution_mode = 'assisted'
         RETURNING id`,
        [params.orgId, runMeta.id, normalizedPrUrl, `PR linked: ${normalizedPrUrl}`],
      );
      if (updRes.rowCount === 0) {
        throw new ConflictException({ statusCode: 409, message: "run_not_linkable" });
      }

      if (runMeta.task_status === "IN_PROGRESS") {
        await client.query(
          `UPDATE tasks
              SET status = 'IN_REVIEW', updated_at = now()
            WHERE org_id = $1 AND id = $2 AND status = 'IN_PROGRESS'`,
          [params.orgId, runMeta.task_id],
        );
      }

      const fetchRes = await client.query<RunRow>(
        `${SELECT_RUN} WHERE r.id = $1 AND r.org_id = $2`,
        [runMeta.id, params.orgId],
      );
      const row = fetchRes.rows[0]!;

      await writeAudit(client as unknown as Pool, {
        orgId: params.orgId,
        actorUserId: params.userId,
        actorGithubUserId: params.githubUserId,
        action: "run.assisted_pr_linked",
        targetType: "agent_run",
        targetId: row.id,
        requestId: params.requestId ?? null,
        metadata: {
          runId: row.id,
          taskNumber: row.task_number,
          prNumber: Number(prNumberStr),
          repo: matchedRepo.full_name,
        },
      });

      await client.query("COMMIT");
      return toRunDto(row);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
