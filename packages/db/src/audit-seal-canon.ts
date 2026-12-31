import { createHash } from "node:crypto";

/**
 * P1-08C (docs/architecture/proposals/P1-08_AUDIT_TAMPER_EVIDENCE.md §4.2, §4.6): canonical serialisation and digests
 * for audit sealing. Pure functions, no database access.
 *
 * Every value reaches this module as text produced by PostgreSQL. Nothing here may go through `Date` or `Number`:
 * a JavaScript Date drops microseconds and Number drops digits of large integers.
 *
 * A released version is frozen. Changing a column list, an expression or a rule needs a new `canon_version`;
 * old seals are always verified with the version they were written with.
 */

export const AUDIT_SEAL_SOURCES = [
  "audit_events",
  "release_approvals",
  "release_manifests",
  "hotfix_events",
] as const;
export type AuditSealSource = (typeof AUDIT_SEAL_SOURCES)[number];

export const CURRENT_CANON_VERSION = 1;

export type AuditSealErrorCode =
  | "NOT_CANONICAL" // a value has no canonical form (e.g. an infinite timestamp)
  | "UNKNOWN_CANON_VERSION"
  | "UNKNOWN_SOURCE"
  | "MALFORMED_SEAL"
  | "MALFORMED_ANCHOR"
  | "DATABASE_ERROR";

/** Messages carry codes, source names, row ids and seal numbers only, never row content. */
export class AuditSealError extends Error {
  constructor(
    readonly code: AuditSealErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "AuditSealError";
  }
}

type ColumnKind = "text" | "timestamp";
interface ColumnSpec {
  readonly name: string;
  readonly kind: ColumnKind;
  readonly nullable: boolean;
}

export interface CanonSpec {
  readonly tag: string;
  /** First column is always `id`; the order is part of the format. */
  readonly columns: readonly ColumnSpec[];
}

const text = (name: string, nullable = false): ColumnSpec => ({ name, kind: "text", nullable });
const timestamp = (name: string): ColumnSpec => ({ name, kind: "timestamp", nullable: false });

const CANON_SPECS: ReadonlyMap<number, Readonly<Record<AuditSealSource, CanonSpec>>> = new Map([
  [
    1,
    {
      audit_events: {
        tag: "aidevteam.audit-row.v1",
        columns: [
          text("id"),
          text("org_id", true),
          text("actor_user_id", true),
          text("actor_github_user_id", true),
          text("action"),
          text("target_type", true),
          text("target_id", true),
          text("request_id", true),
          text("metadata"),
          timestamp("occurred_at"),
        ],
      },
      release_approvals: {
        tag: "aidevteam.release-approval-row.v1",
        columns: [
          text("id"),
          text("org_id"),
          text("project_id"),
          text("manifest_id"),
          text("environment"),
          text("decision"),
          text("target_sha"),
          text("release_manifest_digest"),
          text("pipeline_run_id"),
          text("approver_github_user_id"),
          text("source_comment_id"),
          text("source_repo_id"),
          text("source_comment_url"),
          timestamp("decided_at"),
          timestamp("recorded_at"),
        ],
      },
      release_manifests: {
        tag: "aidevteam.release-manifest-row.v1",
        columns: [
          text("id"),
          text("org_id"),
          text("project_id"),
          text("digest"),
          text("target_sha"),
          text("release_version"),
          text("kind"),
          text("canonical_json"),
          text("created_by_github_user_id"),
          timestamp("created_at"),
        ],
      },
      hotfix_events: {
        tag: "aidevteam.hotfix-event-row.v1",
        columns: [
          text("id"),
          text("org_id"),
          text("project_id"),
          text("hotfix_id"),
          text("from_state", true),
          text("to_state"),
          text("actor_github_user_id"),
          text("evidence"),
          timestamp("created_at"),
        ],
      },
    },
  ],
]);

export const KNOWN_CANON_VERSIONS: readonly number[] = [...CANON_SPECS.keys()];

export function isAuditSealSource(value: string): value is AuditSealSource {
  return (AUDIT_SEAL_SOURCES as readonly string[]).includes(value);
}

/** Fails closed for a version or source this build does not know. */
export function canonSpec(version: number, source: string): CanonSpec {
  const bySource = CANON_SPECS.get(version);
  if (!bySource) throw new AuditSealError("UNKNOWN_CANON_VERSION", `canon_version=${version}`);
  if (!isAuditSealSource(source)) throw new AuditSealError("UNKNOWN_SOURCE", "source is not in the fixed list");
  return bySource[source];
}

/**
 * UTC with microseconds, independent of the session's TimeZone and DateStyle. The value is NULL, and so rejected by
 * `canonicalRow`, for infinite timestamps and for years before 1 AD: to_char prints 2026 BC and 2026 AD identically.
 */
