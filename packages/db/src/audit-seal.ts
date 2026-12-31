import type { Pool, PoolClient } from "pg";
import {
  AUDIT_SEAL_SOURCES,
  AuditSealError,
  canonicalSelectList,
  canonSpec,
  computeRowsDigest,
  computeSealDigest,
  CURRENT_CANON_VERSION,
  formatRanges,
  idsToRanges,
  KNOWN_CANON_VERSIONS,
  rangesToMultirange,
  timestampTextSql,
  type AuditSealSource,
  type CanonSpec,
  type SealFields,
} from "./audit-seal-canon";

/**
 * P1-08D (docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md §4.3, §4.6): seals committed rows in batches.
 *
 * - One chain for all sources. A session advisory lock is taken BEFORE each REPEATABLE READ transaction starts, so
 *   the snapshot always includes the previous seal.
 * - Each seal lists exactly the ids it covers. A row that commits late goes into a later seal.
 * - audit_events only: ids at or below the floor (see `computeSealFloor`) that no seal covers are dead gaps. A row
 *   that appears there was inserted afterwards; it is never sealed, and `admin audit seal verify` reports it.
 */

/** Session advisory lock key; migrations use 7_340_120_251. */
export const AUDIT_SEAL_LOCK_KEY = 7_340_120_252;
export const MAX_SEAL_ROWS = 1000;
/** Upper bound for the text read into one seal. A single larger row still gets a seal of its own. */
export const DEFAULT_MAX_SEAL_BYTES = 4 * 1024 * 1024;
/** Bounds one run; what is left goes into the next one. */
export const DEFAULT_MAX_SEALS_PER_RUN = 500;
/** Longest time assumed between an id being allocated and its transaction getting a transaction id. */
export const SEAL_SPACING_MICROS = 60_000_000n;

export interface AuditSealOptions {
  /** Tests only: replaces the database clock for `sealed_at`. */
  now?: Date;
  maxRows?: number;
  maxBytes?: number;
  maxSeals?: number;
  /** Checked between seals, so shutdown does not wait for a long backlog. */
  signal?: AbortSignal;
  /** Tests only: runs after the seal row is inserted and before COMMIT. */
  beforeCommit?: (seq: string) => Promise<void>;
}

export interface AuditSealResult {
  /** "busy": another session holds the lock and is sealing. */
  status: "ok" | "busy";
  seals: number;
  rows: number;
  /** True when the run stopped at its limit or was aborted, so rows may be left. */
  more: boolean;
}

export interface SealFloorInput {
  /** Largest id covered by this seal alone. */
  maxId: bigint;
  snapXmin: bigint;
  sealXid: bigint;
  sealedAtMicros: bigint;
}

/**
 * Floor F: every id <= F that no seal covers will never be committed by a transaction that allocated it normally.
 * `seals` are the audit_events seals in chain order. Returns null while nothing can be concluded.
 *
 * Take seals j < k < m with k sealed at least 60 s after j. Every id up to the largest one sealed by j was allocated
 * before j's snapshot, so (assuming 60 s is enough to get from nextval to a transaction id) its transaction had an id
 * when k took its own. If snap_xmin(m) >= seal_xid(k), all of those transactions had ended when m read the table.
 *
 * m reads in id order and may stop at its row or byte limit, so it only settles ids up to its own max_id.
 */
