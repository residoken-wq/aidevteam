import type { Pool, PoolClient } from "pg";
import { CliUsageError } from "./admin";

/**
 * D-3 (D-2026-12-12-04): retention for support data that may hold real end-user content.
 *
 * Deletes, older than the cutoff (now - retentionDays):
 *  - CLOSED support_tickets whose closed_at is older than the cutoff (D-2026-12-12-11/12: open and
 *    triaged tickets are kept however old they are; the period counts from closing, migration 0045). Their severity decisions and fix verifications go with them
 *    (ON DELETE CASCADE, migrations 0044 & 0069); their ticket -> task links and ticket -> hotfix links are deleted first. Engineering
 *    tasks created from a ticket and hotfixes are NOT deleted.
 *  - support_messages by created_at.
 *  - support_conversations whose updated_at is older than the cutoff and that no message or ticket
 *    references any more (a kept open ticket keeps its conversation).
 *
 * Every run writes one audit event per org that lost rows (`support.retention_purged`) with counts
 * and the cutoff only, never content. Work is done in bounded batches, each in its own transaction,
 * so a run never holds long locks. A dry run counts what would be deleted and changes nothing.
 */

export const DEFAULT_SUPPORT_RETENTION_DAYS = 90;
export const MIN_SUPPORT_RETENTION_DAYS = 30;
export const MAX_SUPPORT_RETENTION_DAYS = 3650;
export const DEFAULT_SUPPORT_RETENTION_BATCH_SIZE = 500;
const MAX_BATCHES_PER_KIND = 1000;

export interface SupportRetentionOptions {
  retentionDays: number;
  now?: Date;
  batchSize?: number;
  dryRun?: boolean;
  /** Recorded in audit metadata: who triggered the run (worker loop or operator CLI). */
  source: "worker" | "cli";
}

export interface SupportRetentionCounts {
  tickets: number;
  ticketTaskLinks: number;
  ticketHotfixLinks: number;
  severityDecisions: number;
  fixVerifications: number;
  messages: number;
  conversations: number;
}

export interface SupportRetentionResult {
  dryRun: boolean;
  cutoff: string;
  total: SupportRetentionCounts;
  byOrg: Record<string, SupportRetentionCounts>;
}

function emptyCounts(): SupportRetentionCounts {
  return {
    tickets: 0,
    ticketTaskLinks: 0,
    ticketHotfixLinks: 0,
    severityDecisions: 0,
    fixVerifications: 0,
    messages: 0,
    conversations: 0,
  };
}

export function validateSupportRetentionDays(days: number): number {
  if (!Number.isSafeInteger(days) || days < MIN_SUPPORT_RETENTION_DAYS || days > MAX_SUPPORT_RETENTION_DAYS) {
    throw new Error(
      `retention days must be an integer between ${MIN_SUPPORT_RETENTION_DAYS} and ${MAX_SUPPORT_RETENTION_DAYS}`,
    );
  }
  return days;
}

function addTo(target: Record<string, SupportRetentionCounts>, orgId: string, key: keyof SupportRetentionCounts, n: number): void {
  if (n === 0) return;
  const c = (target[orgId] ??= emptyCounts());
  c[key] += n;
}

async function inTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

type OrgCountRow = { org_id: string; n: string };

