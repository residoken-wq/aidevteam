import { z } from "zod";
import { rejectNullBytes } from "./common";
import { TaskPrFixLoopSchema } from "./fix-loop";
import { sanitizeUntrustedGithubMarkdown, truncateSafe } from "./github-issue";
import { GithubSha40Schema } from "./github-sync";
import { redact } from "./redact";

export const CLAUDE_REVIEW_CHECK_NAME = "claude-review" as const;
export const GITHUB_CHECK_OUTPUT_MAX_LENGTH = 60_000;
export const GITHUB_CHECK_CONCLUSIONS = ["success", "failure", "neutral"] as const;
export type GithubCheckConclusion = (typeof GITHUB_CHECK_CONCLUSIONS)[number];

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
    file: rejectNullBytes(z.string().max(500)).optional(),
    line: z.number().int().positive().optional(),
    text: rejectNullBytes(z.string().max(1000)),
  })
  .strict();
export type PrReviewFinding = z.infer<typeof PrReviewFindingSchema>;

export const PrReviewAcceptanceItemSchema = z
  .object({
    id: rejectNullBytes(z.string().max(20)),
    result: z.enum(PR_REVIEW_ACCEPTANCE_RESULTS),
    note: rejectNullBytes(z.string().max(500)),
  })
  .strict();
export type PrReviewAcceptanceItem = z.infer<typeof PrReviewAcceptanceItemSchema>;

export const PrReviewModelOutputSchema = z
  .object({
    verdict: z.enum(PR_REVIEW_VERDICTS),
    findings: z.array(PrReviewFindingSchema).max(50),
    acceptance: z.array(PrReviewAcceptanceItemSchema).max(50),
    summary: rejectNullBytes(z.string().max(2000)),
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
    checkRunId: z.number().int().positive().nullable().optional(),
    checkRunUrl: z.string().nullable().optional(),
    publishedAt: z.string().nullable().optional(),
  })
  .strict();
export type PrReview = z.infer<typeof PrReviewSchema>;

export const TaskPrReviewsResponseSchema = z
  .object({
    items: z.array(PrReviewSchema),
    fixLoops: z.array(TaskPrFixLoopSchema).optional(),
    claudePrReviewEnabled: z.boolean(),
    githubChecksPublishEnabled: z.boolean().optional(),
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

/**
 * Pure mapping from PR review verdict to GitHub check run conclusion.
 * Only PASS maps to "success"; any unexpected value throws (fail-closed).
 */
export function mapReviewVerdictToCheckConclusion(verdict: string): GithubCheckConclusion {
  switch (verdict) {
    case "PASS":
      return "success";
    case "CHANGES_REQUIRED":
      return "failure";
    case "INCONCLUSIVE":
      return "neutral";
    default:
      throw new Error(`Invalid PR review verdict: ${String(verdict)}`);
  }
}

export interface ClaudeReviewCheckCandidate {
  name: string;
  appId?: number | null;
  app_id?: number | null;
}

/**
 * Pure check-run source pinning (fail-closed):
 * returns true only when name === "claude-review", trustedAppId is a valid positive integer,
 * and the check run's app_id matches trustedAppId.
 */
export function isTrustedClaudeReviewCheck(
  checkRun: ClaudeReviewCheckCandidate,
  trustedAppId: number | null | undefined,
): boolean {
  if (
    trustedAppId === null ||
    trustedAppId === undefined ||
    !Number.isSafeInteger(trustedAppId) ||
    trustedAppId <= 0
  ) {
    return false;
  }
  if (checkRun.name !== CLAUDE_REVIEW_CHECK_NAME) {
    return false;
  }
  const appId = checkRun.appId !== undefined ? checkRun.appId : checkRun.app_id;
  if (appId === null || appId === undefined || !Number.isSafeInteger(appId) || appId <= 0) {
    return false;
  }
  return appId === trustedAppId;
}

export interface RenderClaudeReviewCheckInput {
  projectSlug: string;
  taskNumber: number;
  reviewId: string;
  prNumber: number;
  verdict: PrReviewVerdict;
  inconclusiveReason?: string | null;
  summary?: string | null;
  findings: readonly PrReviewFinding[];
  truncated?: boolean;
  publicBaseUrl?: string;
}

export interface RenderedClaudeReviewCheckOutput {
  title: string;
  summary: string;
  text: string;
}

function capCheckFieldWithMarker(content: string, maxLen: number = GITHUB_CHECK_OUTPUT_MAX_LENGTH): string {
  if (content.length <= maxLen) return content;
  const suffix = "\n\n...[truncated]";
  const budget = Math.max(0, maxLen - suffix.length);
  return `${truncateSafe(content, budget)}${suffix}`;
}

/**
 * Pure renderer for GitHub check run `output` from a completed PR review.
 * Never embeds user names, emails, or author_login; redacts secrets/PII and neutralizes untrusted Markdown.
 */
export function renderClaudeReviewCheckOutput(
  input: RenderClaudeReviewCheckInput,
): RenderedClaudeReviewCheckOutput {
  // Validate verdict via fail-closed mapper first.
  mapReviewVerdictToCheckConclusion(input.verdict);

  let majorCount = 0;
  let minorCount = 0;
  let infoCount = 0;
  for (const f of input.findings) {
    if (f.severity === "major") majorCount++;
    else if (f.severity === "minor") minorCount++;
    else if (f.severity === "info") infoCount++;
  }

  const taskPath = `/projects/${encodeURIComponent(input.projectSlug)}/tasks/${input.taskNumber}`;
  const controlCenterUrl = input.publicBaseUrl
    ? `${input.publicBaseUrl.replace(/\/+$/, "")}${taskPath}`
    : taskPath;

  const reasonSuffix =
    input.inconclusiveReason && input.inconclusiveReason.trim().length > 0
      ? ` (${sanitizeUntrustedGithubMarkdown(redact(input.inconclusiveReason.trim()))})`
      : "";

  const summarySections: string[] = [
    "AI quality check — not a human approval",
    "",
    `- **Verdict:** ${input.verdict}${reasonSuffix}`,
    `- **Findings:** major=${majorCount}, minor=${minorCount}, info=${infoCount}${input.truncated ? " (truncated)" : ""}`,
    `- **Control Center:** ${controlCenterUrl}`,
  ];

  if (input.summary && input.summary.trim().length > 0) {
    summarySections.push("", "## Summary", sanitizeUntrustedGithubMarkdown(redact(input.summary.trim())));
  }

  const findingLines =
    input.findings.length === 0
      ? "No findings."
      : input.findings
          .map((f) => {
            const safeFile = f.file ? sanitizeUntrustedGithubMarkdown(redact(f.file)) : null;
            const loc = safeFile ? `${safeFile}${f.line !== undefined ? `:${f.line}` : ""}` : null;
            const safeText = sanitizeUntrustedGithubMarkdown(redact(f.text));
            return `- **[${f.severity}]** ${loc ? `\`${loc}\` — ` : ""}${safeText}`;
          })
          .join("\n");

  return {
    title: input.verdict,
    summary: capCheckFieldWithMarker(summarySections.join("\n")),
    text: capCheckFieldWithMarker(findingLines),
  };
}