export function computeSealFloor(seals: readonly SealFloorInput[]): bigint | null {
  const runMax: bigint[] = [];
  // spaced[j]: index of the first later seal that is 60 s past everything up to j (monotonic in j).
  const spaced: number[] = [];
  let latest: bigint | null = null;
  let k = 0;
  for (let j = 0; j < seals.length; j++) {
    const s = seals[j]!;
    runMax.push(j > 0 && runMax[j - 1]! > s.maxId ? runMax[j - 1]! : s.maxId);
    if (latest === null || s.sealedAtMicros > latest) latest = s.sealedAtMicros;
    if (k <= j) k = j + 1;
    while (k < seals.length && seals[k]!.sealedAtMicros < latest + SEAL_SPACING_MICROS) k++;
    spaced.push(k);
  }

  let floor: bigint | null = null;
  let top = -1; // largest j with spaced[j] < m
  for (let m = 0; m < seals.length; m++) {
    while (top + 1 < m && spaced[top + 1]! < m) top++;
    const own = seals[m]!.maxId;
    if (floor !== null && own <= floor) continue;
    for (let j = top; j >= 0 && (floor === null || runMax[j]! > floor); j--) {
      if (seals[spaced[j]!]!.sealXid <= seals[m]!.snapXmin) {
        floor = runMax[j]! < own ? runMax[j]! : own;
        break;
      }
    }
  }
  return floor;
}

/** Reads what the floor needs. The caller holds a REPEATABLE READ transaction. */
export async function loadSealFloor(c: PoolClient): Promise<bigint | null> {
  const r = await c.query<[string, string, string, string]>({
    rowMode: "array",
    text: `SELECT max_id::text, snap_xmin::text, seal_xid::text, (extract(epoch FROM sealed_at) * 1000000)::bigint::text
             FROM audit_seals
            WHERE source = 'audit_events' AND isfinite(sealed_at)
            ORDER BY seq`,
  });
  return computeSealFloor(
    r.rows.map(([maxId, snapXmin, sealXid, micros]) => ({
      maxId: BigInt(maxId),
      snapXmin: BigInt(snapXmin),
      sealXid: BigInt(sealXid),
      sealedAtMicros: BigInt(micros),
    })),
  );
}

/**
 * Ids of audit_events rows in the interval `$1` (an int8range) that no seal covers. Walks the gaps between covered
 * ranges, so a sealed backlog is not read again. `limitParam` ("$2") keeps only the smallest ids of each gap.
 */
export function uncoveredAuditIdsSql(limitParam?: "$2"): string {
  return `
  SELECT e.id
    FROM unnest(
           int8multirange($1::int8range)
           - COALESCE(
               (SELECT range_agg(r) FROM audit_seals s, unnest(s.covered) AS r
                 WHERE s.source = 'audit_events' AND r && $1::int8range),
               '{}'::int8multirange)
         ) AS gap
    JOIN LATERAL (
      SELECT a.id FROM audit_events a
       WHERE a.id >= COALESCE(lower(gap), -9223372036854775808)
         AND a.id <= COALESCE(upper(gap) - 1, 9223372036854775807)
       ${limitParam ? `ORDER BY a.id LIMIT ${limitParam}` : ""}
    ) e ON true`;
}

/** Ids of rows in a UUID-keyed source that no seal covers. */
export function uncoveredUuidIdsSql(source: Exclude<AuditSealSource, "audit_events">): string {
  return `
  SELECT e.id
    FROM ${source} e
    LEFT JOIN (SELECT unnest(s.row_ids) AS id FROM audit_seals s WHERE s.source = '${source}') sealed ON sealed.id = e.id
   WHERE sealed.id IS NULL`;
}

/** Longest prefix that fits in `maxBytes`; always at least one row. */
export function prefixWithinBytes(sizes: readonly bigint[], maxBytes: number): number {
  const limit = BigInt(maxBytes);
  let total = 0n;
  let n = 0;
  for (const size of sizes) {
    total += size;
    if (n > 0 && total > limit) break;
    n++;
  }
  return n;
}

