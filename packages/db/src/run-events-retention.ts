import type { Pool } from "pg";
import { CliUsageError } from "./admin";

/**
 * SDK-2a (ADR-013 §2.6): retention for run_events (redacted agent messages), in the style of the D-3 support
 * retention command. Rows older than the cutoff (now - retentionDays) are deleted in bounded batches, each in its own
 * transaction that sets the transaction-local GUC `aidevteam.run_events_purge = 'on'`: the append-only trigger of
 * migration 0058 refuses any other DELETE, and refuses rows younger than 30 days even with the GUC.
 *
 * One audit event per org that lost rows (`run_events.retention_purged`) with counts and the cutoff only. A dry run
 * counts and changes nothing.
 */

export const DEFAULT_RUN_EVENTS_RETENTION_DAYS = 90;
export const MIN_RUN_EVENTS_RETENTION_DAYS = 30;
export const MAX_RUN_EVENTS_RETENTION_DAYS = 3650;
export const DEFAULT_RUN_EVENTS_RETENTION_BATCH_SIZE = 1000;
const MAX_BATCHES = 1000;

export interface RunEventsRetentionOptions {
  retentionDays: number;
  now?: Date;
  batchSize?: number;
  dryRun?: boolean;
  source: "worker" | "cli";
}

export interface RunEventsRetentionResult {
  dryRun: boolean;
  cutoff: string;
  total: number;
  byOrg: Record<string, number>;
}

export function validateRunEventsRetentionDays(days: number): number {
  if (!Number.isSafeInteger(days) || days < MIN_RUN_EVENTS_RETENTION_DAYS || days > MAX_RUN_EVENTS_RETENTION_DAYS) {
    throw new Error(
      `retention days must be an integer between ${MIN_RUN_EVENTS_RETENTION_DAYS} and ${MAX_RUN_EVENTS_RETENTION_DAYS}`,
    );
  }
  return days;
}

export async function purgeExpiredRunEvents(pool: Pool, options: RunEventsRetentionOptions): Promise<RunEventsRetentionResult> {
  const days = validateRunEventsRetentionDays(options.retentionDays);
  const batchSize = options.batchSize ?? DEFAULT_RUN_EVENTS_RETENTION_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new Error("batch size must be an integer between 1 and 10000");
  }
  const explicitCutoff = options.now ? new Date(options.now.getTime() - days * 86_400_000) : null;
  const cutoff =
    explicitCutoff ??
    (await pool.query<{ cutoff: Date }>("SELECT now() - make_interval(days => $1) AS cutoff", [days])).rows[0]!.cutoff;
  const dryRun = options.dryRun ?? false;
  const byOrg: Record<string, number> = {};

  if (dryRun) {
    const r = await pool.query<{ org_id: string; n: string }>(
      `SELECT org_id::text, count(*)::text AS n
         FROM run_events
        WHERE created_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
        GROUP BY org_id`,
      [explicitCutoff, days],
    );
    for (const row of r.rows) byOrg[row.org_id] = Number(row.n);
  } else {
    for (let i = 0; i < MAX_BATCHES; i++) {
      const c = await pool.connect();
      let n: number;
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('aidevteam.run_events_purge', 'on', true)");
        const del = await c.query<{ org_id: string }>(
          `DELETE FROM run_events WHERE (run_id, seq) IN (
             SELECT run_id, seq
               FROM run_events
              WHERE created_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
              ORDER BY created_at, run_id, seq
              LIMIT $3
           ) RETURNING org_id::text`,
          [explicitCutoff, days, batchSize],
        );
        await c.query("COMMIT");
        for (const row of del.rows) byOrg[row.org_id] = (byOrg[row.org_id] ?? 0) + 1;
        n = del.rowCount ?? 0;
      } catch (err) {
        await c.query("ROLLBACK");
        throw err;
      } finally {
        c.release();
      }
      if (n < batchSize) break;
    }
    for (const [orgId, events] of Object.entries(byOrg)) {
      await pool.query(
        "INSERT INTO audit_events (org_id, action, target_type, target_id, metadata) VALUES ($1, $2, $3, $4, $5)",
        [
          orgId,
          "run_events.retention_purged",
          "org",
          orgId,
          JSON.stringify({ source: options.source, retentionDays: days, cutoff: cutoff.toISOString(), events }),
        ],
      );
    }
  }

  const total = Object.values(byOrg).reduce((a, b) => a + b, 0);
  return { dryRun, cutoff: cutoff.toISOString(), total, byOrg };
}

const RUN_EVENTS_RETENTION_USAGE =
  "usage: admin-cli.js run-events retention run (--dry-run | --yes-delete-data) [--days N]";

export function parseRunEventsRetentionArgs(args: readonly string[]): { dryRun: boolean; days: number } {
  if (args[0] !== "run") throw new CliUsageError(RUN_EVENTS_RETENTION_USAGE);
  let dryRun = false;
  let confirmed = false;
  let days = DEFAULT_RUN_EVENTS_RETENTION_DAYS;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--yes-delete-data") confirmed = true;
    else if (a === "--days" && i + 1 < args.length && /^[0-9]{1,4}$/.test(args[i + 1]!)) {
      days = Number(args[++i]);
    } else throw new CliUsageError(RUN_EVENTS_RETENTION_USAGE);
  }
  if (dryRun === confirmed) throw new CliUsageError(RUN_EVENTS_RETENTION_USAGE);
  try {
    validateRunEventsRetentionDays(days);
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : RUN_EVENTS_RETENTION_USAGE);
  }
  return { dryRun, days };
}
