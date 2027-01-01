import { Inject, Injectable, Optional } from "@nestjs/common";
import type { RunStatus, WorkerType } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { parseApprovedContract } from "./coding-runner";
import { expireStaleToolApprovals } from "./run-agent.service";
import { isRemoteCodingDispatchEnabled } from "./remote-dispatch-gate";
import { computeRetryDecision, isBreakerOpen, isRetryableErrorCode } from "./retry-policy";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
/** ADR-013 §2.1: at most one sdk_agent run on the whole runner VPS until the spike has measured the load. */
export const SDK_AGENT_MAX_CONCURRENCY = 1;

export interface ClaimedRun {
  id: string;
  orgId: string;
  taskId: string;
  attempt: number;
  taskNumber: number;
  claimToken: string;
  leaseOwner?: string | null;
  leaseExpiresAt?: Date | null;
}

export interface CompleteRunInput {
  status: RunStatus;
  summary?: string | null;
  log?: string | null;
  errorCode?: string | null;
}

export interface CompleteRunResult {
  applied: boolean;
  status?: RunStatus;
}

export interface ReapedRun {
  id: string;
  orgId: string;
  taskNumber: number;
}

@Injectable()
export class RunQueue {
  // Inject APP_CONFIG optionally so direct `new RunQueue(pool)` callers and tests keep working
  // without wiring full AppConfig, failing closed for remote_coding retries when omitted.
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Optional() @Inject(APP_CONFIG) private readonly config?: Pick<AppConfig, "workerApi">,
  ) {}

  /**
   * Register a new worker instance in worker_instances.
   */
  async registerInstance(
    label: string,
    maxConcurrency = 1,
    orgId: string | null = null,
    runnerCredentialId: string | null = null,
  ): Promise<string> {
    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, max_concurrency, org_id, runner_credential_id, started_at, last_heartbeat_at)
       VALUES ($1, $2, $3, $4, now(), now())
       RETURNING id`,
      [label, maxConcurrency, orgId, runnerCredentialId],
    );
    return res.rows[0]!.id;
  }

  /**
   * Mark a worker instance as stopped.
   */
  async stopInstance(instanceId: string): Promise<void> {
    if (!UUID_RE.test(instanceId)) return;
    await this.pool.query(
      `UPDATE worker_instances
          SET stopped_at = now(), last_heartbeat_at = now()
        WHERE id = $1`,
      [instanceId],
    );
  }

  /**
   * Update heartbeat timestamp for a worker instance.
   */
  async heartbeatInstance(instanceId: string): Promise<boolean> {
    if (!UUID_RE.test(instanceId)) return false;
    const res = await this.pool.query(
      `UPDATE worker_instances
          SET last_heartbeat_at = now()
        WHERE id = $1 AND stopped_at IS NULL`,
      [instanceId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Claim one QUEUED run whose available_at <= now().
   * In 1 transaction:
   * 1. Concurrency check if instanceId provided: active leased runs < max_concurrency
   * 2. SELECT ... WHERE status='QUEUED' AND available_at <= now() AND the run's worker has type workerType
   *    (D6-6a: the mock loops claim only "mock" runs; only the Worker API claims "remote_coding" runs)
   *    ORDER BY available_at, queued_at, id
   *    LIMIT 1 FOR UPDATE OF r SKIP LOCKED
   * 3. UPDATE agent_runs SET status='RUNNING', started_at=now(), claim_token=gen_random_uuid(),
   *    [lease_owner=$2, lease_expires_at=now() + leaseMs]
   *    WHERE id=$1 AND status='QUEUED'
   */
  async claim(
    instanceId?: string,
    leaseMs?: number,
    maxConcurrency?: number,
    workerType: WorkerType = "mock",
    orgScope?: { orgId: string; orgMaxConcurrency?: number | null; globalMaxConcurrency?: number },
    /**
     * SDK-1: store the SHA-256 of an LLM proxy run token for the claimed run in the same transaction
     * (expires with the lease). Only used for sdk_agent claims, which always have an instance.
     */
    runToken?: { sha256: string },
  ): Promise<ClaimedRun | null> {
    if (instanceId && !UUID_RE.test(instanceId)) {
      return null;
    }
    if (runToken && (!instanceId || !SHA256_HEX_RE.test(runToken.sha256))) {
      return null;
    }
    if (orgScope && !UUID_RE.test(orgScope.orgId)) {
      return null;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      // Concurrency check when instanceId is provided
      if (instanceId) {
        // Lock the instance row: concurrent claims by the same instance are serialized, so the count
        // below always sees the previous claim (READ COMMITTED re-reads per statement). A stopped
        // instance never claims. A caller-supplied limit can only tighten the registered one.
        const instRes = await client.query<{ max_concurrency: number; org_id: string | null }>(
          `SELECT max_concurrency, org_id FROM worker_instances WHERE id = $1 AND stopped_at IS NULL FOR UPDATE`,
          [instanceId],
        );
        if (instRes.rows.length === 0) {
          await client.query("ROLLBACK");
          return null;
        }
        if (orgScope && instRes.rows[0]!.org_id !== orgScope.orgId) {
          await client.query("ROLLBACK");
          return null;
        }
        const registered = instRes.rows[0]!.max_concurrency;
        const limit = maxConcurrency === undefined ? registered : Math.min(maxConcurrency, registered);

        const countRes = await client.query<{ count: string }>(
          `SELECT count(*) AS count
             FROM agent_runs
            WHERE lease_owner = $1
              AND status = 'RUNNING'
              AND (lease_expires_at IS NULL OR lease_expires_at > now())`,
          [instanceId],
        );
        const activeCount = parseInt(countRes.rows[0]!.count, 10);
        if (activeCount >= limit) {
          await client.query("ROLLBACK");
          return null;
        }
      }

      if (orgScope) {
        // Serialize global/org concurrency checks across concurrent runner claims.
        await client.query("SELECT pg_advisory_xact_lock(904001)");
        const globalCap = orgScope.globalMaxConcurrency ?? 3;
        // The VPS-wide cap (ADR-009) covers every runner worker type: remote_coding and sdk_agent (ADR-013 §2.1).
        const globalRes = await client.query<{ count: string; sdk_count: string }>(
          `SELECT count(*) AS count, count(*) FILTER (WHERE w.type = 'sdk_agent') AS sdk_count
             FROM agent_runs r
             JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
            WHERE r.status = 'RUNNING'
              AND w.type IN ('remote_coding', 'sdk_agent')
              AND r.lease_owner IS NOT NULL
              AND (r.lease_expires_at IS NULL OR r.lease_expires_at > now())`,
        );
        if (parseInt(globalRes.rows[0]!.count, 10) >= globalCap) {
          await client.query("ROLLBACK");
          return null;
        }
        if (workerType === "sdk_agent" && parseInt(globalRes.rows[0]!.sdk_count, 10) >= SDK_AGENT_MAX_CONCURRENCY) {
          await client.query("ROLLBACK");
          return null;
        }

        if (orgScope.orgMaxConcurrency !== undefined && orgScope.orgMaxConcurrency !== null) {
          const orgRes = await client.query<{ count: string }>(
            `SELECT count(*) AS count
               FROM agent_runs r
               JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
              WHERE r.org_id = $1
                AND r.status = 'RUNNING'
                AND w.type IN ('remote_coding', 'sdk_agent')
                AND r.lease_owner IS NOT NULL
                AND (r.lease_expires_at IS NULL OR r.lease_expires_at > now())`,
            [orgScope.orgId],
          );
          if (parseInt(orgRes.rows[0]!.count, 10) >= orgScope.orgMaxConcurrency) {
            await client.query("ROLLBACK");
            return null;
          }
        }
      }

      const sel = await client.query<{
        id: string;
        org_id: string;
        task_id: string;
        attempt: number;
        task_number: number;
      }>(
        `SELECT r.id, r.org_id, r.task_id, r.attempt, t.number AS task_number
           FROM agent_runs r
           JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
           JOIN workers w ON w.id = r.worker_id AND w.org_id = r.org_id
          WHERE r.status = 'QUEUED'
            AND r.execution_mode = 'worker'
            AND r.available_at <= now()
            AND w.type = $1
            AND ($2::uuid IS NULL OR r.org_id = $2)
          ORDER BY r.available_at, r.queued_at, r.id
          LIMIT 1
          FOR UPDATE OF r SKIP LOCKED`,
        [workerType, orgScope?.orgId ?? null],
      );
      if (sel.rows.length === 0) {
        await client.query("ROLLBACK");
        return null;
      }
      const job = sel.rows[0]!;

      let upd;
      if (instanceId) {
        const leaseDurationMs = leaseMs ?? 30_000;
        upd = await client.query<{
          claim_token: string;
          lease_owner: string | null;
          lease_expires_at: Date | null;
        }>(
          `UPDATE agent_runs r
              SET status = 'RUNNING',
                  started_at = now(),
                  claim_token = gen_random_uuid(),
                  lease_owner = $2,
                  lease_expires_at = now() + ($3 || ' milliseconds')::interval,
                  agent_config_version_id = (
                    SELECT v.id
                      FROM tasks t
                      JOIN agent_config_versions v ON v.org_id = t.org_id AND v.agent_id = t.agent_id
                     WHERE t.id = r.task_id AND t.org_id = r.org_id
                     ORDER BY v.version DESC
                     LIMIT 1
                  )
            WHERE r.id = $1 AND r.status = 'QUEUED'
            RETURNING claim_token, lease_owner, lease_expires_at`,
          [job.id, instanceId, String(leaseDurationMs)],
        );
      } else {
        upd = await client.query<{
          claim_token: string;
          lease_owner: string | null;
          lease_expires_at: Date | null;
        }>(
          `UPDATE agent_runs r
              SET status = 'RUNNING',
                  started_at = now(),
                  claim_token = gen_random_uuid(),
                  agent_config_version_id = (
                    SELECT v.id
                      FROM tasks t
                      JOIN agent_config_versions v ON v.org_id = t.org_id AND v.agent_id = t.agent_id
                     WHERE t.id = r.task_id AND t.org_id = r.org_id
                     ORDER BY v.version DESC
                     LIMIT 1
                  )
            WHERE r.id = $1 AND r.status = 'QUEUED'
            RETURNING claim_token, lease_owner, lease_expires_at`,
          [job.id],
        );
      }

      if (upd.rows.length === 0) {
        await client.query("ROLLBACK");
        return null;
      }
      if (runToken) {
        await client.query(
          `INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [job.id, job.org_id, instanceId, runToken.sha256, upd.rows[0]!.lease_expires_at],
        );
      }
      await client.query("COMMIT");

      return {
        id: job.id,
        orgId: job.org_id,
        taskId: job.task_id,
        attempt: job.attempt,
        taskNumber: job.task_number,
        claimToken: upd.rows[0]!.claim_token,
        leaseOwner: upd.rows[0]!.lease_owner,
        leaseExpiresAt: upd.rows[0]!.lease_expires_at,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Renew the lease on an active RUNNING run.
   * Returns true if the lease was renewed, false if the run was lost (cancelled, reaped, or token mismatch).
   */
  async renewLease(
    instanceId: string,
    runId: string,
    claimToken: string,
    leaseMs: number,
  ): Promise<boolean> {
    if (!UUID_RE.test(instanceId) || !UUID_RE.test(runId) || !UUID_RE.test(claimToken)) {
      return false;
    }
    // SDK-1: an LLM proxy run token expires with the lease, so it is extended together with it (no-op for runs
    // without a token).
    const res = await this.pool.query<{ id: string }>(
      `WITH renewed AS (
         UPDATE agent_runs
            SET lease_expires_at = now() + ($1 || ' milliseconds')::interval
          WHERE id = $2
            AND lease_owner = $3
            AND claim_token = $4
            AND status = 'RUNNING'
          RETURNING id, org_id, lease_expires_at
       ), tokens AS (
         UPDATE run_llm_tokens t
            SET expires_at = renewed.lease_expires_at
           FROM renewed
          WHERE t.run_id = renewed.id
            AND t.org_id = renewed.org_id
            AND t.worker_instance_id = $3
            AND t.revoked_at IS NULL
       )
       SELECT id FROM renewed`,
      [String(leaseMs), runId, instanceId, claimToken],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Heartbeat for an instance and its currently held runs:
   * updates last_heartbeat_at on the instance, and renews leases for each active run.
   * Returns list of renewed runIds and lost runIds.
   */
  async heartbeat(
    instanceId: string,
    activeRuns: { runId: string; claimToken: string }[],
    leaseMs: number,
  ): Promise<{ renewed: string[]; lost: string[] }> {
    await this.heartbeatInstance(instanceId);
    const renewed: string[] = [];
    const lost: string[] = [];

    for (const run of activeRuns) {
      const ok = await this.renewLease(instanceId, run.runId, run.claimToken, leaseMs);
      if (ok) {
        renewed.push(run.runId);
      } else {
        lost.push(run.runId);
      }
    }
    return { renewed, lost };
  }

  /**
   * Reap orphaned runs whose lease has expired.
   * Atomic UPDATE ensures that only one worker can reap a given run and write its audit log.
   * Runs with lease_expires_at IS NULL (in-process old path) are ignored.
   */
  async reapExpiredRuns(): Promise<ReapedRun[]> {
    const reaped = await this.reapExpiredLeases();
    // SDK-2a (ADR-013 §2.5): tool approvals left pending for 30 minutes expire even when nobody polls them.
    await expireStaleToolApprovals(this.pool);
    return reaped;
  }

  private async reapExpiredLeases(): Promise<ReapedRun[]> {
    // The transitions and their audits commit together: an audit failure rolls the transitions back.
    return this.inTransaction(async (client) => {
      const res = await client.query<{
        id: string;
        org_id: string;
        task_id: string;
        worker_id: string;
        task_number: number;
        retry_count: number;
        created_by_user_id: string | null;
      }>(
        `UPDATE agent_runs r
            SET status = 'INTERRUPTED',
                finished_at = now(),
                error_code = 'lease_expired'
           FROM tasks t
          WHERE r.task_id = t.id
            AND r.org_id = t.org_id
            AND r.status = 'RUNNING'
            AND r.lease_expires_at IS NOT NULL
            AND r.lease_expires_at < now()
         RETURNING r.id, r.org_id, r.task_id, r.worker_id, t.number AS task_number,
                   r.retry_count, r.created_by_user_id`,
      );

      const reaped: ReapedRun[] = [];
      for (const row of res.rows) {
        await writeAudit(client, {
          orgId: row.org_id,
          action: "run.finished",
          targetType: "agent_run",
          targetId: row.id,
          metadata: {
            runId: row.id,
            taskNumber: row.task_number,
            from: "RUNNING",
            to: "INTERRUPTED",
            reason: "lease_expired",
          },
        });

        await this.handlePostCompletionRetry(client, {
          id: row.id,
          orgId: row.org_id,
          taskId: row.task_id,
          workerId: row.worker_id,
          taskNumber: row.task_number,
          retryCount: row.retry_count,
          createdByUserId: row.created_by_user_id,
          errorCode: "lease_expired",
          status: "INTERRUPTED",
        });

        reaped.push({ id: row.id, orgId: row.org_id, taskNumber: row.task_number });
      }
      return reaped;
    });
  }

  /**
   * Bootstrap recovery of unleased RUNNING runs (legacy/in-process path).
   * Runs each candidate in its own transaction, writing run.finished and scheduling
   * retry or dead-lettering if applicable.
   * Assisted runs (MO-16C) never hold a lease: a human works on them, so an API restart must not touch them.
   */
  async recoverUnleasedRuns(): Promise<void> {
    const candidates = await this.pool.query<{ id: string }>(
      `SELECT id FROM agent_runs
        WHERE status = 'RUNNING' AND lease_expires_at IS NULL AND execution_mode = 'worker'`,
    );

    for (const { id } of candidates.rows) {
      await this.inTransaction(async (client) => {
        const res = await client.query<{
          id: string;
          org_id: string;
          task_id: string;
          worker_id: string;
          task_number: number;
          retry_count: number;
          created_by_user_id: string | null;
        }>(
          `UPDATE agent_runs r
              SET status = 'INTERRUPTED',
                  finished_at = now(),
                  error_code = 'interrupted'
             FROM tasks t
            WHERE r.id = $1
              AND r.task_id = t.id
              AND r.org_id = t.org_id
              AND r.status = 'RUNNING'
              AND r.lease_expires_at IS NULL
              AND r.execution_mode = 'worker'
           RETURNING r.id, r.org_id, r.task_id, r.worker_id, t.number AS task_number,
                     r.retry_count, r.created_by_user_id`,
          [id],
        );

        if (res.rows.length === 0) return;
        const row = res.rows[0]!;

        await writeAudit(client, {
          orgId: row.org_id,
          action: "run.finished",
          targetType: "agent_run",
          targetId: row.id,
          metadata: {
            runId: row.id,
            taskNumber: row.task_number,
            from: "RUNNING",
            to: "INTERRUPTED",
            reason: "interrupted",
          },
        });

        await this.handlePostCompletionRetry(client, {
          id: row.id,
          orgId: row.org_id,
          taskId: row.task_id,
          workerId: row.worker_id,
          taskNumber: row.task_number,
          retryCount: row.retry_count,
          createdByUserId: row.created_by_user_id,
          errorCode: "interrupted",
          status: "INTERRUPTED",
        });
      });
    }
  }

  private async inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Complete a run with claim_token guard and idempotent audit logging.
   * Only write audit 'run.finished' when UPDATE actually changes 1 row.
   * Repeated calls (at-least-once) or wrong claim_token do not change anything,
   * write no audit, and return { applied: false }.
   */
  async complete(
    runId: string,
    claimToken: string,
    result: CompleteRunInput,
  ): Promise<CompleteRunResult> {
    if (!UUID_RE.test(runId) || !UUID_RE.test(claimToken)) {
      return { applied: false };
    }

    // The transition and its audit commit together (same rule as the reaper).
    return this.inTransaction(async (client): Promise<CompleteRunResult> => {
      const updateRes = await client.query<{
        id: string;
        org_id: string;
        task_id: string;
        worker_id: string;
        task_number: number;
        retry_count: number;
        created_by_user_id: string | null;
      }>(
        `UPDATE agent_runs r
            SET status = $3,
                finished_at = now(),
                output_summary = $4,
                log = $5,
                error_code = $6
           FROM tasks t
          WHERE r.id = $1
            AND r.task_id = t.id
            AND r.org_id = t.org_id
            AND r.status = 'RUNNING'
            AND r.claim_token = $2
          RETURNING r.id, r.org_id, r.task_id, r.worker_id, t.number AS task_number,
                    r.retry_count, r.created_by_user_id`,
        [runId, claimToken, result.status, result.summary ?? null, result.log ?? null, result.errorCode ?? null],
      );

      if (updateRes.rowCount && updateRes.rowCount > 0) {
        const row = updateRes.rows[0]!;
        await writeAudit(client, {
          orgId: row.org_id,
          action: "run.finished",
          targetType: "agent_run",
          targetId: row.id,
          metadata: {
            runId: row.id,
            taskNumber: row.task_number,
            from: "RUNNING",
            to: result.status,
            ...(result.errorCode ? { reason: result.errorCode } : {}),
          },
        });

        await this.handlePostCompletionRetry(client, {
          id: row.id,
          orgId: row.org_id,
          taskId: row.task_id,
          workerId: row.worker_id,
          taskNumber: row.task_number,
          retryCount: row.retry_count,
          createdByUserId: row.created_by_user_id,
          errorCode: result.errorCode ?? null,
          status: result.status,
        });

        return { applied: true, status: result.status };
      }

      return { applied: false };
    });
  }

  /**
   * Re-evaluate the dispatch gates of RunDispatchService.dispatchInTransaction for an automatic retry.
   * Returns the name of the first failing gate (same codes as the dispatch API), or null when dispatchable.
   * Keep in sync with RunDispatchService.dispatchInTransaction.
   */
  private async retryGateFailure(
    client: PoolClient,
    orgId: string,
    taskId: string,
    workerId: string,
  ): Promise<string | null> {
    const res = await client.query<{
      project_archived: boolean | null;
      task_status: string | null;
      blocked: boolean;
      worker_ok: boolean | null;
      worker_type: string | null;
      worker_project_ok: boolean | null;
      contract: unknown;
      contract_approved_sha256: string | null;
      agent_ok: boolean | null;
      provider_ok: boolean | null;
    }>(
      `SELECT p.archived_at IS NOT NULL AS project_archived,
              t.status AS task_status,
              EXISTS (
                SELECT 1 FROM task_dependencies td
                  JOIN tasks dt ON dt.id = td.depends_on_task_id
                 WHERE td.org_id = t.org_id AND td.project_id = t.project_id AND td.task_id = t.id
                   AND dt.status <> 'DONE'
              ) AS blocked,
              (w.id IS NOT NULL AND w.enabled AND w.type IN ('mock', 'remote_coding') AND w.archived_at IS NULL) AS worker_ok,
              w.type AS worker_type,
              (w.project_id IS NULL OR w.project_id = t.project_id) AS worker_project_ok,
              t.contract,
              t.contract_approved_sha256,
              (t.agent_id IS NULL OR (a.id IS NOT NULL AND a.enabled AND a.archived_at IS NULL)) AS agent_ok,
              (a.provider_account_id IS NULL
                 OR (pa.id IS NOT NULL AND pa.archived_at IS NULL AND pa.license_status = 'approved')) AS provider_ok
         FROM tasks t
         JOIN projects p ON p.id = t.project_id AND p.org_id = t.org_id
         LEFT JOIN workers w ON w.id = $3 AND w.org_id = t.org_id
         LEFT JOIN agents a ON a.id = t.agent_id AND a.org_id = t.org_id
         LEFT JOIN provider_accounts pa ON pa.id = a.provider_account_id AND pa.org_id = t.org_id
        WHERE t.id = $2 AND t.org_id = $1`,
      [orgId, taskId, workerId],
    );
    const g = res.rows[0];
    if (!g) return "task_not_found";
    if (g.project_archived) return "project_archived";
    if (g.task_status !== "TODO" && g.task_status !== "IN_PROGRESS") return "task_not_dispatchable";
    if (g.blocked) return "task_blocked";
    if (!g.worker_ok) return "worker_not_dispatchable";
    if (g.worker_type === "remote_coding" && !isRemoteCodingDispatchEnabled(this.config)) {
      return "remote_worker_disabled";
    }
    if (!g.worker_project_ok) return "worker_project_mismatch";
    if (g.worker_type === "remote_coding" && !parseApprovedContract(g.contract, g.contract_approved_sha256)) {
      return "contract_not_approved";
    }
    if (!g.agent_ok) return "agent_not_dispatchable";
    if (!g.provider_ok) return "provider_account_not_licensed";
    return null;
  }

  /**
   * Handle automatic retry, dead lettering, or circuit breaker evaluation in the same transaction
   * after a run transitions to a terminal error status.
   */
  private async handlePostCompletionRetry(
    client: PoolClient,
    run: {
      id: string;
      orgId: string;
      taskId: string;
      workerId: string;
      taskNumber: number;
      retryCount: number;
      createdByUserId: string | null;
      errorCode: string | null;
      status: RunStatus;
    },
  ): Promise<void> {
    if (!isRetryableErrorCode(run.errorCode)) {
      return;
    }

    // Circuit breaker: fetch 5 most recent finished runs of this worker (finished_at DESC), including this run
    // db_now: compare against the DB clock that wrote finished_at, not Node's clock (FIX-FLAKY-1).
    const breakerRes = await client.query<{ error_code: string | null; finished_at: Date; db_now: Date }>(
      `SELECT error_code, finished_at, now() AS db_now
         FROM agent_runs
        WHERE org_id = $1 AND worker_id = $2 AND finished_at IS NOT NULL
        ORDER BY finished_at DESC, id DESC
        LIMIT 5`,
      [run.orgId, run.workerId],
    );

    const recentRuns = breakerRes.rows.map((r) => ({
      errorCode: r.error_code,
      finishedAt: r.finished_at,
    }));

    const breakerOpen = isBreakerOpen(recentRuns, breakerRes.rows[0]?.db_now ?? new Date());

    const decision = computeRetryDecision(run.errorCode, run.retryCount, breakerOpen, {
      status: run.status,
    });

    if (decision.kind === "retry") {
      // Advisory transaction lock per org to serialize attempts, matching dispatch
      await client.query("SELECT pg_advisory_xact_lock(hashtext('runs:' || $1::text))", [run.orgId]);

      // A retry is a new dispatch made without a user: it must pass the same gates as POST .../runs
      // (project, task status, dependencies, worker, agent, provider licence). Anything that changed
      // since the original dispatch (licence revoked, worker disabled...) stops the retry — fail closed.
      const gate = await this.retryGateFailure(client, run.orgId, run.taskId, run.workerId);
      if (gate !== null) {
        await writeAudit(client, {
          orgId: run.orgId,
          action: "run.retry_skipped",
          targetType: "agent_run",
          targetId: run.id,
          metadata: { runId: run.id, taskNumber: run.taskNumber, reason: "not_dispatchable", gate },
        });
        return;
      }

      // Calculate next attempt for the task
      const attemptRes = await client.query<{ next_attempt: number }>(
        `SELECT COALESCE(MAX(attempt), 0) + 1 AS next_attempt
           FROM agent_runs
          WHERE org_id = $1 AND task_id = $2`,
        [run.orgId, run.taskId],
      );
      const nextAttempt = attemptRes.rows[0]?.next_attempt ?? 1;
      const nextRetryCount = run.retryCount + 1;
      const delayMs = decision.delayMs;

      // Retry is not blocked by queue_full or worker_busy checks:
      // the previous run has finished in the same transaction, and the total
      // number of retries is strictly bounded by the retry_count limit (<= 3).
      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO agent_runs (
           org_id, task_id, worker_id, status, attempt,
           retry_of, retry_count, available_at, created_by_user_id, idempotency_key
         )
         VALUES (
           $1, $2, $3, 'QUEUED', $4,
           $5, $6, now() + ($7 || ' milliseconds')::interval, $8, NULL
         )
         ON CONFLICT (retry_of) DO NOTHING
         RETURNING id`,
        [
          run.orgId,
          run.taskId,
          run.workerId,
          nextAttempt,
          run.id,
          nextRetryCount,
          String(delayMs),
          run.createdByUserId,
        ],
      );

      if (insertRes.rows.length > 0) {
        const newRunId = insertRes.rows[0]!.id;
        await writeAudit(client, {
          orgId: run.orgId,
          action: "run.retry_scheduled",
          targetType: "agent_run",
          targetId: newRunId,
          metadata: {
            runId: newRunId,
            retryOf: run.id,
            retryCount: nextRetryCount,
            delayMs,
            reason: run.errorCode,
          },
        });
      }
    } else if (decision.kind === "dead_letter") {
      await client.query(
        `UPDATE agent_runs
            SET dead_lettered_at = now(),
                dead_letter_reason = $2
          WHERE id = $1`,
        [run.id, decision.reason],
      );

      await writeAudit(client, {
        orgId: run.orgId,
        action: "run.dead_lettered",
        targetType: "agent_run",
        targetId: run.id,
        metadata: {
          runId: run.id,
          taskNumber: run.taskNumber,
          reason: decision.reason,
        },
      });
    }
  }
}
