import { z } from "zod";
import { rejectNullBytes } from "./common";
import { canonicalJson, sha256Hex } from "./github-issue";
import { SupportSemverSchema } from "./support-registry";

/**
 * Pure contracts, deterministic manifest digesting, diffing, and publish-readiness
 * evaluation for release documentation artifacts (P9-05A, P9-05B).
 *
 * - Pure & side-effect free: no node:* imports, no network/GitHub/AI/DB/FS calls.
 * - Callers must filter out bot/Claude reviews before invoking `evaluateDocPublishReadiness`.
 */

export const DOC_ARTIFACT_MAX_ITEMS = 200;
export const DOC_ARTIFACT_MAX_PATH_CHARS = 512;
export const DOC_ARTIFACT_VERSION_MAX_CHARS = 64;
export const DOC_ARTIFACT_TIMESTAMP_MAX_CHARS = 64;
export const DOC_ARTIFACT_MAX_REVIEWS = 500;
export const DOC_ARTIFACT_MAX_AUTHORS = 200;
const MAX_PARSE_ISSUES = 10;

export const DOC_ARTIFACT_KINDS = [
  "release_notes",
  "changelog",
  "faq",
  "guide",
  "screenshot",
  "video",
] as const;
export const DocArtifactKindSchema = z.enum(DOC_ARTIFACT_KINDS);
export type DocArtifactKind = z.infer<typeof DocArtifactKindSchema>;

export const DOC_ARTIFACT_LOCALES = ["vi", "en"] as const;
export const DocArtifactLocaleSchema = z.enum(DOC_ARTIFACT_LOCALES);
export type DocArtifactLocale = z.infer<typeof DocArtifactLocaleSchema>;

export const DOC_PUBLISH_BLOCKED_REASONS = [
  "review_missing",
  "review_for_stale_digest",
  "self_review_only",
  "changes_requested_latest",
  "version_not_deployed",
  "target_sha_mismatch",
  "reviewer_not_eligible",
  "self_review_exception_invalid",
] as const;
export const DocPublishBlockedReasonSchema = z.enum(DOC_PUBLISH_BLOCKED_REASONS);
export type DocPublishBlockedReason = z.infer<typeof DocPublishBlockedReasonSchema>;

export const DOC_PUBLISH_OVERRIDES = ["self_review_exception"] as const;
export const DocPublishOverrideSchema = z.enum(DOC_PUBLISH_OVERRIDES);
export type DocPublishOverride = z.infer<typeof DocPublishOverrideSchema>;

export const DOC_PUBLISH_REVIEW_DECISIONS = ["approve", "request_changes"] as const;
export const DocPublishReviewDecisionSchema = z.enum(DOC_PUBLISH_REVIEW_DECISIONS);
export type DocPublishReviewDecision = z.infer<typeof DocPublishReviewDecisionSchema>;

const Sha40HexSchema = rejectNullBytes(
  z.string().regex(/^[0-9a-f]{40}$/, "target_sha must be 40 lowercase hex characters"),
);

const Sha64HexSchema = rejectNullBytes(
  z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex characters"),
);

const Sha256DigestSchema = rejectNullBytes(
  z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/, "digest must match sha256:<64 lowercase hex>"),
);

const DocSemverSchema = rejectNullBytes(
  SupportSemverSchema.pipe(
    z
      .string()
      .max(
        DOC_ARTIFACT_VERSION_MAX_CHARS,
        `release_version: at most ${DOC_ARTIFACT_VERSION_MAX_CHARS} characters`,
      ),
  ),
);

const GithubUserIdSchema = z
  .number()
  .int("github user id must be an integer")
  .positive("github user id must be positive")
  .max(Number.MAX_SAFE_INTEGER, "github user id exceeds safe integer range");

const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_DATETIME_REGEX.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return false;
  }

  if (match[8] !== "Z") {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }

  return Number.isFinite(Date.parse(value));
}

function makeIsoTimestampSchema(field: string) {
  return rejectNullBytes(
    z
      .string()
      .min(1, `${field} is required`)
      .max(
        DOC_ARTIFACT_TIMESTAMP_MAX_CHARS,
        `${field}: at most ${DOC_ARTIFACT_TIMESTAMP_MAX_CHARS} characters`,
      )
      .refine(
        isValidIsoTimestamp,
        `${field} must be a valid ISO-8601 datetime with timezone (e.g. Z or +07:00)`,
      ),
  );
}

const IsoTimestampSchema = makeIsoTimestampSchema("reviewed_at");
const RecordedAtTimestampSchema = makeIsoTimestampSchema("recorded_at");

