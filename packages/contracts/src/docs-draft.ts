import { z } from "zod";
import { rejectNullBytes } from "./common";
import {
  computeDocArtifactManifestDigest,
  DocArtifactManifestSchema,
  DocPublishBlockedReasonSchema,
  type DocArtifactManifest,
} from "./doc-artifact";
import { canonicalJson, sha256Hex, utf8ByteLength } from "./github-issue";

export const DOCS_DRAFT_MODEL = "claude-haiku-5-5" as const;
export const DOCS_DRAFT_STATUS_BANNER = "DRAFT — chưa được duyệt" as const;
export const DOCS_DRAFT_STATES = ["DRAFT", "REVIEWED", "PUBLISHED"] as const;
export type DocsDraftState = (typeof DOCS_DRAFT_STATES)[number];
export const DocsDraftStateSchema = z.enum(DOCS_DRAFT_STATES);

export const DocsDraftReleaseHighlightSchema = z
  .object({
    category: z.enum(["feat", "fix", "perf", "docs", "chore", "other"]),
    description: rejectNullBytes(z.string().min(1).max(1000)),
  })
  .strict();

export const DocsDraftReleaseNotesSchema = z
  .object({
    title: rejectNullBytes(z.string().min(1).max(300)),
    summary: rejectNullBytes(z.string().min(1).max(4000)),
    highlights: z.array(DocsDraftReleaseHighlightSchema).max(50),
    knownIssues: z.array(rejectNullBytes(z.string().min(1).max(1000))).max(30),
    rollbackNotes: rejectNullBytes(z.string().max(2000)),
  })
  .strict();

export const DocsDraftFaqEntrySchema = z
  .object({
    question: rejectNullBytes(z.string().min(1).max(500)),
    answer: rejectNullBytes(z.string().min(1).max(2000)),
    affectedRoles: z.array(rejectNullBytes(z.string().min(1).max(64))).max(10),
    screenPath: rejectNullBytes(z.string().max(200)).nullable(),
  })
  .strict();

export const DocsDraftUserDocChangeRowSchema = z
  .object({
    changeSummary: rejectNullBytes(z.string().min(1).max(500)),
    screenPath: rejectNullBytes(z.string().min(1).max(200)),
    affectedRoles: z.array(rejectNullBytes(z.string().min(1).max(64))).max(10),
    userGuideSection: rejectNullBytes(z.string().min(1).max(200)),
    updateGuidePage: z.boolean(),
    status: z.enum(["pending", "not_needed"]),
  })
  .strict();

export const DocsDraftContentSchema = z
  .object({
    statusBanner: rejectNullBytes(z.string().min(1).max(200)),
    releaseNotes: DocsDraftReleaseNotesSchema,
    faqEntries: z.array(DocsDraftFaqEntrySchema).max(30),
    userDocChanges: z.array(DocsDraftUserDocChangeRowSchema).max(50),
  })
  .strict();

export type DocsDraftContent = z.infer<typeof DocsDraftContentSchema>;

export const DocsDraftGenerateRequestSchema = z
  .object({
    releaseVersion: rejectNullBytes(
      z.string().regex(/^\d+\.\d+\.\d+$/, "releaseVersion must match X.Y.Z"),
    ),
    targetSha: rejectNullBytes(
      z.string().regex(/^[0-9a-f]{40}$/, "targetSha must be 40 lowercase hex characters"),
    ),
    manifestDigest: rejectNullBytes(
      z.string().regex(/^sha256:[0-9a-f]{64}$/, "manifestDigest must match sha256:<64 hex>"),
    ).optional(),
    providerAccountId: z.string().uuid().optional(),
  })
  .strict();

export type DocsDraftGenerateRequest = z.infer<typeof DocsDraftGenerateRequestSchema>;

const DocsDraftDigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, "contentDigest must match sha256:<64 hex>");

/** The reviewer names the digest they read; the server refuses it when the document has changed since. */
export const DocsDraftReviewRequestSchema = z
  .object({ contentDigest: rejectNullBytes(DocsDraftDigestSchema) })
  .strict();

export type DocsDraftReviewRequest = z.infer<typeof DocsDraftReviewRequestSchema>;

