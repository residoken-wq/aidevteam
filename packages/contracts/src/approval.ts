import { z } from "zod";
import { HOTFIX_STATES } from "./hotfix";
import {
  ELIGIBILITY_FAILURE_REASONS,
  evaluateApprovalEligibility,
  type ApprovalReceiptRow,
} from "./release-eligibility";
import { parseReleaseManifest } from "./release-manifest";
import {
  validatePolicy104OverridesAtNow,
  type ParseReleasePolicyAnyResult,
  type ParseReleasePolicyResult,
} from "./release-policy";
import {
  planGlobalReleaseTrainWindows,
  planReleaseTrain,
  RELEASE_TRAIN_STATES,
} from "./release-train";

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

export const APPROVAL_QUEUES_MAX_ITEMS = 50;
export const APPROVAL_QUEUES_MAX_RECEIPTS = 500;
export const APPROVAL_QUEUES_TRAIN_DAYS = 14;
export const APPROVAL_QUEUES_DISPLAY_ONLY_NOTE =
  "Chỉ để xem. Deploy vẫn phải qua gate lúc deploy (admin release gate)." as const;

export const APPROVAL_WINDOW_REASONS = [
  ...ELIGIBILITY_FAILURE_REASONS,
  "manifest_invalid",
] as const;
export type ApprovalWindowReason = (typeof APPROVAL_WINDOW_REASONS)[number];

const APPROVAL_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/**
 * Pure helper: returns the GitHub PR search link for a manifest digest when both
 * digest and APPROVAL_REPO are valid, or null otherwise.
 */
export function safeManifestPrUrl(
  digest: string | null | undefined,
  repo: string | null,
): string | null {
  if (!repo || !APPROVAL_REPO_RE.test(repo)) return null;
  if (typeof digest !== "string" || !DIGEST_RE.test(digest)) return null;
  return `https://github.com/${repo}/pulls?q=${encodeURIComponent(digest)}`;
}

export const ApprovalQueueTrainSchema = z
  .object({
    project_slug: z.string(),
    train_date: z.string(),
    train_window: z.string(),
    state: z.enum(RELEASE_TRAIN_STATES),
    manifest_digest: z.string().nullable(),
    manifest_pr_url: z.string().nullable(),
  })
  .strict();
export type ApprovalQueueTrain = z.infer<typeof ApprovalQueueTrainSchema>;

export const ApprovalQueueTrainWindowSlotSchema = z
  .object({
    execution_time_local: z.string(),
    cutoff_at: z.string(),
    is_before_cutoff: z.boolean(),
  })
  .strict();
export type ApprovalQueueTrainWindowSlot = z.infer<typeof ApprovalQueueTrainWindowSlotSchema>;

export const ApprovalQueueTrainWindowSchema = z
  .object({
    available: z.boolean(),
    train_date: z.string().nullable(),
    timezone: z.string().nullable(),
    execution_time_local: z.string().nullable(),
    cutoff_at: z.string().nullable(),
    is_before_cutoff: z.boolean().nullable(),
    reason: z.string().nullable(),
    windows: z.array(ApprovalQueueTrainWindowSlotSchema).optional(),
  })
  .strict();
export type ApprovalQueueTrainWindow = z.infer<typeof ApprovalQueueTrainWindowSchema>;

export const ApprovalQueueHotfixLatestEventSchema = z
  .object({
    to_state: z.enum(HOTFIX_STATES),
    recorded_at: z.string(),
  })
  .strict();
export type ApprovalQueueHotfixLatestEvent = z.infer<typeof ApprovalQueueHotfixLatestEventSchema>;

export const ApprovalQueueHotfixSchema = z
  .object({
    project_slug: z.string(),
    incident_id: z.string(),
    severity: z.enum(["SEV1", "SEV2"]),
    state: z.enum(HOTFIX_STATES),
    manifest_digest: z.string().nullable(),
    manifest_pr_url: z.string().nullable(),
    opened_at: z.string(),
    latest_event: ApprovalQueueHotfixLatestEventSchema.nullable(),
    has_justification: z.boolean(),
    has_evidence: z.boolean(),
  })
  .strict();
export type ApprovalQueueHotfix = z.infer<typeof ApprovalQueueHotfixSchema>;

