import { z } from "zod";
import { rejectNullBytes, SlugSchema } from "./common";

/**
 * P4-01/P4-03/P4-07 agent runs. Statuses and transitions mirror docs/architecture/STATE_MACHINES.md §2 (OWNER APPROVED
 * 26/11/2026, D-2026-11-26-07); run.test.ts fails if the two diverge. Migration 0010 enforces the same transitions in DB.
 */
export const RUN_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  QUEUED: ["RUNNING", "CANCELLED"],
  RUNNING: ["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  INTERRUPTED: [],
};

export function isAllowedRunTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

/** Strict output contract from mock runner. Must parse and have status: "SUCCESS" to succeed. */
export const MockOutputSchema = z
  .object({
    status: z.enum(["SUCCESS", "FAILED"]),
    summary: rejectNullBytes(z.string().max(2000, "summary: at most 2000 characters")),
  })
  .strict();
export type MockOutput = z.infer<typeof MockOutputSchema>;

export const RUN_EXECUTION_MODES = ["worker", "assisted"] as const;
export type RunExecutionMode = (typeof RUN_EXECUTION_MODES)[number];

export const ASSISTED_TOOLS = ["claude_code", "codex", "agy"] as const;
export type AssistedTool = (typeof ASSISTED_TOOLS)[number];

/**
 * GitHub PR URL pattern for assisted runs: https://github.com/<owner>/<repo>/pull/<n>
 */
export const GITHUB_PR_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/([1-9][0-9]*)$/;

export const CreateAssistedRunSchema = z
  .object({
    tool: z.enum(ASSISTED_TOOLS),
  })
  .strict();
export type CreateAssistedRunInput = z.infer<typeof CreateAssistedRunSchema>;

export const LinkAssistedPrSchema = z
  .object({
    prUrl: rejectNullBytes(z.string().trim().min(1).max(500)),
  })
  .strict();
export type LinkAssistedPrInput = z.infer<typeof LinkAssistedPrSchema>;

export const AssistedBriefResponseSchema = z
  .object({
    runId: z.string().uuid(),
    projectSlug: z.string(),
    taskNumber: z.number().int().positive(),
    tool: z.enum(ASSISTED_TOOLS),
    repoFullName: z.string().nullable(),
    branchHint: z.string(),
    title: z.string(),
    description: z.string().nullable(),
    acceptanceCriteria: z.array(z.string()),
    reminders: z.array(z.string()),
    briefText: z.string(),
  })
  .strict();
export type AssistedBriefResponse = z.infer<typeof AssistedBriefResponseSchema>;

export const DispatchRunSchema = z
  .object({
    workerSlug: SlugSchema,
  })
  .strict();
export type DispatchRunInput = z.infer<typeof DispatchRunSchema>;

export const RunAgentConfigVersionSchema = z
  .object({
    version: z.number().int().min(1),
    model: z.string().nullable(),
  })
  .strict();
export type RunAgentConfigVersion = z.infer<typeof RunAgentConfigVersionSchema>;

/**
 * Run DTO returned by API.
 * Never includes org_id or unredacted raw logs (CLAUDE.md §9).
 */
export const RunSchema = z
  .object({
    id: z.string().uuid(),
    projectSlug: z.string(),
    taskNumber: z.number().int().positive(),
    workerSlug: z.string().nullable(),
    executionMode: z.enum(RUN_EXECUTION_MODES).optional(),
    assistedTool: z.enum(ASSISTED_TOOLS).nullable().optional(),
    assistedPrUrl: z.string().nullable().optional(),
    status: z.enum(RUN_STATUSES),
    attempt: z.number().int().positive(),
    queuedAt: z.string(),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    outputSummary: z.string().nullable(),
    log: z.string().nullable(),
    errorCode: z.string().nullable(),
    retryOf: z.string().uuid().nullable(),
    retryCount: z.number().int().min(0).max(3),
    deadLetteredAt: z.string().nullable(),
    deadLetterReason: z.enum(["max_retries", "circuit_open"]).nullable(),
    fixReviewId: z.string().uuid().nullable().optional(),
    agentConfigVersion: RunAgentConfigVersionSchema.nullable().optional(),
  })
  .strict();
export type Run = z.infer<typeof RunSchema>;

export const RunListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(500).default(200),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    status: z.enum(RUN_STATUSES).optional(),
  })
  .strict();
export type RunListQuery = z.infer<typeof RunListQuerySchema>;

/**
 * Filter status for org runs query.
 * Accepts single status ('QUEUED'), comma-separated ('QUEUED,RUNNING'), or array (['QUEUED', 'RUNNING']).
 */
export const StatusListQuerySchema = z.preprocess((val) => {
  if (val === undefined || val === null || val === "") return undefined;
  if (Array.isArray(val)) {
    return val.flatMap((v) => (typeof v === "string" ? v.split(",").map((x) => x.trim()) : v)).filter(Boolean);
  }
  if (typeof val === "string") {
    return val.split(",").map((x) => x.trim()).filter(Boolean);
  }
  return val;
}, z.array(z.enum(RUN_STATUSES)).min(1).optional());

/**
 * P3-09: Org-wide runs list query: GET /runs (run:read).
 * limit <= 100, default 50.
 */
export const RunsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    status: StatusListQuerySchema,
    project: SlugSchema.optional(),
    worker: SlugSchema.optional(),
  })
  .strict();
export type RunsQuery = z.infer<typeof RunsQuerySchema>;

/**
 * P3-09: Org-wide runs list response with total count.
 */
export const RunsResponseSchema = z
  .object({
    items: z.array(RunSchema),
    total: z.number().int().min(0),
    limit: z.number().int().min(1),
    offset: z.number().int().min(0),
  })
  .strict();
export type RunsResponse = z.infer<typeof RunsResponseSchema>;

/**
 * UXR-14: Stored patch proposal returned by GET /runs/:id/patch-proposals (run:read).
 */
export const RunPatchProposalSchema = z
  .object({
    id: z.string().uuid(),
    runId: z.string().uuid(),
    summary: z.string(),
    patch: z.string(),
    touchedPaths: z.array(z.string()),
    notes: z.array(z.string()),
    redacted: z.boolean(),
    createdAt: z.string(),
  })
  .strict();
export type RunPatchProposal = z.infer<typeof RunPatchProposalSchema>;

export const RunPatchProposalsResponseSchema = z
  .object({
    items: z.array(RunPatchProposalSchema),
  })
  .strict();
export type RunPatchProposalsResponse = z.infer<typeof RunPatchProposalsResponseSchema>;

