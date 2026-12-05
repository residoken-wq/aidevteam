import { z } from "zod";

export const APPROVAL_ENVIRONMENTS = ["uat", "production"] as const;
export type ApprovalEnvironment = (typeof APPROVAL_ENVIRONMENTS)[number];

export const APPROVAL_DECISIONS = ["approved", "rejected"] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/**
 * P6-06 — Release approval contract (read-only in Release 0.1, CLAUDE.md O-07).
 */
export const ApprovalSchema = z
  .object({
    id: z.string().uuid(),
    environment: z.enum(APPROVAL_ENVIRONMENTS),
    decision: z.enum(APPROVAL_DECISIONS),
    targetSha: z.string(),
    releaseManifestDigest: z.string(),
    pipelineRunId: z.string(),
    approverGithubUserId: z.number().int().positive(),
    decidedAt: z.string(),
    recordedAt: z.string(),
    sourceCommentUrl: z.string().nullable(),
  })
  .strict();

export type Approval = z.infer<typeof ApprovalSchema>;

export const ApprovalListQuerySchema = z
  .object({
    environment: z.enum(APPROVAL_ENVIRONMENTS).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export type ApprovalListQuery = z.infer<typeof ApprovalListQuerySchema>;

export const ApprovalListResponseSchema = z
  .object({
    items: z.array(ApprovalSchema),
    limit: z.number().int(),
    offset: z.number().int(),
  })
  .strict();

export type ApprovalListResponse = z.infer<typeof ApprovalListResponseSchema>;

interface UrlComponents {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
  port: string;
  search: string;
  hash: string;
}

const UrlParser = (globalThis as unknown as { URL: new (url: string) => UrlComponents }).URL;

function matchGithubRepoPullUrl(
  url: string | null | undefined,
  repo: string | null,
  suffixPattern: string,
  allowHash: boolean,
): string | null {
  if (!repo || typeof url !== "string") return null;
  let parsed: UrlComponents;
  try {
    parsed = new UrlParser(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.hostname !== "github.com") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.port !== "") return null;
  if (parsed.search !== "") return null;
  if (!allowHash && parsed.hash !== "") return null;

  const escapedRepo = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^https://github\\.com/${escapedRepo}/pull/[0-9]+${suffixPattern}$`);
  if (!pattern.test(url)) return null;

  return url;
}

/**
 * Pure function: only returns url when repo is non-null, url is valid https://github.com,
 * has no userinfo/port/query, and matches ^https://github\.com/<repo>/pull/[0-9]+#issuecomment-[0-9]+$.
 * Repo matching is strictly case-sensitive with regex chars escaped. Everything else -> null.
 */
export function safeCommentUrl(url: string, repo: string | null): string | null {
  return matchGithubRepoPullUrl(url, repo, "#issuecomment-[0-9]+", true);
}

/**
 * Pure function: only returns url when repo is non-null, url is valid https://github.com,
 * has no userinfo/port/query/fragment, and matches ^https://github\.com/<repo>/pull/[0-9]+$.
 */
export function safePullRequestUrl(url: string | null | undefined, repo: string | null): string | null {
  return matchGithubRepoPullUrl(url, repo, "", false);
}

/**
 * Pure function: builds GitHub Actions run URL when approvalRepo is configured and runId is numeric.
 */
export function safePipelineRunUrl(runId: string, repo: string | null): string | null {
  if (!repo || !/^\d{1,20}$/.test(runId)) return null;
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

export const PENDING_RELEASE_STATUSES = [
  "waiting_uat",
  "waiting_production",
  "approved",
  "rejected",
] as const;
export type PendingReleaseStatus = (typeof PENDING_RELEASE_STATUSES)[number];

export const PendingReleaseImageSchema = z
  .object({
    name: z.string(),
    ref: z.string(),
  })
  .strict();
export type PendingReleaseImage = z.infer<typeof PendingReleaseImageSchema>;

export const PendingReleasePipelineRunSchema = z
  .object({
    workflow: z.string(),
    runId: z.string(),
    url: z.string().nullable(),
  })
  .strict();
export type PendingReleasePipelineRun = z.infer<typeof PendingReleasePipelineRunSchema>;

export const PendingReleaseApprovalSchema = z
  .object({
    id: z.string().uuid(),
    environment: z.enum(APPROVAL_ENVIRONMENTS),
    decision: z.enum(APPROVAL_DECISIONS),
    approverGithubUserId: z.number().int().positive(),
    decidedAt: z.string(),
    sourceCommentUrl: z.string().nullable(),
  })
  .strict();
export type PendingReleaseApproval = z.infer<typeof PendingReleaseApprovalSchema>;

export const PendingReleaseApproveLinkSchema = z
  .object({
    url: z.string().nullable(),
    command: z.string(),
  })
  .strict();
export type PendingReleaseApproveLink = z.infer<typeof PendingReleaseApproveLinkSchema>;

export const PendingReleaseItemSchema = z
  .object({
    id: z.string().uuid(),
    digest: z.string(),
    releaseVersion: z.string(),
    kind: z.enum(["release_train", "emergency_hotfix"]),
    targetSha: z.string(),
    projectSlug: z.string(),
    createdAt: z.string(),
    invalid: z.boolean(),
    images: z.array(PendingReleaseImageSchema),
    pipelineRuns: z.array(PendingReleasePipelineRunSchema),
    migrations: z.array(z.string()),
    pullRequests: z.array(z.number().int().positive()),
    rollbackPlan: z.string().nullable(),
    approvals: z.array(PendingReleaseApprovalSchema),
    status: z.enum(PENDING_RELEASE_STATUSES),
    approveLink: PendingReleaseApproveLinkSchema.nullable(),
  })
  .strict();
export type PendingReleaseItem = z.infer<typeof PendingReleaseItemSchema>;

export const PendingReleasesResponseSchema = z
  .object({
    items: z.array(PendingReleaseItemSchema),
  })
  .strict();
export type PendingReleasesResponse = z.infer<typeof PendingReleasesResponseSchema>;

/**
 * Pure status derivation from manifest kind and verified approval receipts.
 * Order follows Release Policy 1.0.2 §4 (no staging): /approve-production BEFORE deploy,
 * then /approve-uat AFTER deploy once UAT on production passes (E-2).
 * Any rejected receipt -> rejected.
 * emergency_hotfix requires production approval only.
 * release_train: no production approval -> waiting_production; production approved but no UAT -> waiting_uat;
 * both -> approved. A UAT receipt without a production receipt does not count (UAT happens after deploy).
 */
export function derivePendingReleaseStatus(
  kind: "release_train" | "emergency_hotfix",
  approvals: ReadonlyArray<{ environment: ApprovalEnvironment; decision: ApprovalDecision }>,
): PendingReleaseStatus {
  if (approvals.some((a) => a.decision === "rejected")) {
    return "rejected";
  }
  const hasProdApproved = approvals.some(
    (a) => a.environment === "production" && a.decision === "approved",
  );
  if (kind === "emergency_hotfix") {
    return hasProdApproved ? "approved" : "waiting_production";
  }
  if (!hasProdApproved) {
    return "waiting_production";
  }
  const hasUatApproved = approvals.some(
    (a) => a.environment === "uat" && a.decision === "approved",
  );
  return hasUatApproved ? "approved" : "waiting_uat";
}

/**
 * Pure helper for building the GitHub deep-link and slash command for awaiting releases.
 * Since release_manifests has no dedicated PR column in schema, url points to the repo PR search page
 * when APPROVAL_REPO is configured, or null otherwise.
 */
export function buildApproveLink(params: {
  status: PendingReleaseStatus;
  digest: string;
  approvalRepo: string | null;
  invalid?: boolean;
}): PendingReleaseApproveLink | null {
  if (params.invalid) return null;
  if (params.status !== "waiting_uat" && params.status !== "waiting_production") {
    return null;
  }
  const command =
    params.status === "waiting_uat"
      ? `/approve-uat ${params.digest}`
      : `/approve-production ${params.digest}`;
  const url = params.approvalRepo
    ? `https://github.com/${params.approvalRepo}/pulls?q=${encodeURIComponent(params.digest)}`
    : null;
  return { url, command };
}