function isValidRelativeArtifactPath(value: string): boolean {
  if (value.startsWith("/") || value.endsWith("/")) return false;
  if (value.includes("..") || value.includes("//")) return false;
  const segments = value.split("/");
  return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export const DocArtifactPathSchema = rejectNullBytes(
  z
    .string()
    .min(1, "artifact path is required")
    .max(
      DOC_ARTIFACT_MAX_PATH_CHARS,
      `artifact path: at most ${DOC_ARTIFACT_MAX_PATH_CHARS} characters`,
    )
    .regex(
      /^[A-Za-z0-9._/-]+$/,
      "artifact path may only contain [A-Za-z0-9._/-]",
    )
    .refine(
      isValidRelativeArtifactPath,
      "artifact path must be a clean relative path without '..', '.', leading '/', or '//'",
    ),
);

export const DocArtifactItemSchema = z
  .object({
    path: DocArtifactPathSchema,
    kind: DocArtifactKindSchema,
    sha256: Sha64HexSchema,
    bytes: z
      .number()
      .int("bytes must be an integer")
      .min(1, "bytes must be >= 1")
      .max(Number.MAX_SAFE_INTEGER, "bytes exceeds safe integer range"),
    locale: DocArtifactLocaleSchema,
  })
  .strict();

export type DocArtifactItem = z.infer<typeof DocArtifactItemSchema>;

export const DocArtifactManifestSchema = z
  .object({
    schema_version: z.literal(1),
    release_version: DocSemverSchema,
    target_sha: Sha40HexSchema,
    release_manifest_digest: Sha256DigestSchema,
    artifacts: z
      .array(DocArtifactItemSchema)
      .min(1, "at least one artifact is required")
      .max(DOC_ARTIFACT_MAX_ITEMS, `at most ${DOC_ARTIFACT_MAX_ITEMS} artifacts allowed`),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < data.artifacts.length; i++) {
      const item = data.artifacts[i];
      if (!item) continue;
      if (seen.has(item.path)) {
        ctx.addIssue({
          code: "custom",
          path: ["artifacts", i, "path"],
          message: "artifact paths must be unique",
        });
      }
      seen.add(item.path);
    }
  });

export type DocArtifactManifest = z.infer<typeof DocArtifactManifestSchema>;

export type ParseDocArtifactManifestResult =
  | {
      readonly ok: true;
      readonly manifest: DocArtifactManifest;
    }
  | {
      readonly ok: false;
      readonly reason: "manifest_invalid";
      readonly issues: string[];
    };

/**
 * Pure fail-closed parser for DocArtifactManifest.
 * Returned `issues` contain field paths only (at most 10), never input values.
 */
export function parseDocArtifactManifest(raw: unknown): ParseDocArtifactManifestResult {
  const parsed = DocArtifactManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) =>
      issue.path.length > 0 ? issue.path.join(".") : "root",
    );
    return {
      ok: false,
      reason: "manifest_invalid",
      issues: [...new Set(paths)].slice(0, MAX_PARSE_ISSUES),
    };
  }
  return { ok: true, manifest: parsed.data };
}

function compareStringsLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic canonical JSON serialization for DocArtifactManifest.
 * Sorts `artifacts` by `path` and sorts all object keys via shared `canonicalJson`.
 * Does not mutate the input manifest.
 */
export function canonicalizeDocArtifactManifest(manifest: DocArtifactManifest): string {
  const validated = DocArtifactManifestSchema.parse(manifest);
  const prepared: DocArtifactManifest = {
    ...validated,
    artifacts: [...validated.artifacts]
      .map((item) => ({ ...item }))
      .sort((a, b) => compareStringsLex(a.path, b.path)),
  };
  return canonicalJson(prepared);
}

/**
 * Computes `"sha256:" + lowercase hex(sha256(utf8(canonical)))` for a DocArtifactManifest.
 */
export function computeDocArtifactManifestDigest(manifest: DocArtifactManifest): string {
  return `sha256:${sha256Hex(canonicalizeDocArtifactManifest(manifest))}`;
}

export const DocPublishReviewSchema = z
  .object({
    id: z
      .number()
      .int("review id must be an integer")
      .positive("review id must be positive")
      .max(Number.MAX_SAFE_INTEGER, "review id exceeds safe integer range")
      .optional(),
    reviewer_github_user_id: GithubUserIdSchema,
    manifest_digest: Sha256DigestSchema,
    decision: DocPublishReviewDecisionSchema,
    reviewed_at: IsoTimestampSchema,
  })
  .strict();