/**
 * The doc-artifact manifest of one draft (P9-05C): a single artifact holding the canonical content JSON.
 * Its digest therefore covers the content, release version, target SHA and release manifest together.
 * Returns null when the draft is not bound to a release manifest or any field is invalid (fail closed).
 */
export function buildDocsDraftArtifactManifest(input: {
  releaseVersion: string;
  targetSha: string;
  releaseManifestDigest: string | null;
  content: unknown;
}): DocArtifactManifest | null {
  const canonical = canonicalJson(input.content);
  const parsed = DocArtifactManifestSchema.safeParse({
    schema_version: 1,
    release_version: input.releaseVersion,
    target_sha: input.targetSha,
    release_manifest_digest: input.releaseManifestDigest,
    artifacts: [
      {
        path: "release-docs.json",
        kind: "release_notes",
        sha256: sha256Hex(canonical),
        bytes: utf8ByteLength(canonical),
        locale: "vi",
      },
    ],
  });
  return parsed.success ? parsed.data : null;
}

/** Digest shown to reviewers and stored with the review and the publication. */
export function computeDocsDraftDigest(
  input: Parameters<typeof buildDocsDraftArtifactManifest>[0],
): string | null {
  const manifest = buildDocsDraftArtifactManifest(input);
  return manifest === null ? null : computeDocArtifactManifestDigest(manifest);
}

export const DocsDraftPersonSchema = z
  .object({ githubUserId: z.number().int().positive(), githubLogin: z.string().nullable() })
  .strict();

export type DocsDraftPerson = z.infer<typeof DocsDraftPersonSchema>;

export const DocsDraftReviewSchema = z
  .object({
    contentDigest: DocsDraftDigestSchema,
    reviewer: DocsDraftPersonSchema,
    reviewedAt: z.string(),
    /** false when the document no longer matches the reviewed digest. */
    current: z.boolean(),
  })
  .strict();

export type DocsDraftReview = z.infer<typeof DocsDraftReviewSchema>;

/** Immutable record of a published document. `version` counts publications of the same release. */
export const DocsPublicationSchema = z
  .object({
    version: z.number().int().positive(),
    contentDigest: DocsDraftDigestSchema,
    releaseManifestDigest: DocsDraftDigestSchema,
    targetSha: z.string(),
    reviewer: DocsDraftPersonSchema,
    reviewedAt: z.string(),
    publisher: DocsDraftPersonSchema,
    publishedAt: z.string(),
  })
  .strict();

export type DocsPublication = z.infer<typeof DocsPublicationSchema>;

export const DocsDraftListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    state: DocsDraftStateSchema.optional(),
    releaseVersion: rejectNullBytes(
      z.string().regex(/^\d+\.\d+\.\d+$/, "releaseVersion must match X.Y.Z"),
    ).optional(),
  })
  .strict();

export type DocsDraftListQuery = z.infer<typeof DocsDraftListQuerySchema>;

export const DocsDraftSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    projectId: z.string().uuid(),
    projectSlug: z.string(),
    releaseVersion: z.string(),
    targetSha: z.string(),
    state: DocsDraftStateSchema,
    content: DocsDraftContentSchema,
    model: z.string(),
    usageId: z.string().uuid().nullable(),
    contentTruncated: z.boolean(),
    createdBy: z.string().uuid(),
    createdAt: z.string(),
    updatedAt: z.string(),
    /** null: no release manifest is bound to this version and SHA, so the document cannot be reviewed. */
    releaseManifestDigest: DocsDraftDigestSchema.nullable(),
    contentDigest: DocsDraftDigestSchema.nullable(),
    /** The person who requested the draft plus everyone who edited it. None of them may review or publish. */
    authors: z.array(DocsDraftPersonSchema),
    review: DocsDraftReviewSchema.nullable(),
    publication: DocsPublicationSchema.nullable(),
    /** Why publishing would be refused now. null: not evaluated (list responses, already published). */
    publishBlocked: z.array(DocPublishBlockedReasonSchema).nullable(),
  })
  .strict();

export type DocsDraft = z.infer<typeof DocsDraftSchema>;

export const DocsDraftListResponseSchema = z
  .object({
    items: z.array(DocsDraftSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export type DocsDraftListResponse = z.infer<typeof DocsDraftListResponseSchema>;
