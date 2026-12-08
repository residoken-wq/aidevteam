import { z } from "zod";
import { APPROVAL_DECISIONS, APPROVAL_ENVIRONMENTS } from "./approval";
import { rejectNullBytes } from "./common";
import { sha256Hex } from "./github-issue";
import { ProjectSlugSchema } from "./project";
import { toHoChiMinhDateString } from "./usage-analytics";

export const AUDIT_SEARCH_MAX_DAYS = 92;
export const AUDIT_SEARCH_MAX_LIMIT = 200;
export const AUDIT_SEARCH_DEFAULT_LIMIT = 50;
export const APPROVAL_RECEIPTS_EXPORT_MAX_ROWS = 10_000;
export const APPROVAL_RECEIPTS_EXPORT_NOTE =
  "Bản sao để lưu trữ. Không phải nguồn approval." as const;

export const AUDIT_ACTION_PREFIX_REGEX = /^[a-z0-9_.]{1,64}$/;
export const POSITIVE_BIGINT_STRING_REGEX = /^[1-9]\d{0,17}$/;

const HO_CHI_MINH_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATE_ONLY_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export const AuditEventDtoSchema = z
  .object({
    id: z.number().int(),
    action: z.string(),
    actorGithubUserId: z.number().int().nullable(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    occurredAt: z.string(),
  })
  .strict();

export type AuditEventDto = z.infer<typeof AuditEventDtoSchema>;

export const AuditSearchQuerySchema = z
  .object({
    action: z
      .string()
      .regex(AUDIT_ACTION_PREFIX_REGEX, "action prefix must match ^[a-z0-9_.]{1,64}$")
      .optional(),
    actor: z
      .string()
      .regex(POSITIVE_BIGINT_STRING_REGEX, "actor must be a positive numeric GitHub user ID")
      .optional(),
    target_type: rejectNullBytes(z.string().min(1).max(64)).optional(),
    from: rejectNullBytes(z.string().min(1).max(64)).optional(),
    to: rejectNullBytes(z.string().min(1).max(64)).optional(),
    before_id: z
      .string()
      .regex(POSITIVE_BIGINT_STRING_REGEX, "before_id must be a positive integer")
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(AUDIT_SEARCH_MAX_LIMIT)
      .default(AUDIT_SEARCH_DEFAULT_LIMIT),
  })
  .strict();

export type AuditSearchQuery = z.infer<typeof AuditSearchQuerySchema>;

export const AuditSearchResponseSchema = z
  .object({
    items: z.array(AuditEventDtoSchema),
    next_before_id: z.number().int().nullable(),
  })
  .strict();

export type AuditSearchResponse = z.infer<typeof AuditSearchResponseSchema>;

/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) so an action prefix is matched literally
 * with `LIKE $n || '%' ESCAPE '\'`.
 */
export function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[\\%_]/g, "\\$&");
}

export interface ParsedTimeBound {
  queryIso: string;
  displayIso: string;
  effectiveMs: number;
  exclusiveEnd: boolean;
  dateLabel: string;
}

export type ParseTimeBoundResult =
  | { ok: true; bound: ParsedTimeBound }
  | { ok: false; message: string };

/**
 * Parses an ISO-8601 timestamp (with Z or offset) or a calendar date YYYY-MM-DD (interpreted in Asia/Ho_Chi_Minh).
 */
