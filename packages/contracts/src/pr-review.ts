import { z } from "zod";
import { GithubSha40Schema } from "./github-sync";

export const PR_REVIEW_VERDICTS = ["PASS", "CHANGES_REQUIRED", "INCONCLUSIVE"] as const;
export type PrReviewVerdict = (typeof PR_REVIEW_VERDICTS)[number];

export const PR_REVIEW_STATUSES = ["queued", "running", "completed", "failed"] as const;
export type PrReviewStatus = (typeof PR_REVIEW_STATUSES)[number];

export const PR_REVIEW_FINDING_SEVERITIES = ["info", "minor", "major"] as const;
export type PrReviewFindingSeverity = (typeof PR_REVIEW_FINDING_SEVERITIES)[number];

export const PR_REVIEW_ACCEPTANCE_RESULTS = ["met", "not_met", "unclear"] as const;
export type PrReviewAcceptanceResult = (typeof PR_REVIEW_ACCEPTANCE_RESULTS)[number];

export const PR_REVIEW_MAX_FILES = 300;
export const PR_REVIEW_MAX_PATCH_CHARS = 150_000;

export const PrReviewFindingSchema = z
  .object({
    severity: z.enum(PR_REVIEW_FINDING_SEVERITIES),
    file: z.string().max(500).optional(),
    line: z.number().int().positive().optional(),
    text: z.string().max(1000),
  })
  .strict();
export type PrReviewFinding = z.infer<typeof PrReviewFindingSchema>;

export const PrReviewAcceptanceItemSchema = z
  .object({
    id: z.string().max(20),
    result: z.enum(PR_REVIEW_ACCEPTANCE_RESULTS),
    note: z.string().max(500),
  })
  .strict();
export type PrReviewAcceptanceItem = z.infer<typeof PrReviewAcceptanceItemSchema>;

export const PrReviewModelOutputSchema = z
  .object({
    verdict: z.enum(PR_REVIEW_VERDICTS),
    findings: z.array(PrReviewFindingSchema).max(50),
    acceptance: z.array(PrReviewAcceptanceItemSchema).max(50),
    summary: z.string().max(2000),
  })
  .strict();
export type PrReviewModelOutput = z.infer<typeof PrReviewModelOutputSchema>;

export const PrReviewSchema = z
  .object({
    id: z.string().uuid(),
    repoId: z.number().int().positive(),
    repoFullName: z.string(),
    prNumber: z.number().int().positive(),
    headSha: GithubSha40Schema.nullable(),
    baseSha: GithubSha40Schema.nullable(),
    status: z.enum(PR_REVIEW_STATUSES),
    verdict: z.enum(PR_REVIEW_VERDICTS).nullable(),
    inconclusiveReason: z.string().nullable(),
    findings: z.array(PrReviewFindingSchema),
    acceptance: z.array(PrReviewAcceptanceItemSchema),
    summary: z.string().nullable(),
    truncated: z.boolean(),
    model: z.string().nullable(),
    requestedAt: z.string(),
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    stale: z.boolean(),
  })
  .strict();
export type PrReview = z.infer<typeof PrReviewSchema>;

export const TaskPrReviewsResponseSchema = z
  .object({
    items: z.array(PrReviewSchema),
    claudePrReviewEnabled: z.boolean(),
  })
  .strict();
export type TaskPrReviewsResponse = z.infer<typeof TaskPrReviewsResponseSchema>;

export interface DecideReviewVerdictInput {
  modelOutput?: PrReviewModelOutput | null;
  truncated?: boolean;
  errorReason?: string | null;
}

export interface DecideReviewVerdictResult {
  verdict: PrReviewVerdict;
  inconclusiveReason: string | null;
}

/**
 * Server-authoritative PR review verdict decision (fail-closed).
 * Never returns PASS when any error occurred, diff was truncated, major findings exist,
 * or acceptance criteria are not_met / unclear.
 */
export function decideReviewVerdict(input: DecideReviewVerdictInput): DecideReviewVerdictResult {
  if (input.errorReason) {
    return {
      verdict: "INCONCLUSIVE",
      inconclusiveReason: input.errorReason,
    };
  }

  const out = input.modelOutput;
  if (!out) {
    return {
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "missing_model_output",
    };
  }

  const hasMajor = out.findings.some((f) => f.severity === "major");
  const hasNotMet = out.acceptance.some((a) => a.result === "not_met");
  const hasUnclear = out.acceptance.some((a) => a.result === "unclear");
  const isTruncated = Boolean(input.truncated);

  if (hasMajor || hasNotMet) {
    return {
      verdict: "CHANGES_REQUIRED",
      inconclusiveReason: null,
    };
  }

  if (out.verdict === "CHANGES_REQUIRED") {
    return {
      verdict: "CHANGES_REQUIRED",
      inconclusiveReason: null,
    };
  }

  if (out.verdict === "INCONCLUSIVE") {
    return {
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "model_inconclusive",
    };
  }

  if (isTruncated) {
    return {
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "truncated",
    };
  }

  if (hasUnclear) {
    return {
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "acceptance_unclear",
    };
  }

  return {
    verdict: "PASS",
    inconclusiveReason: null,
  };
}