export type DocPublishReview = z.infer<typeof DocPublishReviewSchema>;

export const DocPublishDeployedSchema = z
  .object({
    version: DocSemverSchema,
    target_sha: Sha40HexSchema,
  })
  .strict();

export type DocPublishDeployed = z.infer<typeof DocPublishDeployedSchema>;

export const DocPublishSelfReviewExceptionSchema = z
  .object({
    enabled: z.literal(true),
    approved_by_github_user_id: GithubUserIdSchema,
    reason: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(10, "reason: at least 10 characters")
            .max(500, "reason: at most 500 characters"),
        ),
    ),
    recorded_at: RecordedAtTimestampSchema,
  })
  .strict();

export type DocPublishSelfReviewException = z.infer<
  typeof DocPublishSelfReviewExceptionSchema
>;

export const EvaluateDocPublishReadinessInputSchema = z
  .object({
    manifest: DocArtifactManifestSchema,
    reviews: z
      .array(DocPublishReviewSchema)
      .max(DOC_ARTIFACT_MAX_REVIEWS, `at most ${DOC_ARTIFACT_MAX_REVIEWS} reviews allowed`),
    author_github_user_ids: z
      .array(GithubUserIdSchema)
      .max(DOC_ARTIFACT_MAX_AUTHORS, `at most ${DOC_ARTIFACT_MAX_AUTHORS} authors allowed`),
    eligible_reviewer_github_user_ids: z
      .array(GithubUserIdSchema)
      .max(
        DOC_ARTIFACT_MAX_AUTHORS,
        `at most ${DOC_ARTIFACT_MAX_AUTHORS} eligible reviewers allowed`,
      )
      .optional(),
    self_review_exception: DocPublishSelfReviewExceptionSchema.nullable().optional(),
    deployed: DocPublishDeployedSchema.nullable(),
  })
  .strict();

export type EvaluateDocPublishReadinessInput = z.input<
  typeof EvaluateDocPublishReadinessInputSchema
>;

export const DocPublishReadinessResultSchema = z
  .object({
    ready: z.boolean(),
    blocked: z.array(DocPublishBlockedReasonSchema),
    overrides: z.array(DocPublishOverrideSchema),
    requiresHuman: z.literal(true),
  })
  .strict();

export type DocPublishReadinessResult = z.infer<typeof DocPublishReadinessResultSchema>;

/** Returns > 0 when review `a` is newer than review `b` (by `reviewed_at`, then `id`, fail-closed on ties). */
function compareReviewsChronological(a: DocPublishReview, b: DocPublishReview): number {
  const timeDiff = Date.parse(a.reviewed_at) - Date.parse(b.reviewed_at);
  if (timeDiff !== 0) return timeDiff;

  const idDiff = (a.id ?? 0) - (b.id ?? 0);
  if (idDiff !== 0) return idDiff;

  if (a.decision !== b.decision) {
    return a.decision === "request_changes" ? 1 : -1;
  }
  return 0;
}

function isValidSelfReviewException(
  exception: DocPublishSelfReviewException,
  authorIds: ReadonlySet<number>,
  eligibleIds: ReadonlySet<number> | undefined,
): boolean {
  if (authorIds.has(exception.approved_by_github_user_id)) {
    return false;
  }
  if (eligibleIds !== undefined && !eligibleIds.has(exception.approved_by_github_user_id)) {
    return false;
  }
  return true;
}

/**
 * Pure fail-closed evaluator determining whether a DocArtifactManifest is ready to publish.
 * Does not persist any decision and always returns `requiresHuman: true`.
 * Callers must pass only human reviews (never bot/Claude reviews).
 */
