import { Inject, Injectable } from "@nestjs/common";
import type { RunStatus } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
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

@Injectable()
export class RunQueue {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  /**
   * Claim one QUEUED run whose available_at <= now().
   * In 1 transaction:
   * SELECT ... WHERE status='QUEUED' AND available_at <= now()
   * ORDER BY available_at, queued_at, id
   * LIMIT 1
   * FOR UPDATE OF r SKIP LOCKED
   * UPDATE agent_runs SET status='RUNNING', started_at=now(), claim_token=gen_random_uuid()
   * WHERE id=$1 AND status='QUEUED'
   * RETURNING claim_token
   */
  async claim(): Promise<ClaimedRun | null> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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
      const upd = await client.query<{ claim_token: string }>(
        `UPDATE agent_runs
            SET status = 'RUNNING', started_at = now(), claim_token = gen_random_uuid()
          WHERE id = $1 AND status = 'QUEUED'
          RETURNING claim_token`,
        [job.id],
      );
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
      };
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

    const updateRes = await this.pool.query<{ id: string; org_id: string; task_number: number }>(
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
      await writeAudit(this.pool, {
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
  }
}