async function countDryRun(
  pool: Pool,
  explicitCutoff: Date | null,
  days: number,
): Promise<Record<string, SupportRetentionCounts>> {
  const byOrg: Record<string, SupportRetentionCounts> = {};
  const q = async (sql: string, key: keyof SupportRetentionCounts) => {
    const r = await pool.query<OrgCountRow>(sql, [explicitCutoff, days]);
    for (const row of r.rows) addTo(byOrg, row.org_id, key, Number(row.n));
  };
  await q(
    `SELECT org_id::text, count(*)::text AS n FROM support_tickets
      WHERE status = 'closed' AND closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY org_id`,
    "tickets",
  );
  await q(
    `SELECT l.org_id::text, count(*)::text AS n FROM support_ticket_task_links l
       JOIN support_tickets t ON t.id = l.ticket_id AND t.org_id = l.org_id
      WHERE t.status = 'closed' AND t.closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY l.org_id`,
    "ticketTaskLinks",
  );
  await q(
    `SELECT l.org_id::text, count(*)::text AS n FROM support_ticket_hotfix_links l
       JOIN support_tickets t ON t.id = l.ticket_id AND t.org_id = l.org_id
      WHERE t.status = 'closed' AND t.closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY l.org_id`,
    "ticketHotfixLinks",
  );
  await q(
    `SELECT d.org_id::text, count(*)::text AS n FROM support_ticket_severity_decisions d
       JOIN support_tickets t ON t.id = d.ticket_id AND t.org_id = d.org_id
      WHERE t.status = 'closed' AND t.closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY d.org_id`,
    "severityDecisions",
  );
  await q(
    `SELECT v.org_id::text, count(*)::text AS n FROM support_ticket_fix_verifications v
       JOIN support_tickets t ON t.id = v.ticket_id AND t.org_id = v.org_id
      WHERE t.status = 'closed' AND t.closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY v.org_id`,
    "fixVerifications",
  );
  await q(
    `SELECT org_id::text, count(*)::text AS n FROM support_messages
      WHERE created_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
      GROUP BY org_id`,
    "messages",
  );
  // A conversation goes when it is stale and nothing that survives the run still points at it.
  await q(
    `SELECT c.org_id::text, count(*)::text AS n FROM support_conversations c
      WHERE c.updated_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
        AND NOT EXISTS (SELECT 1 FROM support_messages m
                         WHERE m.conversation_id = c.id AND m.org_id = c.org_id
                           AND m.created_at >= COALESCE($1::timestamptz, now() - make_interval(days => $2)))
        AND NOT EXISTS (SELECT 1 FROM support_tickets t
                         WHERE t.conversation_id = c.id AND t.org_id = c.org_id
                           AND (t.status <> 'closed' OR t.closed_at >= COALESCE($1::timestamptz, now() - make_interval(days => $2))))
      GROUP BY c.org_id`,
    "conversations",
  );
  return byOrg;
}

export async function purgeExpiredSupportData(
  pool: Pool,
  options: SupportRetentionOptions,
): Promise<SupportRetentionResult> {
  const days = validateSupportRetentionDays(options.retentionDays);
  const batchSize = options.batchSize ?? DEFAULT_SUPPORT_RETENTION_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new Error("batch size must be an integer between 1 and 10000");
  }
  const explicitCutoff = options.now ? new Date(options.now.getTime() - days * 86_400_000) : null;
  const cutoff =
    explicitCutoff ??
    (await pool.query<{ cutoff: Date }>("SELECT now() - make_interval(days => $1) AS cutoff", [days])).rows[0]!.cutoff;
  const dryRun = options.dryRun ?? false;

  const byOrg = dryRun
    ? await countDryRun(pool, explicitCutoff, days)
    : await purge(pool, explicitCutoff, days, batchSize);

  const total = emptyCounts();
  for (const c of Object.values(byOrg)) {
    for (const k of Object.keys(total) as (keyof SupportRetentionCounts)[]) total[k] += c[k];
  }

  if (!dryRun) {
    for (const [orgId, counts] of Object.entries(byOrg)) {
      await pool.query(
        "INSERT INTO audit_events (org_id, action, target_type, target_id, metadata) VALUES ($1, $2, $3, $4, $5)",
        [
          orgId,
          "support.retention_purged",
          "org",
          orgId,
          JSON.stringify({ source: options.source, retentionDays: days, cutoff: cutoff.toISOString(), ...counts }),
        ],
      );
    }
  }

  return { dryRun, cutoff: cutoff.toISOString(), total, byOrg };
}