export function parseTimeBound(raw: string, edge: "from" | "to"): ParseTimeBoundResult {
  const dateMatch = DATE_ONLY_REGEX.exec(raw);
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() + 1 !== month ||
      probe.getUTCDate() !== day
    ) {
      return { ok: false, message: "invalid calendar date" };
    }
    const startMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - HO_CHI_MINH_OFFSET_MS;
    if (edge === "from") {
      const iso = new Date(startMs).toISOString();
      return {
        ok: true,
        bound: {
          queryIso: iso,
          displayIso: iso,
          effectiveMs: startMs,
          exclusiveEnd: false,
          dateLabel: raw,
        },
      };
    }
    const nextDayStartMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) - HO_CHI_MINH_OFFSET_MS;
    return {
      ok: true,
      bound: {
        queryIso: new Date(nextDayStartMs).toISOString(),
        displayIso: new Date(nextDayStartMs - 1).toISOString(),
        effectiveMs: nextDayStartMs - 1,
        exclusiveEnd: true,
        dateLabel: raw,
      },
    };
  }

  if (!ISO_DATETIME_REGEX.test(raw)) {
    return { ok: false, message: "must be an ISO-8601 timestamp with timezone or YYYY-MM-DD" };
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return { ok: false, message: "invalid ISO-8601 timestamp" };
  }
  const iso = new Date(ms).toISOString();
  return {
    ok: true,
    bound: {
      queryIso: iso,
      displayIso: iso,
      effectiveMs: ms,
      exclusiveEnd: false,
      dateLabel: toHoChiMinhDateString(iso),
    },
  };
}

export type ResolveTimeRangeResult =
  | {
      ok: true;
      from: ParsedTimeBound | null;
      to: ParsedTimeBound | null;
    }
  | {
      ok: false;
      path: "from" | "to";
      message: string;
    };

export function resolveTimeRange(params: {
  from?: string;
  to?: string;
  maxDays?: number;
}): ResolveTimeRangeResult {
  let parsedFrom: ParsedTimeBound | null = null;
  let parsedTo: ParsedTimeBound | null = null;

  if (params.from !== undefined) {
    const r = parseTimeBound(params.from, "from");
    if (!r.ok) return { ok: false, path: "from", message: r.message };
    parsedFrom = r.bound;
  }

  if (params.to !== undefined) {
    const r = parseTimeBound(params.to, "to");
    if (!r.ok) return { ok: false, path: "to", message: r.message };
    parsedTo = r.bound;
  }

  if (parsedFrom && parsedTo) {
    if (parsedFrom.effectiveMs > parsedTo.effectiveMs) {
      return { ok: false, path: "from", message: "from must be before or equal to to" };
    }
    if (params.maxDays !== undefined) {
      const maxMs = params.maxDays * 24 * 60 * 60 * 1000;
      if (parsedTo.effectiveMs - parsedFrom.effectiveMs > maxMs) {
        return {
          ok: false,
          path: "to",
          message: `time range must not exceed ${params.maxDays} days`,
        };
      }
    }
  }

  return { ok: true, from: parsedFrom, to: parsedTo };
}

export const APPROVAL_RECEIPT_CSV_HEADERS = [
  "id",
  "project_slug",
  "environment",
  "decision",
  "target_sha",
  "release_manifest_digest",
  "pipeline_run_id",
  "approver_github_user_id",
  "decided_at",
  "recorded_at",
  "source_repo_id",
  "source_comment_id",
  "source_comment_url",
] as const;

export const ApprovalReceiptsExportFormatSchema = z.enum(["json", "csv"]);
export type ApprovalReceiptsExportFormat = z.infer<typeof ApprovalReceiptsExportFormatSchema>;

export const ApprovalReceiptsExportQuerySchema = z
  .object({
    format: ApprovalReceiptsExportFormatSchema,
    from: rejectNullBytes(z.string().min(1).max(64)),
    to: rejectNullBytes(z.string().min(1).max(64)),
    project: ProjectSlugSchema.optional(),
  })
  .strict();

export type ApprovalReceiptsExportQuery = z.infer<typeof ApprovalReceiptsExportQuerySchema>;

export const ApprovalReceiptExportRowSchema = z
  .object({
    id: z.string().uuid(),
    project_slug: z.string(),
    environment: z.enum(APPROVAL_ENVIRONMENTS),
    decision: z.enum(APPROVAL_DECISIONS),
    target_sha: z.string(),
    release_manifest_digest: z.string(),
    pipeline_run_id: z.string(),
    approver_github_user_id: z.number().int().positive(),
    decided_at: z.string(),
    recorded_at: z.string(),
    source_repo_id: z.number().int().positive(),
    source_comment_id: z.number().int().positive(),
    source_comment_url: z.string(),
  })
  .strict();

