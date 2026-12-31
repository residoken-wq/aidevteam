import { readFileSync, statSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { CliUsageError } from "./admin";
import {
  AUDIT_SEAL_SOURCES,
  AuditSealError,
  canonicalSelectList,
  canonSpec,
  computeRowsDigest,
  computeSealDigest,
  countRanges,
  formatRanges,
  isAuditSealSource,
  parseMultirange,
  rangesToMultirange,
  timestampTextSql,
  type AuditSealSource,
  type CanonSpec,
  type IdRange,
  type SealFields,
} from "./audit-seal-canon";
import { loadSealFloor, MAX_SEAL_ROWS, toAuditSealError, uncoveredAuditIdsSql, uncoveredUuidIdsSql } from "./audit-seal";

/**
 * P1-08E (docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md §4.4): `admin audit seal verify`.
 * One REPEATABLE READ READ ONLY transaction; writes nothing, not even an audit event, so it also works with a
 * read-only role and on a restored copy. Output holds codes, seal numbers, row ids and counts, never row content.
 */

export type SealFindingCode =
  | "ROWS_MISMATCH"
  | "ROW_MISSING"
  | "ROW_UNCOVERED"
  | "CHAIN_BROKEN"
  | "ANCHOR_MISMATCH"
  | "ANCHOR_AHEAD"
  | "SEAL_LAG";

export interface SealFinding {
  code: SealFindingCode;
  source: AuditSealSource | null;
  seq: string | null;
  /** Rows (or ids) concerned; null when the finding is about the seal itself. */
  count: string | null;
  /** The first few row ids. */
  ids: string[];
}

export interface SealAnchor {
  seq: string;
  sealDigest: string;
}

export interface VerifyAuditSealsOptions {
  /** null: no anchor given. */
  anchors?: readonly SealAnchor[] | null;
  maxLagMinutes?: number;
  restoredAfterSeq?: string;
}

export interface VerifyAuditSealsResult {
  /** Same meaning as the CLI exit code. 2 (usage) is decided before this runs. */
  exitCode: 0 | 1 | 3;
  seals: number;
  head: AuditSealHead | null;
  findings: SealFinding[];
  /** Seals holding a row much older than the seal before it. A warning: see §4.4. */
  backdated: { seq: string; count: number }[];
  /** Why the check is incomplete; exit 3 unless something was also found. */
  unverifiable: string[];
  unsealed: { source: AuditSealSource; rows: string }[];
  floor: string | null;
  anchor: "none" | "matched" | "failed" | "superseded";
  anchorsMatched: number;
  superseded: string[];
}

const MAX_LISTED_IDS = 20;
const SEAL_PAGE = 200;
const BACKDATED_MICROS = 3_600_000_000n;

/** When a row was written, used for lag only. */
const RECORDED_AT_COLUMN: Readonly<Record<AuditSealSource, string>> = {
  audit_events: "occurred_at",
  release_approvals: "recorded_at",
  release_manifests: "created_at",
  hotfix_events: "created_at",
};

interface SealRow {
  seq: string;
  prev_digest: string | null;
  source: string;
  covered: string | null;
  row_ids: string[] | null;
  row_count: string;
  max_id: string | null;
  snap_xmin: string;
  snap_xmax: string;
  seal_xid: string;
  canon_version: string;
  rows_digest: string;
  seal_digest: string;
  sealed_at: string | null;
}

async function loadSealPage(c: PoolClient, afterSeq: string | null): Promise<SealRow[]> {
  const r = await c.query<SealRow>(
    `SELECT s.seq::text, s.prev_digest, s.source, s.covered::text, s.row_ids::text[] AS row_ids, s.row_count::text,
            s.max_id::text, s.snap_xmin::text, s.snap_xmax::text, s.seal_xid::text, s.canon_version::text,
            s.rows_digest, s.seal_digest, ${timestampTextSql("s.sealed_at")} AS sealed_at
       FROM audit_seals s
      WHERE $1::bigint IS NULL OR s.seq > $1::bigint
      ORDER BY s.seq
      LIMIT $2`,
    [afterSeq, SEAL_PAGE],
  );
  return r.rows;
}

/** The seal's own ids, or null when the stored coverage is not something the job could have written. */
function coverageOf(row: SealRow): { ranges: IdRange[] } | { rowIds: string[] } | null {
  const expected = BigInt(row.row_count);
  if (expected < 1n || expected > BigInt(MAX_SEAL_ROWS)) return null;
  if (row.source === "audit_events") {
    if (row.covered === null || row.row_ids !== null) return null;
    let ranges: IdRange[];
    try {
      ranges = parseMultirange(row.covered);
    } catch {
      return null;
    }
    const last = ranges[ranges.length - 1];
    return last && countRanges(ranges) === expected && last.last.toString() === row.max_id ? { ranges } : null;
  }
  if (row.covered !== null || row.max_id !== null || row.row_ids === null) return null;
  return BigInt(row.row_ids.length) === expected ? { rowIds: row.row_ids } : null;
}

const COVERED_IDS_SQL = `
  SELECT a.id
    FROM unnest($1::int8multirange) AS r
    JOIN LATERAL (SELECT e.id FROM audit_events e WHERE e.id >= lower(r) AND e.id <= upper(r) - 1) a ON true`;

interface SealedRows {
  values: (string | null)[][];
  maxMicros: bigint | null;
  micros: bigint[];
}

async function loadSealedRows(
  c: PoolClient,
  source: AuditSealSource,
  spec: CanonSpec,
  coverage: { ranges: IdRange[] } | { rowIds: string[] },
): Promise<SealedRows> {
  const byRange = "ranges" in coverage;
  // Backdating is only checked for audit_events; infinite values have no canonical form and fail there.
  const micros = byRange
    ? "CASE WHEN isfinite(e.occurred_at) THEN (extract(epoch FROM e.occurred_at) * 1000000)::bigint::text END"
    : "NULL::text";
  const r = await c.query<(string | null)[]>({
    rowMode: "array",
    text: `SELECT ${micros}, ${canonicalSelectList(spec, "e").join(", ")}
             FROM ${source} e
            WHERE e.id IN (${byRange ? COVERED_IDS_SQL : "SELECT unnest($1::uuid[])"})
            ORDER BY e.id`,
    values: [byRange ? rangesToMultirange(coverage.ranges) : coverage.rowIds],
  });
  const all = r.rows.flatMap((x) => (typeof x[0] === "string" ? [BigInt(x[0])] : []));
  return {
    values: r.rows.map((x) => x.slice(1)),
    micros: all,
    maxMicros: all.reduce<bigint | null>((m, x) => (m === null || x > m ? x : m), null),
  };
}

function missingIds(coverage: { ranges: IdRange[] } | { rowIds: string[] }, present: ReadonlySet<string>): string[] {
  const ids =
    "rowIds" in coverage
      ? coverage.rowIds
      : coverage.ranges.flatMap((r) => {
          const out: string[] = [];
          for (let id = r.first; id <= r.last; id++) out.push(id.toString());
          return out;
        });
  return ids.filter((id) => !present.has(id));
}

/** Seals that cover an id an earlier seal already covers. */
async function findDoubleCoverage(c: PoolClient): Promise<{ seq: string; source: string }[]> {
  const r = await c.query<{ seq: string; source: string }>(
    `SELECT DISTINCT x.seq, x.source FROM (
       SELECT o.seq::text AS seq, 'audit_events' AS source
         FROM (SELECT s.seq, lower(r) AS lo,
                      max(upper(r)) OVER (ORDER BY lower(r), s.seq
                                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prev_hi
                 FROM audit_seals s, unnest(s.covered) AS r
                WHERE s.source = 'audit_events') o
        WHERE o.lo < o.prev_hi
       UNION ALL
       SELECT max(u.seq)::text, u.source
         FROM (SELECT s.seq, s.source, unnest(s.row_ids) AS id FROM audit_seals s WHERE s.source <> 'audit_events') u
        GROUP BY u.source, u.id HAVING count(*) > 1
     ) x`,
  );
  return r.rows;
}

function checkAnchors(
  result: VerifyAuditSealsResult,
  anchors: readonly SealAnchor[],
  digests: ReadonlyMap<string, string>,
  restoredAfterSeq: string | undefined,
): void {
  const head = result.head ? BigInt(result.head.seq) : 0n;
  const restored = restoredAfterSeq === undefined ? null : BigInt(restoredAfterSeq);
  const fail = (code: "ANCHOR_AHEAD" | "ANCHOR_MISMATCH", seq: string): void => {
    result.findings.push({ code, source: null, seq, count: null, ids: [] });
  };
  let failed = false;
  if (restored !== null && restored > head) {
    // The seal named as the last one left after the restore is itself gone.
    fail("ANCHOR_AHEAD", restored.toString());
    failed = true;
  }
  for (const a of anchors) {
    if (digests.get(a.seq) === a.sealDigest) {
      result.anchorsMatched++;
    } else if (restored !== null && BigInt(a.seq) > restored) {
      result.superseded.push(a.seq);
    } else {
      fail(BigInt(a.seq) > head ? "ANCHOR_AHEAD" : "ANCHOR_MISMATCH", a.seq);
      failed = true;
    }
  }
  result.anchor = failed ? "failed" : result.anchorsMatched > 0 ? "matched" : "superseded";
}

async function verifyInTransaction(c: PoolClient, options: VerifyAuditSealsOptions): Promise<VerifyAuditSealsResult> {
  const result: VerifyAuditSealsResult = {
    exitCode: 0,
    seals: 0,
    head: null,
    findings: [],
    backdated: [],
    unverifiable: [],
    unsealed: [],
    floor: null,
    anchor: "none",
    anchorsMatched: 0,
    superseded: [],
  };
  const anchors = options.anchors ?? null;
  const anchorSeqs = new Set(anchors?.map((a) => a.seq));
  const anchoredDigests = new Map<string, string>();
  const broken = (row: SealRow): void => {
    const source = isAuditSealSource(row.source) ? row.source : null;
    const last = result.findings[result.findings.length - 1];
    if (last?.code === "CHAIN_BROKEN" && last.seq === row.seq) return;
    result.findings.push({ code: "CHAIN_BROKEN", source, seq: row.seq, count: null, ids: [] });
  };

  let prev: SealRow | null = null;
  let prevAuditMax: bigint | null = null;
  for (;;) {
    const page: SealRow[] = await loadSealPage(c, prev?.seq ?? null);
    for (const row of page) {
      result.seals++;
      if (anchorSeqs.has(row.seq)) anchoredDigests.set(row.seq, row.seal_digest);
      const expectedSeq: bigint = prev ? BigInt(prev.seq) + 1n : 1n;
      if (BigInt(row.seq) !== expectedSeq || row.prev_digest !== (prev?.seal_digest ?? null)) broken(row);
      prev = row;

      let spec: CanonSpec;
      try {
        spec = canonSpec(Number(row.canon_version), row.source);
      } catch (err) {
        if (!(err instanceof AuditSealError)) throw err;
        result.unverifiable.push(`${err.code} seal=${row.seq}`);
        continue;
      }
      const source = row.source as AuditSealSource;
      const coverage = coverageOf(row);
      if (coverage === null || row.sealed_at === null) {
        broken(row);
        continue;
      }
      const fields: SealFields = {
        seq: row.seq,
        prevDigest: row.prev_digest,
        source,
        covered: "ranges" in coverage ? formatRanges(coverage.ranges) : null,
        rowIds: "rowIds" in coverage ? coverage.rowIds : null,
        rowCount: row.row_count,
        maxId: row.max_id,
        snapXmin: row.snap_xmin,
        snapXmax: row.snap_xmax,
        sealXid: row.seal_xid,
        canonVersion: row.canon_version,
        rowsDigest: row.rows_digest,
        sealedAt: row.sealed_at,
      };
      if (computeSealDigest(fields) !== row.seal_digest) broken(row);

      const sealed = await loadSealedRows(c, source, spec, coverage);
      if (BigInt(sealed.values.length) < BigInt(row.row_count)) {
        const missing = missingIds(coverage, new Set(sealed.values.map((v) => String(v[0]))));
        result.findings.push({
          code: "ROW_MISSING",
          source,
          seq: row.seq,
          count: String(missing.length),
          ids: missing.slice(0, MAX_LISTED_IDS),
        });
      } else {
        let digest: string | null = null;
        try {
          digest = computeRowsDigest(spec, sealed.values);
        } catch (err) {
          // A sealed row had a canonical form when it was sealed; losing it means the row was changed.
          if (!(err instanceof AuditSealError)) throw err;
        }
        if (digest !== row.rows_digest) {
          result.findings.push({ code: "ROWS_MISMATCH", source, seq: row.seq, count: null, ids: [] });
        }
      }

      if (source === "audit_events") {
        const before: bigint | null = prevAuditMax;
        if (before !== null) {
          const count = sealed.micros.filter((x) => x < before - BACKDATED_MICROS).length;
          if (count > 0) result.backdated.push({ seq: row.seq, count });
        }
        if (sealed.maxMicros !== null) prevAuditMax = sealed.maxMicros;
      }
    }
    if (page.length < SEAL_PAGE) break;
  }

  if (prev !== null) {
    result.head = {
      seq: prev.seq,
      sealDigest: prev.seal_digest,
      sealedAt: prev.sealed_at ?? "invalid",
      rowCount: prev.row_count,
    };
  }

  for (const d of await findDoubleCoverage(c)) {
    if (result.findings.some((f) => f.code === "CHAIN_BROKEN" && f.seq === d.seq)) continue;
    const source = isAuditSealSource(d.source) ? d.source : null;
    result.findings.push({ code: "CHAIN_BROKEN", source, seq: d.seq, count: null, ids: [] });
  }

  const floor = await loadSealFloor(c);
  result.floor = floor?.toString() ?? null;
  if (floor !== null) {
    const r = await c.query<{ n: string; ids: string[] | null }>(
      `SELECT count(*)::text AS n, (array_agg(u.id::text ORDER BY u.id))[1:${MAX_LISTED_IDS}] AS ids
         FROM (${uncoveredAuditIdsSql()}) u`,
      [`(,${floor}]`],
    );
    const found = r.rows[0]!;
    if (found.n !== "0") {
      result.findings.push({
        code: "ROW_UNCOVERED",
        source: "audit_events",
        seq: null,
        count: found.n,
        ids: found.ids ?? [],
      });
    }
  }

  for (const source of AUDIT_SEAL_SOURCES) {
    const isAudit = source === "audit_events";
    const params: (string | number)[] = isAudit ? [`(${floor ?? ""},)`] : [];
    params.push(options.maxLagMinutes ?? 0);
    const r = await c.query<{ n: string; late: string }>(
      `SELECT count(*)::text AS n,
              count(*) FILTER (
                WHERE t.${RECORDED_AT_COLUMN[source]} < now() - make_interval(mins => $${params.length}::int)
              )::text AS late
         FROM (${isAudit ? uncoveredAuditIdsSql() : uncoveredUuidIdsSql(source)}) u
         JOIN ${source} t ON t.id = u.id`,
      params,
    );
    const { n, late } = r.rows[0]!;
    result.unsealed.push({ source, rows: n });
    if (options.maxLagMinutes !== undefined && late !== "0") {
      result.findings.push({ code: "SEAL_LAG", source, seq: null, count: late, ids: [] });
    }
  }

  if (anchors !== null) checkAnchors(result, anchors, anchoredDigests, options.restoredAfterSeq);
  if (result.seals === 0) result.unverifiable.push("NO_SEALS");
  result.exitCode = result.findings.length > 0 ? 1 : result.unverifiable.length > 0 ? 3 : 0;
  return result;
}

/** Throws AuditSealError (exit 3) when the database cannot be read. */
export async function verifyAuditSeals(
  pool: Pool,
  options: VerifyAuditSealsOptions = {},
): Promise<VerifyAuditSealsResult> {
  return await inReadOnlySnapshot(pool, (c) => verifyInTransaction(c, options));
}

async function inReadOnlySnapshot<T>(pool: Pool, read: (c: PoolClient) => Promise<T>): Promise<T> {
  let c: PoolClient;
  try {
    c = await pool.connect();
  } catch (err) {
    throw toAuditSealError(err);
  }
  const onClientError = (): void => undefined;
  c.on("error", onClientError);
  let failed = false;
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return await read(c);
  } catch (err) {
    failed = true;
    throw toAuditSealError(err);
  } finally {
    await c.query("ROLLBACK").catch(() => {
      failed = true;
    });
    c.removeListener("error", onClientError);
    c.release(failed);
  }
}

