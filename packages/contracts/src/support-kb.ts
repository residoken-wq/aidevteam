import { z } from "zod";
import { rejectNullBytes } from "./common";
import { sha256Hex } from "./github-issue";
import { SupportEnvironmentSchema, SupportSemverSchema } from "./support-registry";

/**
 * Product/version-scoped Support Knowledge Base contracts (P8-03A).
 * Pure schemas and helpers safe for both browser and server bundles (no node:* imports).
 */

export const KB_TITLE_MAX_CHARS = 200;
export const KB_BODY_MAX_BYTES = 64 * 1024;
export const KB_QUERY_MAX_CHARS = 500;
export const KB_SEARCH_DEFAULT_LIMIT = 5;
export const KB_SEARCH_MAX_LIMIT = 10;

const Utf8Encoder = (
  globalThis as unknown as { TextEncoder: new () => { encode(input: string): Uint8Array } }
).TextEncoder;

function utf8ByteLength(value: string): number {
  return new Utf8Encoder().encode(value).length;
}

export const SupportKbDocumentStatusSchema = z.enum(["draft", "approved", "archived"]);
export type SupportKbDocumentStatus = z.infer<typeof SupportKbDocumentStatusSchema>;

export const SupportKbDocKeySchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,127}$/,
    "doc_key must be 1-128 chars of lowercase letters, digits, '.', '_' or '-'",
  )
  .refine((v) => !v.includes(".."), "doc_key must not contain '..'");

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

export function parseSemver(version: string): ParsedSemver | null {
  const m = SEMVER_RE.exec(version);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = m[4] ? m[4].split(".") : [];
  return { major, minor, patch, prerelease };
}

function comparePrereleaseId(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = Number(a) - Number(b);
    return diff === 0 ? 0 : diff < 0 ? -1 : 1;
  }
  // SemVer 2.0.0 §11.4.3: numeric identifiers always have lower precedence than non-numeric identifiers.
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * SemVer 2.0.0 comparison returning -1, 0, or 1.
 * Throws if either string does not conform to SupportSemverSchema.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error("Invalid semver string passed to compareSemver");
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.min(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const cmp = comparePrereleaseId(pa.prerelease[i]!, pb.prerelease[i]!);
    if (cmp !== 0) return cmp;
  }
  if (pa.prerelease.length === pb.prerelease.length) return 0;
  return pa.prerelease.length < pb.prerelease.length ? -1 : 1;
}

export interface KbDocVersionRange {
  readonly min_release_version: string | null;
  readonly max_release_version: string | null;
}

export interface KbVersionContext {
  readonly release_version: string | null;
  readonly verified: boolean;
}

/**
 * Pure applicability rule for KB documents:
 * - When verified=false or release_version=null, ONLY unversioned docs (both bounds null) apply.
 * - When verified=true and release_version is valid semver, check inclusive [min, max] bounds.
 */
export function isDocApplicable(doc: KbDocVersionRange, ctx: KbVersionContext): boolean {
  if (!ctx.verified || ctx.release_version === null) {
    return doc.min_release_version === null && doc.max_release_version === null;
  }
  if (parseSemver(ctx.release_version) === null) {
    return false;
  }
  if (doc.min_release_version !== null) {
    if (parseSemver(doc.min_release_version) === null) return false;
    if (compareSemver(ctx.release_version, doc.min_release_version) < 0) return false;
  }
  if (doc.max_release_version !== null) {
    if (parseSemver(doc.max_release_version) === null) return false;
    if (compareSemver(ctx.release_version, doc.max_release_version) > 0) return false;
  }
  return true;
}

/** Deterministic SHA-256 hex digest of a KB document's title and markdown body. */
export function computeKbContentSha256(title: string, bodyMarkdown: string): string {
  return sha256Hex(JSON.stringify({ title, body_markdown: bodyMarkdown }));
}

export const SupportKbDocumentCreateSchema = z
  .object({
    doc_key: SupportKbDocKeySchema,
    title: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(1, "title is required")
            .max(KB_TITLE_MAX_CHARS, `title: at most ${KB_TITLE_MAX_CHARS} characters`),
        ),
    ),
    body_markdown: rejectNullBytes(
      z
        .string()
        .refine((v) => v.trim().length > 0, "body_markdown is required")
        .refine(
          (v) => utf8ByteLength(v) <= KB_BODY_MAX_BYTES,
          `body_markdown: at most ${KB_BODY_MAX_BYTES} bytes`,
        ),
    ),
    min_release_version: SupportSemverSchema.nullable().optional(),
    max_release_version: SupportSemverSchema.nullable().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.min_release_version && val.max_release_version) {
      if (compareSemver(val.min_release_version, val.max_release_version) > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["min_release_version"],
          message: "min_release_version must not be greater than max_release_version",
        });
      }
    }
  });

export const SupportKbDocumentSchema = z
  .object({
    id: z.string().uuid(),
    product_id: z.string().uuid(),
    doc_key: SupportKbDocKeySchema,
    revision: z.number().int().min(1),
    title: z.string().min(1).max(KB_TITLE_MAX_CHARS),
    body_markdown: z.string().min(1),
    content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    status: SupportKbDocumentStatusSchema,
    min_release_version: SupportSemverSchema.nullable(),
    max_release_version: SupportSemverSchema.nullable(),
    created_by: z.number().int().positive(),
    approved_by: z.number().int().positive().nullable(),
    approved_at: z.string().nullable(),
    created_at: z.string(),
  })
  .strict();

export const SupportKbDocumentListQuerySchema = z
  .object({
    status: SupportKbDocumentStatusSchema.optional(),
    doc_key: SupportKbDocKeySchema.optional(),
    latest_only: z.enum(["true", "false"]).default("true"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const SupportKbDocumentListResponseSchema = z
  .object({
    items: z.array(SupportKbDocumentSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export const SupportKbSearchQuerySchema = z
  .object({
    q: rejectNullBytes(z.string().max(KB_QUERY_MAX_CHARS, `q: at most ${KB_QUERY_MAX_CHARS} characters`)).default(""),
    environment: SupportEnvironmentSchema.optional(),
    release_version: rejectNullBytes(z.string().max(128)).optional(),
    limit: z.coerce.number().int().min(1).max(KB_SEARCH_MAX_LIMIT).default(KB_SEARCH_DEFAULT_LIMIT),
  })
  .strict();

export const SupportKbCitationSchema = z
  .object({
    document_id: z.string().uuid(),
    doc_key: SupportKbDocKeySchema,
    revision: z.number().int().min(1),
    title: z.string(),
    content_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    snippet: z.string(),
  })
  .strict();

export const SupportKbSearchResponseSchema = z
  .object({
    items: z.array(SupportKbCitationSchema),
    release_version: z.string().max(128).nullable(),
    release_version_verified: z.boolean(),
  })
  .strict();

export type SupportKbDocumentCreate = z.infer<typeof SupportKbDocumentCreateSchema>;
export type SupportKbDocument = z.infer<typeof SupportKbDocumentSchema>;
export type SupportKbDocumentListQuery = z.infer<typeof SupportKbDocumentListQuerySchema>;
export type SupportKbDocumentListResponse = z.infer<typeof SupportKbDocumentListResponseSchema>;
export type SupportKbSearchQuery = z.infer<typeof SupportKbSearchQuerySchema>;
export type SupportKbCitation = z.infer<typeof SupportKbCitationSchema>;
export type SupportKbSearchResponse = z.infer<typeof SupportKbSearchResponseSchema>;