export const ApprovalQueueWindowSchema = z
  .object({
    manifest_id: z.string().uuid(),
    project_slug: z.string(),
    release_version: z.string(),
    kind: z.enum(["release_train", "emergency_hotfix"]),
    digest: z.string(),
    target_sha: z.string(),
    environment: z.enum(APPROVAL_ENVIRONMENTS),
    eligible: z.boolean(),
    expires_at: z.string().nullable(),
    reasons: z.array(z.enum(APPROVAL_WINDOW_REASONS)),
  })
  .strict();
export type ApprovalQueueWindow = z.infer<typeof ApprovalQueueWindowSchema>;

export const PROJECT_TRAIN_OVERRIDE_STATES = ["active", "expired", "frozen"] as const;
export type ProjectTrainOverrideState = (typeof PROJECT_TRAIN_OVERRIDE_STATES)[number];

export const ApprovalQueueProjectTrainOverrideSchema = z
  .object({
    project_slug: z.string(),
    max_batches_per_project_per_day: z.number().int().min(0).max(2),
    windows: z.array(z.string()),
    expires_on: z.string(),
    state: z.enum(PROJECT_TRAIN_OVERRIDE_STATES),
  })
  .strict();
export type ApprovalQueueProjectTrainOverride = z.infer<
  typeof ApprovalQueueProjectTrainOverrideSchema
>;

export const ApprovalQueuesResponseSchema = z
  .object({
    display_only: z.literal(true),
    note: z.string(),
    train_window: ApprovalQueueTrainWindowSchema,
    project_train_overrides: z.array(ApprovalQueueProjectTrainOverrideSchema),
    trains: z.array(ApprovalQueueTrainSchema),
    hotfixes: z.array(ApprovalQueueHotfixSchema),
    approval_windows: z.array(ApprovalQueueWindowSchema),
  })
  .strict();
export type ApprovalQueuesResponse = z.infer<typeof ApprovalQueuesResponseSchema>;

export interface EvaluateApprovalWindowInput {
  policyResult: ParseReleasePolicyResult | ParseReleasePolicyAnyResult;
  manifestId: string;
  projectId: string;
  projectSlug: string;
  releaseVersion: string;
  kind: "release_train" | "emergency_hotfix";
  digest: string;
  targetSha: string;
  canonicalJson: string;
  environment: ApprovalEnvironment;
  receipts: readonly ApprovalReceiptRow[];
  now: Date;
}

/**
 * Pure display-only evaluator for an approval window against a stored manifest and active policy (P6-06b).
 * Fails closed when policy is unavailable, manifest JSON is invalid, or TTL is null.
 * Never acts as a deploy gate (real gate is `admin release gate`).
 */
export function evaluateApprovalWindow(
  input: EvaluateApprovalWindowInput,
): ApprovalQueueWindow {
  const base = {
    manifest_id: input.manifestId,
    project_slug: input.projectSlug,
    release_version: input.releaseVersion,
    kind: input.kind,
    digest: input.digest,
    target_sha: input.targetSha,
    environment: input.environment,
  };

  if (!input.policyResult.ok) {
    return {
      ...base,
      eligible: false,
      expires_at: null,
      reasons: ["policy_invalid"],
    };
  }

  let parsedManifest: ReturnType<typeof parseReleaseManifest>;
  try {
    parsedManifest = parseReleaseManifest(JSON.parse(input.canonicalJson));
  } catch {
    return {
      ...base,
      eligible: false,
      expires_at: null,
      reasons: ["manifest_invalid"],
    };
  }

  if (!parsedManifest.ok) {
    return {
      ...base,
      eligible: false,
      expires_at: null,
      reasons: ["manifest_invalid"],
    };
  }

  const firstRunId = parsedManifest.manifest.pipeline_runs[0]?.run_id ?? "";
  const eligibility = evaluateApprovalEligibility({
    policy: input.policyResult.policy,
    manifest: parsedManifest.manifest,
    environment: input.environment,
    deployRequest: {
      projectId: input.projectId,
      targetSha: parsedManifest.manifest.target_sha,
      manifestDigest: input.digest,
      pipelineRunId: firstRunId,
    },
    receipts: input.receipts,
    now: input.now,
  });

  if (!eligibility.eligible) {
    return {
      ...base,
      eligible: false,
      expires_at: null,
      reasons: [...eligibility.reasons],
    };
  }

  return {
    ...base,
    eligible: true,
    expires_at: eligibility.expiresAt.toISOString(),
    reasons: [],
  };
}