export interface AuditSealHead {
  seq: string;
  sealDigest: string;
  sealedAt: string;
  rowCount: string;
}

/** The newest seal, or null when there is none. deploy/backup.sh has the same query for psql; keep them in step. */
export async function readAuditSealHead(pool: Pool): Promise<AuditSealHead | null> {
  const row = await inReadOnlySnapshot(pool, async (c) => {
    const r = await c.query<{ seq: string; seal_digest: string; sealed_at: string | null; row_count: string }>(
      `SELECT s.seq::text, s.seal_digest, ${timestampTextSql("s.sealed_at")} AS sealed_at, s.row_count::text
         FROM audit_seals s
        ORDER BY s.seq DESC
        LIMIT 1`,
    );
    return r.rows[0] ?? null;
  });
  if (row === null) return null;
  if (row.sealed_at === null) throw new AuditSealError("MALFORMED_SEAL", `seal=${row.seq} sealed_at`);
  return { seq: row.seq, sealDigest: row.seal_digest, sealedAt: row.sealed_at, rowCount: row.row_count };
}

export const ANCHOR_FORMAT = "aidevteam.audit-anchor.v1";
const MAX_ANCHOR_FILE_BYTES = 1024 * 1024;
const SEQ_RE = /^[1-9]\d{0,18}$/;

