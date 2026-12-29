import type { Pool, PoolClient } from "pg";
import { CliUsageError } from "./admin";

/**
 * OPS-21 (D-2026-12-29-04, KI-031): retention for stale worker_instances rows.
 *
 * Deletes rows whose `last_heartbeat_at` is older than the cutoff (now - retentionDays, using DB clock
 * unless `now` is injected by tests) AND that are not referenced by any `agent_runs.lease_owner` or
 * `run_llm_tokens.worker_instance_id` foreign key (including QUEUED/RUNNING runs and active leases).
 * Stale-but-referenced rows are skipped and counted in `skipped`.
 *
 * Work is done in bounded batches, each in its own transaction, using `FOR UPDATE OF wi SKIP LOCKED` so
 * live `claim()` transactions that lock `worker_instances FOR UPDATE` never race with deletion.
 * When `!dryRun` and at least one stale row was deleted or skipped, writes one global audit event
 * (`worker_instance.retention_run`) with counts and cutoff only, never worker labels or IDs.
 */

export const DEFAULT_WORKER_INSTANCE_RETENTION_DAYS = 30;
export const MIN_WORKER_INSTANCE_RETENTION_DAYS = 7;
export const MAX_WORKER_INSTANCE_RETENTION_DAYS = 3650;
export const DEFAULT_WORKER_INSTANCE_RETENTION_BATCH_SIZE = 500;
const MAX_BATCHES = 1000;

export interface WorkerInstanceRetentionOptions {
  retentionDays?: number;
  now?: Date;
  batchSize?: number;
  dryRun?: boolean;
  /** Recorded in audit metadata: who triggered the run (worker loop or operator CLI). */
  source: "worker" | "cli";
}

export interface WorkerInstanceRetentionResult {
  dryRun: boolean;
  cutoff: string;
  deleted: number;
  skipped: number;
}

export function validateWorkerInstanceRetentionDays(days: number): number {
  if (!Number.isSafeInteger(days) || days < MIN_WORKER_INSTANCE_RETENTION_DAYS || days > MAX_WORKER_INSTANCE_RETENTION_DAYS) {
    throw new Error(
      `retention days must be an integer between ${MIN_WORKER_INSTANCE_RETENTION_DAYS} and ${MAX_WORKER_INSTANCE_RETENTION_DAYS}`,
    );
  }
  return days;
}

async function inTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

const REFERENCED_PREDICATE = `(
  EXISTS (SELECT 1 FROM agent_runs r WHERE r.lease_owner = wi.id)
  OR EXISTS (SELECT 1 FROM run_llm_tokens t WHERE t.worker_instance_id = wi.id)
)`;

export async function purgeExpiredWorkerInstances(
  pool: Pool,
  options: WorkerInstanceRetentionOptions,
): Promise<WorkerInstanceRetentionResult> {
  const days = validateWorkerInstanceRetentionDays(
    options.retentionDays ?? DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
  );
  const batchSize = options.batchSize ?? DEFAULT_WORKER_INSTANCE_RETENTION_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new Error("batch size must be an integer between 1 and 10000");
  }
  const explicitCutoff = options.now ? new Date(options.now.getTime() - days * 86_400_000) : null;
  const cutoff =
    explicitCutoff ??
    (await pool.query<{ cutoff: Date }>("SELECT now() - make_interval(days => $1) AS cutoff", [days])).rows[0]!.cutoff;
  const dryRun = options.dryRun ?? false;

  let deleted = 0;

  if (dryRun) {
    const eligibleRes = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM worker_instances wi
        WHERE wi.last_heartbeat_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
          AND NOT ${REFERENCED_PREDICATE}`,
      [explicitCutoff, days],
    );
    deleted = Number(eligibleRes.rows[0]?.n ?? 0);
  } else {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const batchDeleted = await inTx(pool, async (c) => {
        const res = await c.query<{ id: string }>(
          `WITH picked AS (
             SELECT wi.id
               FROM worker_instances wi
              WHERE wi.last_heartbeat_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
                AND NOT ${REFERENCED_PREDICATE}
              ORDER BY wi.last_heartbeat_at, wi.id
              LIMIT $3
              FOR UPDATE OF wi SKIP LOCKED
           )
           DELETE FROM worker_instances wi
            USING picked
            WHERE wi.id = picked.id
           RETURNING wi.id::text`,
          [explicitCutoff, days, batchSize],
        );
        return res.rowCount ?? 0;
      });
      deleted += batchDeleted;
      if (batchDeleted < batchSize) break;
    }
  }

  const skippedRes = await pool.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM worker_instances wi
      WHERE wi.last_heartbeat_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
        AND ${REFERENCED_PREDICATE}`,
    [explicitCutoff, days],
  );
  const skipped = Number(skippedRes.rows[0]?.n ?? 0);

  if (!dryRun && (deleted > 0 || skipped > 0)) {
    await pool.query(
      "INSERT INTO audit_events (org_id, action, target_type, target_id, metadata) VALUES ($1, $2, $3, $4, $5)",
      [
        null,
        "worker_instance.retention_run",
        "worker_instances",
        "global",
        JSON.stringify({
          source: options.source,
          retentionDays: days,
          cutoff: cutoff.toISOString(),
          deleted,
          skipped,
        }),
      ],
    );
  }

  return { dryRun, cutoff: cutoff.toISOString(), deleted, skipped };
}

const WORKER_INSTANCE_RETENTION_USAGE =
  "usage: admin-cli.js worker-instances retention run (--dry-run | --yes-delete-data) [--days N]";

export function parseWorkerInstanceRetentionArgs(args: readonly string[]): { dryRun: boolean; days: number } {
  if (args[0] !== "run") throw new CliUsageError(WORKER_INSTANCE_RETENTION_USAGE);
  let dryRun = false;
  let confirmed = false;
  let days = DEFAULT_WORKER_INSTANCE_RETENTION_DAYS;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--yes-delete-data") confirmed = true;
    else if (a === "--days" && i + 1 < args.length && /^[0-9]{1,4}$/.test(args[i + 1]!)) {
      days = Number(args[++i]);
    } else throw new CliUsageError(WORKER_INSTANCE_RETENTION_USAGE);
  }
  if (dryRun === confirmed) throw new CliUsageError(WORKER_INSTANCE_RETENTION_USAGE);
  try {
    validateWorkerInstanceRetentionDays(days);
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : WORKER_INSTANCE_RETENTION_USAGE);
  }
  return { dryRun, days };
}
