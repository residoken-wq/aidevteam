import { Inject, Injectable } from "@nestjs/common";
import type { RunStatus } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { DB_POOL } from "../tokens";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  /**
   * Register a new worker instance in worker_instances.
   */
  async registerInstance(label: string, maxConcurrency = 1): Promise<string> {
    const res = await this.pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, max_concurrency, started_at, last_heartbeat_at)
       VALUES ($1, $2, now(), now())
       RETURNING id`,
      [label, maxConcurrency],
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
   * 2. SELECT ... WHERE status='QUEUED' AND available_at <= now()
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
  ): Promise<ClaimedRun | null> {
    if (instanceId && !UUID_RE.test(instanceId)) {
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
        const instRes = await client.query<{ max_concurrency: number }>(
          `SELECT max_concurrency FROM worker_instances WHERE id = $1 AND stopped_at IS NULL FOR UPDATE`,
          [instanceId],
        );
        if (instRes.rows.length === 0) {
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
          WHERE r.status = 'QUEUED' AND r.available_at <= now()
          ORDER BY r.available_at, r.queued_at, r.id
          LIMIT 1
          FOR UPDATE OF r SKIP LOCKED`,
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
          `UPDATE agent_runs
              SET status = 'RUNNING',
                  started_at = now(),
                  claim_token = gen_random_uuid(),
                  lease_owner = $2,
                  lease_expires_at = now() + ($3 || ' milliseconds')::interval
            WHERE id = $1 AND status = 'QUEUED'
            RETURNING claim_token, lease_owner, lease_expires_at`,
          [job.id, instanceId, String(leaseDurationMs)],
        );
      } else {
        upd = await client.query<{
          claim_token: string;
          lease_owner: string | null;
          lease_expires_at: Date | null;
        }>(
          `UPDATE agent_runs
              SET status = 'RUNNING', started_at = now(), claim_token = gen_random_uuid()
            WHERE id = $1 AND status = 'QUEUED'
            RETURNING claim_token, lease_owner, lease_expires_at`,
          [job.id],
        );
      }

      if (upd.rows.length === 0) {
        await client.query("ROLLBACK");
        return null;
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
    const res = await this.pool.query<{ id: string }>(
      `UPDATE agent_runs
          SET lease_expires_at = now() + ($1 || ' milliseconds')::interval
        WHERE id = $2
          AND lease_owner = $3
          AND claim_token = $4
          AND status = 'RUNNING'
        RETURNING id`,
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
    // The transitions and their audits commit together: an audit failure rolls the transitions back.
    return this.inTransaction(async (client) => {
      const res = await client.query<{ id: string; org_id: string; task_number: number }>(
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
         RETURNING r.id, r.org_id, t.number AS task_number`,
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
        reaped.push({ id: row.id, orgId: row.org_id, taskNumber: row.task_number });
      }
      return reaped;
    });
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
      const updateRes = await client.query<{ id: string; org_id: string; task_number: number }>(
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
          RETURNING r.id, r.org_id, t.number AS task_number`,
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
          },
        });
        return { applied: true, status: result.status };
      }

      return { applied: false };
    });
  }
}