/** One anchor line, holding no audit content. */
export function formatAnchorLine(head: AuditSealHead): string {
  return `${JSON.stringify({
    format: ANCHOR_FORMAT,
    seq: head.seq,
    seal_digest: head.sealDigest,
    sealed_at: head.sealedAt,
    row_count: head.rowCount,
  })}\n`;
}

/** JSON Lines, one anchor per line, oldest or newest first. Anything unexpected makes the whole file unusable. */
export function parseAnchorFile(content: string): SealAnchor[] {
  const bad = (line: number): AuditSealError => new AuditSealError("MALFORMED_ANCHOR", `line ${line}`);
  const out: SealAnchor[] = [];
  content.split(/\r?\n/).forEach((raw, i) => {
    if (raw.trim() === "") return;
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      throw bad(i + 1);
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw bad(i + 1);
    const o = v as Record<string, unknown>;
    if (
      Object.keys(o).sort().join() !== "format,row_count,seal_digest,sealed_at,seq" ||
      o.format !== ANCHOR_FORMAT ||
      typeof o.seq !== "string" ||
      !SEQ_RE.test(o.seq) ||
      typeof o.seal_digest !== "string" ||
      !/^sha256:[0-9a-f]{64}$/.test(o.seal_digest) ||
      typeof o.sealed_at !== "string" ||
      !/^\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(o.sealed_at) ||
      typeof o.row_count !== "string" ||
      !/^[1-9]\d{0,3}$/.test(o.row_count)
    ) {
      throw bad(i + 1);
    }
    out.push({ seq: o.seq, sealDigest: o.seal_digest });
  });
  if (out.length === 0) throw new AuditSealError("MALFORMED_ANCHOR", "no anchor in file");
  return out;
}