async function purge(
  pool: Pool,
  explicitCutoff: Date | null,
  days: number,
  batchSize: number,
): Promise<Record<string, SupportRetentionCounts>> {
  const byOrg: Record<string, SupportRetentionCounts> = {};

  // 1. Tickets (with their links; severity decisions cascade).
  for (let i = 0; i < MAX_BATCHES_PER_KIND; i++) {
    const n = await inTx(pool, async (c) => {
      const picked = await c.query<{ id: string; org_id: string }>(
        `SELECT id::text, org_id::text FROM support_tickets
          WHERE status = 'closed' AND closed_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
          ORDER BY closed_at, id LIMIT $3 FOR UPDATE SKIP LOCKED`,
        [explicitCutoff, days, batchSize],
      );
      if (picked.rowCount === 0) return 0;
      const ids = picked.rows.map((r) => r.id);
      const links = await c.query<{ org_id: string }>(
        "DELETE FROM support_ticket_task_links WHERE ticket_id = ANY($1::uuid[]) RETURNING org_id::text",
        [ids],
      );
      for (const r of links.rows) addTo(byOrg, r.org_id, "ticketTaskLinks", 1);
      const hotfixLinks = await c.query<{ org_id: string }>(
        "DELETE FROM support_ticket_hotfix_links WHERE ticket_id = ANY($1::uuid[]) RETURNING org_id::text",
        [ids],
      );
      for (const r of hotfixLinks.rows) addTo(byOrg, r.org_id, "ticketHotfixLinks", 1);
      const decisions = await c.query<OrgCountRow>(
        `SELECT org_id::text, count(*)::text AS n FROM support_ticket_severity_decisions
          WHERE ticket_id = ANY($1::uuid[]) GROUP BY org_id`,
        [ids],
      );
      for (const r of decisions.rows) addTo(byOrg, r.org_id, "severityDecisions", Number(r.n));
      const fixVerifications = await c.query<OrgCountRow>(
        `SELECT org_id::text, count(*)::text AS n FROM support_ticket_fix_verifications
          WHERE ticket_id = ANY($1::uuid[]) GROUP BY org_id`,
        [ids],
      );
      for (const r of fixVerifications.rows) addTo(byOrg, r.org_id, "fixVerifications", Number(r.n));
      const del = await c.query<{ org_id: string }>(
        "DELETE FROM support_tickets WHERE id = ANY($1::uuid[]) RETURNING org_id::text",
        [ids],
      );
      for (const r of del.rows) addTo(byOrg, r.org_id, "tickets", 1);
      return del.rowCount ?? 0;
    });
    if (n < batchSize) break;
  }

  // 2. Messages.
  for (let i = 0; i < MAX_BATCHES_PER_KIND; i++) {
    const del = await pool.query<{ org_id: string }>(
      `DELETE FROM support_messages WHERE id IN (
         SELECT id FROM support_messages
          WHERE created_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
          ORDER BY created_at, id LIMIT $3
       ) RETURNING org_id::text`,
      [explicitCutoff, days, batchSize],
    );
    for (const r of del.rows) addTo(byOrg, r.org_id, "messages", 1);
    if ((del.rowCount ?? 0) < batchSize) break;
  }

  // 3. Stale conversations nothing references any more.
  for (let i = 0; i < MAX_BATCHES_PER_KIND; i++) {
    const del = await pool.query<{ org_id: string }>(
      `DELETE FROM support_conversations WHERE id IN (
         SELECT c.id FROM support_conversations c
          WHERE c.updated_at < COALESCE($1::timestamptz, now() - make_interval(days => $2))
            AND NOT EXISTS (SELECT 1 FROM support_messages m WHERE m.conversation_id = c.id AND m.org_id = c.org_id)
            AND NOT EXISTS (SELECT 1 FROM support_tickets t WHERE t.conversation_id = c.id AND t.org_id = c.org_id)
          ORDER BY c.updated_at, c.id LIMIT $3
       ) RETURNING org_id::text`,
      [explicitCutoff, days, batchSize],
    );
    for (const r of del.rows) addTo(byOrg, r.org_id, "conversations", 1);
    if ((del.rowCount ?? 0) < batchSize) break;
  }

  return byOrg;
}

const SUPPORT_RETENTION_USAGE =
  "usage: admin-cli.js support retention run (--dry-run | --yes-delete-data) [--days N]";

export function parseSupportRetentionArgs(args: readonly string[]): { dryRun: boolean; days: number } {
  if (args[0] !== "run") throw new CliUsageError(SUPPORT_RETENTION_USAGE);
  let dryRun = false;
  let confirmed = false;
  let days = DEFAULT_SUPPORT_RETENTION_DAYS;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--yes-delete-data") confirmed = true;
    else if (a === "--days" && i + 1 < args.length && /^[0-9]{1,4}$/.test(args[i + 1]!)) {
      days = Number(args[++i]);
    } else throw new CliUsageError(SUPPORT_RETENTION_USAGE);
  }
  if (dryRun === confirmed) throw new CliUsageError(SUPPORT_RETENTION_USAGE);
  try {
    validateSupportRetentionDays(days);
  } catch (err) {
    throw new CliUsageError(err instanceof Error ? err.message : SUPPORT_RETENTION_USAGE);
  }
  return { dryRun, days };
}