/**
 * Pure display-only helper summarizing today's daily release train window from the active policy (P6-06b).
 * Fails closed when policy is unavailable or train schedule is disabled/unset.
 */
export function buildApprovalQueueTrainWindow(
  policyResult: ParseReleasePolicyResult | ParseReleasePolicyAnyResult,
  now: Date,
): ApprovalQueueTrainWindow {
  if (!policyResult.ok) {
    return {
      available: false,
      train_date: null,
      timezone: null,
      execution_time_local: null,
      cutoff_at: null,
      is_before_cutoff: null,
      reason: policyResult.reason,
    };
  }

  if (policyResult.policy.policy_version === "1.0.2") {
    const plan = planReleaseTrain({ policy: policyResult.policy, now });
    if (!plan.ok) {
      return {
        available: false,
        train_date: null,
        timezone: null,
        execution_time_local: null,
        cutoff_at: null,
        is_before_cutoff: null,
        reason: plan.reason,
      };
    }

    return {
      available: true,
      train_date: plan.trainDate,
      timezone: plan.timezone,
      execution_time_local: plan.executionTimeLocal,
      cutoff_at: plan.cutoffAt.toISOString(),
      is_before_cutoff: plan.isBeforeCutoff,
      reason: null,
    };
  }

  const planned = planGlobalReleaseTrainWindows({ policy: policyResult.policy, now });
  if (!planned.ok) {
    return {
      available: false,
      train_date: null,
      timezone: null,
      execution_time_local: null,
      cutoff_at: null,
      is_before_cutoff: null,
      reason: planned.reason,
    };
  }

  const active = planned.nextWindow ?? planned.windows[planned.windows.length - 1]!;
  return {
    available: true,
    train_date: planned.trainDate,
    timezone: planned.timezone,
    execution_time_local: active.window,
    cutoff_at: active.cutoffAt.toISOString(),
    is_before_cutoff: planned.nextWindow !== null,
    reason: null,
    windows: planned.windows.map((w) => ({
      execution_time_local: w.window,
      cutoff_at: w.cutoffAt.toISOString(),
      is_before_cutoff: w.isBeforeCutoff,
    })),
  };
}

/**
 * Pure read-only mapper for per-project release train overrides scoped to a single org (MO-14C).
 * Returns [] under v1.0.3/v1.0.2, when policy is unavailable/invalid, or when orgSlug is missing.
 * Never exposes other orgs' overrides or free-text `reason` / `approved_by` fields.
 */
export function buildApprovalQueueProjectTrainOverrides(params: {
  policyResult: ParseReleasePolicyResult | ParseReleasePolicyAnyResult;
  orgSlug: string | null | undefined;
  now: Date;
}): ApprovalQueueProjectTrainOverride[] {
  if (!params.policyResult.ok) {
    return [];
  }
  const { policy } = params.policyResult;
  if (policy.policy_version !== "1.0.4") {
    return [];
  }
  if (typeof params.orgSlug !== "string" || params.orgSlug.length === 0) {
    return [];
  }

  const validated = validatePolicy104OverridesAtNow(policy, params.now);
  if (!validated.ok) {
    return [];
  }

  const result: ApprovalQueueProjectTrainOverride[] = [];
  for (const entry of validated.policy.release_train.project_overrides) {
    if (entry.org_slug !== params.orgSlug) {
      continue;
    }
    let state: ProjectTrainOverrideState;
    if (validated.todayLocal > entry.expires_on) {
      state = "expired";
    } else if (entry.max_batches_per_project_per_day === 0) {
      state = "frozen";
    } else {
      state = "active";
    }
    result.push({
      project_slug: entry.project_slug,
      max_batches_per_project_per_day: entry.max_batches_per_project_per_day,
      windows: [...entry.windows],
      expires_on: entry.expires_on,
      state,
    });
  }
  return result;
}
