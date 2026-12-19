import { z } from "zod";
import {
  GITHUB_CHECK_RUN_STATUSES,
  GITHUB_COMMIT_STATUS_STATES,
  GITHUB_ISSUE_PR_STATES,
  GithubRepoFullNameSchema,
  GithubSha40Schema,
} from "./github-sync";
import { CLAUDE_REVIEW_CHECK_NAME } from "./pr-review";

export const PROJECT_GITHUB_PR_STATES = ["open", "closed", "all"] as const;
export type ProjectGithubPrState = (typeof PROJECT_GITHUB_PR_STATES)[number];

export const PROJECT_GITHUB_CHECK_SUMMARIES = ["success", "failure", "pending", "none"] as const;
export type ProjectGithubCheckSummary = (typeof PROJECT_GITHUB_CHECK_SUMMARIES)[number];

export const GITHUB_FAILURE_CHECK_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
]);

export const ProjectGithubQuerySchema = z
  .object({
    state: z.enum(PROJECT_GITHUB_PR_STATES).default("open"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export type ProjectGithubQuery = z.infer<typeof ProjectGithubQuerySchema>;

export const ProjectGithubRepoSchema = z
  .object({
    id: z.number().int().positive(),
    fullName: z.string(),
    private: z.boolean(),
    archived: z.boolean(),
    removed: z.boolean(),
  })
  .strict();

export type ProjectGithubRepo = z.infer<typeof ProjectGithubRepoSchema>;

export const ProjectGithubCheckSchema = z
  .object({
    id: z.number().int().positive(),
    name: z.string(),
    status: z.enum(GITHUB_CHECK_RUN_STATUSES),
    conclusion: z.string().nullable(),
    appSlug: z.string().nullable(),
    appId: z.number().int().positive().nullable(),
    completedAt: z.string().nullable(),
    trusted: z.boolean().optional(),
  })
  .strict();

export type ProjectGithubCheck = z.infer<typeof ProjectGithubCheckSchema>;

export const ProjectGithubStatusSchema = z
  .object({
    context: z.string(),
    state: z.enum(GITHUB_COMMIT_STATUS_STATES),
    ghUpdatedAt: z.string(),
  })
  .strict();

export type ProjectGithubStatus = z.infer<typeof ProjectGithubStatusSchema>;

export const ProjectGithubPullRequestSchema = z
  .object({
    repoId: z.number().int().positive(),
    repoFullName: z.string(),
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(GITHUB_ISSUE_PR_STATES),
    draft: z.boolean(),
    merged: z.boolean(),
    headRef: z.string(),
    headSha: GithubSha40Schema,
    baseRef: z.string(),
    baseSha: GithubSha40Schema,
    authorLogin: z.string().nullable(),
    htmlUrl: z.string().nullable(),
    ghUpdatedAt: z.string(),
    checks: z.array(ProjectGithubCheckSchema),
    statuses: z.array(ProjectGithubStatusSchema),
    summary: z.enum(PROJECT_GITHUB_CHECK_SUMMARIES),
  })
  .strict();

export type ProjectGithubPullRequest = z.infer<typeof ProjectGithubPullRequestSchema>;

export const ProjectGithubResponseSchema = z
  .object({
    repos: z.array(ProjectGithubRepoSchema),
    pulls: z.array(ProjectGithubPullRequestSchema),
  })
  .strict();

export type ProjectGithubResponse = z.infer<typeof ProjectGithubResponseSchema>;

export const ValidGithubRepoFullNameSchema = GithubRepoFullNameSchema.max(200).refine(
  (v) => {
    const [owner, name] = v.split("/");
    return owner !== "." && owner !== ".." && name !== "." && name !== "..";
  },
  "invalid repository owner/name",
);

export const LinkableGithubRepoSchema = z
  .object({
    fullName: z.string(),
    private: z.boolean(),
    linkedProjectSlug: z.string().nullable(),
  })
  .strict();

export type LinkableGithubRepo = z.infer<typeof LinkableGithubRepoSchema>;

export const LinkableGithubReposResponseSchema = z
  .object({
    repos: z.array(LinkableGithubRepoSchema),
  })
  .strict();

export type LinkableGithubReposResponse = z.infer<typeof LinkableGithubReposResponseSchema>;

export const ProjectGithubRepoLinkBodySchema = z
  .object({
    fullName: ValidGithubRepoFullNameSchema,
  })
  .strict();

export type ProjectGithubRepoLinkBody = z.infer<typeof ProjectGithubRepoLinkBodySchema>;

export const ProjectGithubRepoLinkResultSchema = z
  .object({
    changed: z.boolean(),
  })
  .strict();

export type ProjectGithubRepoLinkResult = z.infer<typeof ProjectGithubRepoLinkResultSchema>;

export const LinkableGithubReposSyncBodySchema = z.object({}).strict();

export type LinkableGithubReposSyncBody = z.infer<typeof LinkableGithubReposSyncBodySchema>;

export const LinkableGithubReposSyncResultSchema = z
  .object({
    seen: z.number().int().nonnegative(),
    upserted: z.number().int().nonnegative(),
  })
  .strict();

export type LinkableGithubReposSyncResult = z.infer<typeof LinkableGithubReposSyncResultSchema>;

export const ProjectGithubConnectionStatusSchema = z
  .object({
    appConfigured: z.boolean(),
    webhookEnabled: z.boolean(),
    syncEnabled: z.boolean(),
    lastWebhookAt: z.string().datetime().nullable(),
    lastRepoSyncAt: z.string().datetime().nullable(),
    linkableRepoCount: z.number().int().nonnegative(),
    linkedRepoCount: z.number().int().nonnegative(),
  })
  .strict();

export type ProjectGithubConnectionStatus = z.infer<typeof ProjectGithubConnectionStatusSchema>;

interface UrlParts {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
  port: string;
}

const UrlParser = (globalThis as unknown as { URL: new (url: string) => UrlParts }).URL;

/**
 * Only allows GitHub web URLs starting with `https://github.com/`; everything else returns null
 * because `html_url` originates from untrusted webhook payloads.
 */
export function safeGithubHtmlUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string" || !url.startsWith("https://github.com/")) return null;
  let parsed: UrlParts;
  try {
    parsed = new UrlParser(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.hostname !== "github.com") return null;
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return null;
  return url;
}

/**
 * Compute aggregate check/status summary for a PR head commit (P5-11, P5-07).
 * Untrusted claude-review checks must never contribute to a passing ("success") summary.
 */
export function computePullRequestCheckSummary(
  checks: ReadonlyArray<{ name?: string; status: string; conclusion: string | null; trusted?: boolean }>,
  statuses: ReadonlyArray<{ state: string }>,
): ProjectGithubCheckSummary {
  const effectiveChecks = checks.filter((c) => {
    const isUntrustedClaudeReview = c.name === CLAUDE_REVIEW_CHECK_NAME && c.trusted !== true;
    const isUntrusted = isUntrustedClaudeReview || c.trusted === false;
    if (!isUntrusted) return true;
    return c.status === "completed" && c.conclusion !== null && GITHUB_FAILURE_CHECK_CONCLUSIONS.has(c.conclusion);
  });

  if (effectiveChecks.length === 0 && statuses.length === 0) return "none";

  const hasFailedCheck = effectiveChecks.some(
    (c) => c.status === "completed" && c.conclusion !== null && GITHUB_FAILURE_CHECK_CONCLUSIONS.has(c.conclusion),
  );
  const hasFailedStatus = statuses.some((s) => s.state === "failure" || s.state === "error");
  if (hasFailedCheck || hasFailedStatus) return "failure";

  const hasPendingCheck = effectiveChecks.some((c) => c.status !== "completed");
  const hasPendingStatus = statuses.some((s) => s.state === "pending");
  if (hasPendingCheck || hasPendingStatus) return "pending";

  return "success";
}