function readAnchorFile(file: string): SealAnchor[] {
  let content: string;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_ANCHOR_FILE_BYTES) throw new Error("not a small regular file");
    content = readFileSync(file, "utf8");
  } catch {
    throw new AuditSealError("MALFORMED_ANCHOR", "file cannot be read");
  }
  return parseAnchorFile(content.replace(/^\uFEFF/, ""));
}

export const AUDIT_SEAL_VERIFY_USAGE =
  "usage: admin-cli.js audit seal verify [--anchor <file>] [--max-lag-minutes N] [--restored-after-seq N] | audit seal head";

export interface AuditSealVerifyArgs {
  anchorFile?: string;
  maxLagMinutes?: number;
  restoredAfterSeq?: string;
}

/** `args` starts after "audit". */
export function parseAuditSealVerifyArgs(args: readonly string[]): AuditSealVerifyArgs {
  const usage = (): CliUsageError => new CliUsageError(AUDIT_SEAL_VERIFY_USAGE);
  if (args[0] !== "seal" || args[1] !== "verify") throw usage();
  const out: AuditSealVerifyArgs = {};
  for (let i = 2; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (value === undefined || value === "" || value.startsWith("--")) throw usage();
    if (flag === "--anchor" && out.anchorFile === undefined) out.anchorFile = value;
    else if (flag === "--max-lag-minutes" && out.maxLagMinutes === undefined && /^[1-9]\d{0,5}$/.test(value)) {
      out.maxLagMinutes = Number(value);
    } else if (flag === "--restored-after-seq" && out.restoredAfterSeq === undefined && SEQ_RE.test(value)) {
      out.restoredAfterSeq = value;
    } else throw usage();
  }
  // It only decides how anchors are read, so on its own it would silently do nothing.
  if (out.restoredAfterSeq !== undefined && out.anchorFile === undefined) throw usage();
  return out;
}