export type ApprovalReceiptExportRow = z.infer<typeof ApprovalReceiptExportRowSchema>;

export const ApprovalReceiptsExportMetaSchema = z
  .object({
    generated_at: z.string(),
    org_slug: z.string(),
    range: z
      .object({
        from: z.string(),
        to: z.string(),
      })
      .strict(),
    row_count: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    note: z.literal(APPROVAL_RECEIPTS_EXPORT_NOTE),
  })
  .strict();

export type ApprovalReceiptsExportMeta = z.infer<typeof ApprovalReceiptsExportMetaSchema>;

export const ApprovalReceiptsExportJsonSchema = z
  .object({
    export_meta: ApprovalReceiptsExportMetaSchema,
    rows: z.array(ApprovalReceiptExportRowSchema),
  })
  .strict();

export type ApprovalReceiptsExportJson = z.infer<typeof ApprovalReceiptsExportJsonSchema>;

function compareAsciiOrCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/**
 * Deterministic canonical JSON serialization:
 * - Object keys sorted ascending by Unicode code point
 * - Undefined object properties omitted
 * - UTF-8 string output with zero whitespace
 */
export function canonicalizeJsonForExport(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("canonicalizeJsonForExport does not support non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonForExport(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort(compareAsciiOrCodePoints);
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalizeJsonForExport(obj[k])}`)
      .join(",")}}`;
  }
  throw new Error(`Unsupported type in canonicalizeJsonForExport: ${typeof value}`);
}

export function computeExportRowsSha256(rows: readonly ApprovalReceiptExportRow[]): string {
  return sha256Hex(canonicalizeJsonForExport(rows));
}

export function buildApprovalReceiptsJsonExport(params: {
  orgSlug: string;
  range: { from: string; to: string };
  rows: readonly ApprovalReceiptExportRow[];
  generatedAt?: Date;
}): ApprovalReceiptsExportJson {
  const validatedRows = params.rows.map((r) => ApprovalReceiptExportRowSchema.parse(r));
  const generatedAt = (params.generatedAt ?? new Date()).toISOString();
  const sha256 = computeExportRowsSha256(validatedRows);

  return ApprovalReceiptsExportJsonSchema.parse({
    export_meta: {
      generated_at: generatedAt,
      org_slug: params.orgSlug,
      range: {
        from: params.range.from,
        to: params.range.to,
      },
      row_count: validatedRows.length,
      sha256,
      note: APPROVAL_RECEIPTS_EXPORT_NOTE,
    },
    rows: validatedRows,
  });
}

/**
 * Neutralizes spreadsheet formula injection by prefixing cells starting with
 * `=`, `+`, `-`, `@`, `\t`, or `\r` with a leading single quote `'`.
 */
export function sanitizeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Formats a single CSV field according to RFC 4180 after applying CSV injection sanitization.
 */
export function formatCsvField(value: string | number | null | undefined): string {
  const safe = sanitizeCsvCell(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildApprovalReceiptsCsvExport(
  rows: readonly ApprovalReceiptExportRow[],
): string {
  const headerLine = APPROVAL_RECEIPT_CSV_HEADERS.map((h) => formatCsvField(h)).join(",");
  const lines = [headerLine];
  for (const row of rows) {
    const cells = APPROVAL_RECEIPT_CSV_HEADERS.map((col) => formatCsvField(row[col]));
    lines.push(cells.join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function buildApprovalReceiptsFilename(params: {
  orgSlug: string;
  fromLabel: string;
  toLabel: string;
  format: ApprovalReceiptsExportFormat;
}): string {
  const safeToken = (val: string) => {
    if (!/^[a-zA-Z0-9._-]+$/.test(val)) {
      throw new Error(`Invalid filename token: ${val}`);
    }
    return val;
  };
  const org = safeToken(params.orgSlug);
  const from = safeToken(params.fromLabel);
  const to = safeToken(params.toLabel);
  return `approval-receipts-${org}-${from}-${to}.${params.format}`;
}