export function evaluateDocPublishReadiness(
  input: EvaluateDocPublishReadinessInput,
): DocPublishReadinessResult {
  const parsed = EvaluateDocPublishReadinessInputSchema.parse(input);
  const currentDigest = computeDocArtifactManifestDigest(parsed.manifest);
  const authorIds = new Set(parsed.author_github_user_ids);
  const eligibleIds =
    parsed.eligible_reviewer_github_user_ids !== undefined
      ? new Set(parsed.eligible_reviewer_github_user_ids)
      : undefined;

  const latestByReviewer = new Map<number, DocPublishReview>();
  let hasStaleApprove = false;

  for (const review of parsed.reviews) {
    if (review.manifest_digest !== currentDigest) {
      if (review.decision === "approve") {
        hasStaleApprove = true;
      }
      continue;
    }

    const existing = latestByReviewer.get(review.reviewer_github_user_id);
    if (!existing || compareReviewsChronological(review, existing) > 0) {
      latestByReviewer.set(review.reviewer_github_user_id, review);
    }
  }

  const latestApprovals: DocPublishReview[] = [];
  let hasChangesRequestedLatest = false;

  for (const latest of latestByReviewer.values()) {
    if (latest.decision === "approve") {
      latestApprovals.push(latest);
    } else {
      hasChangesRequestedLatest = true;
    }
  }

  const blocked: DocPublishBlockedReason[] = [];
  const overrides: DocPublishOverride[] = [];

  if (latestApprovals.length === 0) {
    blocked.push(hasStaleApprove ? "review_for_stale_digest" : "review_missing");
  } else {
    const eligibleApprovals =
      eligibleIds !== undefined
        ? latestApprovals.filter((r) => eligibleIds.has(r.reviewer_github_user_id))
        : latestApprovals;

    if (eligibleApprovals.length === 0) {
      blocked.push("reviewer_not_eligible");
    } else if (eligibleApprovals.every((r) => authorIds.has(r.reviewer_github_user_id))) {
      const exception = parsed.self_review_exception ?? null;
      if (exception !== null) {
        if (isValidSelfReviewException(exception, authorIds, eligibleIds)) {
          overrides.push("self_review_exception");
        } else {
          blocked.push("self_review_only", "self_review_exception_invalid");
        }
      } else {
        blocked.push("self_review_only");
      }
    }
  }

  if (hasChangesRequestedLatest) {
    blocked.push("changes_requested_latest");
  }

  if (parsed.deployed === null) {
    blocked.push("version_not_deployed");
  } else {
    if (parsed.deployed.version !== parsed.manifest.release_version) {
      blocked.push("version_not_deployed");
    }
    if (parsed.deployed.target_sha !== parsed.manifest.target_sha) {
      blocked.push("target_sha_mismatch");
    }
  }

  return {
    ready: blocked.length === 0,
    blocked,
    overrides,
    requiresHuman: true,
  };
}

export interface DocArtifactShaChange {
  path: string;
  before_sha256: string;
  after_sha256: string;
}

export interface DocArtifactManifestDiff {
  added: string[];
  removed: string[];
  changed: DocArtifactShaChange[];
  metadata_changed: boolean;
  digest_changed: boolean;
  before_digest: string;
  after_digest: string;
}

/**
 * Deterministic diff between two DocArtifactManifests (added, removed, and sha256-changed paths),
 * showing that any modification alters the digest and invalidates prior digest-pinned reviews.
 */
export function diffDocArtifactManifests(
  a: DocArtifactManifest,
  b: DocArtifactManifest,
): DocArtifactManifestDiff {
  const before = DocArtifactManifestSchema.parse(a);
  const after = DocArtifactManifestSchema.parse(b);

  const beforeDigest = computeDocArtifactManifestDigest(before);
  const afterDigest = computeDocArtifactManifestDigest(after);

  const beforeMap = new Map<string, DocArtifactItem>();
  for (const item of before.artifacts) {
    beforeMap.set(item.path, item);
  }

  const afterMap = new Map<string, DocArtifactItem>();
  for (const item of after.artifacts) {
    afterMap.set(item.path, item);
  }

  const added: string[] = [];
  const removed: string[] = [];
  const changed: DocArtifactShaChange[] = [];

  let metadataChanged =
    before.schema_version !== after.schema_version ||
    before.release_version !== after.release_version ||
    before.target_sha !== after.target_sha ||
    before.release_manifest_digest !== after.release_manifest_digest;

  for (const path of beforeMap.keys()) {
    if (!afterMap.has(path)) {
      removed.push(path);
    }
  }

  for (const [path, afterItem] of afterMap.entries()) {
    const beforeItem = beforeMap.get(path);
    if (!beforeItem) {
      added.push(path);
      continue;
    }
    if (beforeItem.sha256 !== afterItem.sha256) {
      changed.push({
        path,
        before_sha256: beforeItem.sha256,
        after_sha256: afterItem.sha256,
      });
    }
    if (
      beforeItem.kind !== afterItem.kind ||
      beforeItem.bytes !== afterItem.bytes ||
      beforeItem.locale !== afterItem.locale
    ) {
      metadataChanged = true;
    }
  }

  added.sort(compareStringsLex);
  removed.sort(compareStringsLex);
  changed.sort((x, y) => compareStringsLex(x.path, y.path));

  return {
    added,
    removed,
    changed,
    metadata_changed: metadataChanged,
    digest_changed: beforeDigest !== afterDigest,
    before_digest: beforeDigest,
    after_digest: afterDigest,
  };
}