export function formatVerifyResult(r: VerifyAuditSealsResult): string {
  const lines: string[] = [];
  for (const f of r.findings) {
    lines.push(
      [
        `finding code=${f.code}`,
        f.seq === null ? null : `seal=${f.seq}`,
        f.source === null ? null : `source=${f.source}`,
        f.count === null ? null : `rows=${f.count}`,
        f.ids.length === 0 ? null : `ids=${f.ids.join(",")}`,
      ]
        .filter((x) => x !== null)
        .join(" "),
    );
  }
  for (const u of r.unverifiable) lines.push(`unverifiable ${u}`);
  for (const b of r.backdated) lines.push(`warning code=BACKDATED seal=${b.seq} source=audit_events rows=${b.count}`);
  for (const u of r.unsealed) lines.push(`unsealed source=${u.source} rows=${u.rows}`);
  if (r.anchor === "none") lines.push("anchor=none: không chứng minh được trước chủ DB");
  else {
    lines.push(`anchor=${r.anchor} matched=${r.anchorsMatched} superseded=${r.superseded.join(",") || "none"}`);
    if (r.anchor === "superseded") lines.push("warning: mọi neo đều cũ hơn lần restore, không chứng minh được trước chủ DB");
  }
  if (r.head) lines.push(`head seq=${r.head.seq} digest=${r.head.sealDigest} sealed_at=${r.head.sealedAt}`);
  const outcome = { 0: "ok", 1: "mismatch", 3: "unverifiable" }[r.exitCode];
  lines.push(`result=${outcome} seals=${r.seals} floor=${r.floor ?? "none"}`);
  return `${lines.join("\n")}\n`;
}