export function timestampTextSql(expression: string): string {
  return (
    `CASE WHEN isfinite(${expression}) AND ${expression} >= '0001-01-01 00:00:00+00'::timestamptz ` +
    `THEN to_char(${expression} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`
  );
}

/** Select-list expressions, in canonical order. Names come only from the constants above, never from input. */
export function canonicalSelectList(spec: CanonSpec, alias: string): string[] {
  return spec.columns.map((c) =>
    c.kind === "timestamp" ? timestampTextSql(`${alias}.${c.name}`) : `${alias}.${c.name}::text`,
  );
}

/** One canonical line: a JSON array of strings or nulls, terminated by a line feed. */
export function canonicalRow(spec: CanonSpec, values: readonly (string | null)[]): string {
  if (values.length !== spec.columns.length) {
    throw new AuditSealError("NOT_CANONICAL", `${spec.tag}: expected ${spec.columns.length} values`);
  }
  spec.columns.forEach((c, i) => {
    const v = values[i];
    if (v === null ? !c.nullable : typeof v !== "string") {
      throw new AuditSealError("NOT_CANONICAL", `${spec.tag}: column ${c.name} of row id=${String(values[0])}`);
    }
  });
  return `${JSON.stringify([spec.tag, ...values])}\n`;
}

export function sha256Digest(chunks: Iterable<string>): string {
  const h = createHash("sha256");
  for (const c of chunks) h.update(c, "utf8");
  return `sha256:${h.digest("hex")}`;
}

/** `rows` must already be ordered by id ascending. */
export function computeRowsDigest(spec: CanonSpec, rows: readonly (readonly (string | null)[])[]): string {
  return sha256Digest(rows.map((r) => canonicalRow(spec, r)));
}

/** Inclusive id interval. */
export interface IdRange {
  first: bigint;
  last: bigint;
}

/** Merge ascending, distinct ids into maximal runs. */
export function idsToRanges(ids: readonly bigint[]): IdRange[] {
  const out: IdRange[] = [];
  let prev: bigint | null = null;
  for (const id of ids) {
    if (prev !== null && id <= prev) throw new AuditSealError("MALFORMED_SEAL", "ids must be strictly ascending");
    const tail = out[out.length - 1];
    if (tail && id === tail.last + 1n) tail.last = id;
    else out.push({ first: id, last: id });
    prev = id;
  }
  return out;
}

/** Canonical form used in the seal digest, e.g. "1-4,9-9". */
export function formatRanges(ranges: readonly IdRange[]): string {
  return ranges.map((r) => `${r.first}-${r.last}`).join(",");
}

export function countRanges(ranges: readonly IdRange[]): bigint {
  return ranges.reduce((n, r) => n + (r.last - r.first + 1n), 0n);
}

/** PostgreSQL int8multirange literal. */
export function rangesToMultirange(ranges: readonly IdRange[]): string {
  return `{${ranges.map((r) => `[${r.first},${r.last + 1n})`).join(",")}}`;
}

/** Parse int8multirange output, which PostgreSQL normalises to "[a,b)". Unbounded ranges are malformed here. */
export function parseMultirange(value: string): IdRange[] {
  const inner = /^\{(.*)\}$/.exec(value)?.[1];
  if (inner === undefined) throw new AuditSealError("MALFORMED_SEAL", "covered is not a multirange");
  if (inner === "") return [];
  return inner.split(/,(?=\[|\()/).map((part) => {
    const m = /^\[(-?\d+),(-?\d+)\)$/.exec(part);
    if (!m) throw new AuditSealError("MALFORMED_SEAL", "covered has an unbounded range");
    return { first: BigInt(m[1]!), last: BigInt(m[2]!) - 1n };
  });
}

/** A seal as text. Exactly one of `covered` (audit_events) and `rowIds` (UUID-keyed tables) is set. */
export interface SealFields {
  seq: string;
  prevDigest: string | null;
  source: AuditSealSource;
  covered: string | null;
  rowIds: readonly string[] | null;
  rowCount: string;
  maxId: string | null;
  snapXmin: string;
  snapXmax: string;
  sealXid: string;
  canonVersion: string;
  rowsDigest: string;
  sealedAt: string;
}

export const SEAL_TAG = "aidevteam.audit-seal.v1";

export function canonicalSeal(s: SealFields): string {
  return `${JSON.stringify([
    SEAL_TAG,
    s.seq,
    s.prevDigest,
    s.source,
    s.covered,
    s.rowIds === null ? null : s.rowIds.join(","),
    s.rowCount,
    s.maxId,
    s.snapXmin,
    s.snapXmax,
    s.sealXid,
    s.canonVersion,
    s.rowsDigest,
    s.sealedAt,
  ])}\n`;
}

export function computeSealDigest(s: SealFields): string {
  return sha256Digest([canonicalSeal(s)]);
}