async function pickIds(
  c: PoolClient,
  source: AuditSealSource,
  spec: CanonSpec,
  floor: bigint | null,
  maxRows: number,
  maxBytes: number,
): Promise<string[]> {
  const uncovered = source === "audit_events" ? uncoveredAuditIdsSql("$2") : uncoveredUuidIdsSql(source);
  const params = source === "audit_events" ? [`(${floor ?? ""},)`, maxRows] : [maxRows];
  const size = canonicalSelectList(spec, "e")
    .map((e) => `COALESCE(octet_length(${e}), 0)`)
    .join(" + ");
  const r = await c.query<[string, string]>({
    rowMode: "array",
    text: `WITH picked AS (SELECT u.id FROM (${uncovered}) u ORDER BY u.id LIMIT $${params.length})
           SELECT e.id::text, (${size})::text
             FROM picked p JOIN ${source} e ON e.id = p.id
            ORDER BY e.id`,
    values: params,
  });
  const n = prefixWithinBytes(
    r.rows.map((x) => BigInt(x[1])),
    maxBytes,
  );
  return r.rows.slice(0, n).map((x) => x[0]);
}

interface OneSeal {
  rows: number;
}

/** One transaction, at most one seal. Returns null when the source has nothing to seal. */
async function sealBatch(c: PoolClient, source: AuditSealSource, options: AuditSealOptions): Promise<OneSeal | null> {
  const version = CURRENT_CANON_VERSION;
  const spec = canonSpec(version, source);
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  try {
    // First statement: fixes the snapshot. The clock is read right after it, so spacing between seals is not overstated.
    const snap = (
      await c.query<{ xmin: string; xmax: string; sealed_at: string | null }>(
        `SELECT pg_snapshot_xmin(s.snap)::text AS xmin, pg_snapshot_xmax(s.snap)::text AS xmax,
                ${timestampTextSql("s.at")} AS sealed_at
           FROM (SELECT pg_current_snapshot() AS snap, COALESCE($1::timestamptz, clock_timestamp()) AS at) s`,
        [options.now?.toISOString() ?? null],
      )
    ).rows[0]!;
    if (snap.sealed_at === null) throw new AuditSealError("NOT_CANONICAL", "sealed_at");

    const unknown = await c.query<{ canon_version: number }>(
      "SELECT canon_version FROM audit_seals WHERE canon_version <> ALL($1::smallint[]) LIMIT 1",
      [[...KNOWN_CANON_VERSIONS]],
    );
    if (unknown.rows[0]) {
      throw new AuditSealError("UNKNOWN_CANON_VERSION", `canon_version=${unknown.rows[0].canon_version}`);
    }

    const floor = source === "audit_events" ? await loadSealFloor(c) : null;
    const ids = await pickIds(
      c,
      source,
      spec,
      floor,
      options.maxRows ?? MAX_SEAL_ROWS,
      options.maxBytes ?? DEFAULT_MAX_SEAL_BYTES,
    );
    if (ids.length === 0) {
      await c.query("ROLLBACK");
      return null;
    }

    const idType = source === "audit_events" ? "bigint" : "uuid";
    const rows = await c.query<(string | null)[]>({
      rowMode: "array",
      text: `SELECT ${canonicalSelectList(spec, "e").join(", ")} FROM ${source} e
              WHERE e.id = ANY($1::${idType}[]) ORDER BY e.id`,
      values: [ids],
    });
    if (rows.rows.length !== ids.length) throw new AuditSealError("MALFORMED_SEAL", `${source}: row set changed`);

    // Assigned only now, after the snapshot: larger than every transaction id handed out before it.
    const sealXid = (await c.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid")).rows[0]!.xid;
    const head = (
      await c.query<{ seq: string; seal_digest: string }>(
        // Qualified on purpose: a bare "seq" would sort by the text output column, putting 9 after 10.
        "SELECT s.seq::text, s.seal_digest FROM audit_seals s ORDER BY s.seq DESC LIMIT 1",
      )
    ).rows[0];

    const ranges = source === "audit_events" ? idsToRanges(ids.map((id) => BigInt(id))) : null;
    const seal: SealFields = {
      seq: (BigInt(head?.seq ?? "0") + 1n).toString(),
      prevDigest: head?.seal_digest ?? null,
      source,
      covered: ranges ? formatRanges(ranges) : null,
      rowIds: ranges ? null : ids,
      rowCount: String(ids.length),
      maxId: ranges ? ids[ids.length - 1]! : null,
      snapXmin: snap.xmin,
      snapXmax: snap.xmax,
      sealXid,
      canonVersion: String(version),
      rowsDigest: computeRowsDigest(spec, rows.rows),
      sealedAt: snap.sealed_at,
    };
    await c.query(
      `INSERT INTO audit_seals (seq, prev_digest, source, covered, row_ids, row_count, max_id, snap_xmin, snap_xmax,
                                seal_xid, canon_version, rows_digest, seal_digest, sealed_at)
       VALUES ($1::bigint, $2, $3, $4::int8multirange, $5::uuid[], $6::integer, $7::bigint, $8::xid8, $9::xid8,
               $10::xid8, $11::smallint, $12, $13, $14::timestamptz)`,
      [
        seal.seq,
        seal.prevDigest,
        seal.source,
        ranges ? rangesToMultirange(ranges) : null,
        seal.rowIds,
        seal.rowCount,
        seal.maxId,
        seal.snapXmin,
        seal.snapXmax,
        seal.sealXid,
        seal.canonVersion,
        seal.rowsDigest,
        computeSealDigest(seal),
        seal.sealedAt,
      ],
    );
    await options.beforeCommit?.(seal.seq);
    await c.query("COMMIT");
    return { rows: ids.length };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/** Database errors can quote row content, so callers only ever see the SQLSTATE. */
export function toAuditSealError(err: unknown): AuditSealError {
  if (err instanceof AuditSealError) return err;
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return new AuditSealError(
    "DATABASE_ERROR",
    `code=${typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "unknown"}`,
  );
}

/**
 * Seal every committed row that no seal covers yet. Safe to run from several processes: only the lock holder works.
 * A row with no canonical form stops its own source; the other sources are still sealed, then the error is thrown.
 */
export async function sealAuditTables(pool: Pool, options: AuditSealOptions = {}): Promise<AuditSealResult> {
  const maxSeals = options.maxSeals ?? DEFAULT_MAX_SEALS_PER_RUN;
  const maxRows = options.maxRows ?? MAX_SEAL_ROWS;
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > MAX_SEAL_ROWS) {
    throw new Error(`maxRows must be an integer between 1 and ${MAX_SEAL_ROWS}`);
  }
  const result: AuditSealResult = { status: "ok", seals: 0, rows: 0, more: false };
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    throw toAuditSealError(err);
  }
  // A checked-out client has no pool error listener; without one, losing the connection would crash the process.
  const onClientError = (): void => undefined;
  client.on("error", onClientError);
  let broken = false;
  try {
    const lock = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [AUDIT_SEAL_LOCK_KEY]);
    if (!lock.rows[0]!.ok) return { ...result, status: "busy" };
    try {
      let rejected: AuditSealError | null = null;
      for (const source of AUDIT_SEAL_SOURCES) {
        for (;;) {
          if (result.seals >= maxSeals || options.signal?.aborted) {
            result.more = true;
            break;
          }
          let sealed: OneSeal | null;
          try {
            sealed = await sealBatch(client, source, options);
          } catch (err) {
            if (!(err instanceof AuditSealError) || err.code !== "NOT_CANONICAL") throw err;
            rejected ??= err;
            break;
          }
          if (!sealed) break;
          result.seals++;
          result.rows += sealed.rows;
        }
      }
      if (rejected) throw rejected;
      return result;
    } finally {
      // If this fails the session is gone or unusable: drop the connection, which also releases the lock.
      await client.query("SELECT pg_advisory_unlock($1)", [AUDIT_SEAL_LOCK_KEY]).catch(() => {
        broken = true;
      });
    }
  } catch (err) {
    throw toAuditSealError(err);
  } finally {
    client.removeListener("error", onClientError);
    client.release(broken);
  }
}