export interface AuditSealVerifyDeps {
  /** Called only after the arguments and the anchor file are valid. */
  openPool: () => Pool;
  write: (text: string) => void;
}

/** CLI entry. Usage errors throw CliUsageError (exit 2); every other failure returns 3, never 1. */
export async function runAuditSealVerify(args: readonly string[], deps: AuditSealVerifyDeps): Promise<number> {
  const opts = parseAuditSealVerifyArgs(args);
  let pool: Pool | null = null;
  try {
    const anchors = opts.anchorFile === undefined ? null : readAnchorFile(opts.anchorFile);
    pool = deps.openPool();
    const r = await verifyAuditSeals(pool, {
      anchors,
      ...(opts.maxLagMinutes === undefined ? {} : { maxLagMinutes: opts.maxLagMinutes }),
      ...(opts.restoredAfterSeq === undefined ? {} : { restoredAfterSeq: opts.restoredAfterSeq }),
    });
    deps.write(formatVerifyResult(r));
    return r.exitCode;
  } catch (err) {
    const missingUrl = pool === null && !(err instanceof AuditSealError);
    const reason = missingUrl ? "DATABASE_ERROR: DATABASE_URL is not set or not valid" : toAuditSealError(err).message;
    deps.write(`unverifiable ${reason}\nresult=unverifiable\n`);
    return 3;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}

export const AUDIT_SEAL_HEAD_USAGE = "usage: admin-cli.js audit seal head";

export interface AuditSealHeadDeps extends AuditSealVerifyDeps {
  writeError: (text: string) => void;
}

/**
 * P1-08F: print the newest seal as one anchor line. Returns 0 printed, 3 cannot read, 4 no seals yet; usage errors
 * throw (2). Only the anchor goes to stdout, so `> file` never leaves a half-valid anchor file.
 */
export async function runAuditSealHead(args: readonly string[], deps: AuditSealHeadDeps): Promise<number> {
  if (args.length !== 2 || args[0] !== "seal" || args[1] !== "head") throw new CliUsageError(AUDIT_SEAL_HEAD_USAGE);
  let pool: Pool | null = null;
  try {
    pool = deps.openPool();
    const head = await readAuditSealHead(pool);
    if (head === null) {
      deps.writeError("no anchor: NO_SEALS: audit_seals is empty (is AUDIT_SEAL_ENABLED on?)\n");
      return 4;
    }
    const line = formatAnchorLine(head);
    parseAnchorFile(line); // never print a line that verify would reject later
    deps.write(line);
    return 0;
  } catch (err) {
    const reason = pool === null ? "DATABASE_ERROR: DATABASE_URL is not set or not valid" : toAuditSealError(err).message;
    deps.writeError(`no anchor: ${reason}\n`);
    return 3;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}
