import { z } from "zod";
import { rejectNullBytes } from "./common";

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
