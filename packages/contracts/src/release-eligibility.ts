import type { ApprovalCommandEnvironment } from "./release-approval";
import { manifestMatchesEffectivePolicy, type ReleaseManifestV1 } from "./release-manifest";
import type { ReleasePolicy } from "./release-policy";

export const ELIGIBILITY_FAILURE_REASONS = [
  "approval_expired",
  "approver_not_in_allowlist",
  "approver_not_in_policy",
  "manifest_changed",
  "no_approval",
  "pipeline_run_changed",
  "policy_invalid",
  "policy_version_mismatch",
  "receipt_already_deployed",
  "rejected_after_approval",
  "target_sha_changed",
  "ttl_not_configured",
] as const;

export type EligibilityFailureReason = (typeof ELIGIBILITY_FAILURE_REASONS)[number];

export interface ApprovalReceiptRow {
  id: string;
  project_id: string;
  manifest_id: string;
  environment: ApprovalCommandEnvironment | string;
  decision: "approved" | "rejected" | string;
  target_sha: string;
  release_manifest_digest: string;
  pipeline_run_id: string;
  approver_github_user_id: number;
  decided_at: Date | string;
}

export interface DeployEligibilityRequest {
  targetSha: string;
  manifestDigest: string;
  pipelineRunId: string;
  projectId: string;
}

/** Facts about the receipts that only the database knows (GATE-FIX-1). */
export interface ApprovalReceiptChecks {
  /** Receipts behind a recorded, completed deployment; a later withdrawal does not give them back. */
  deployedReceiptIds: readonly string[];
  /** Approvers of these receipts who are on the sign-in allowlist now. */
  allowlistedApproverIds: readonly number[];
}

export interface EvaluateApprovalEligibilityInput {
  policy: ReleasePolicy;
  manifest: ReleaseManifestV1;
  environment: ApprovalCommandEnvironment;
  deployRequest: DeployEligibilityRequest;
  receipts: readonly ApprovalReceiptRow[];
  /**
   * Required for a decision about a future deployment (`release gate`, `release eligibility`). Omitted by the
   * display-only queue and by the hotfix transition, which happens after the gate and may follow the record.
   */
  receiptChecks?: ApprovalReceiptChecks;
  now: Date;
}

export type EvaluateApprovalEligibilityResult =
  | {
      readonly eligible: true;
      readonly receiptId: string;
      readonly approverGithubUserId: number;
      readonly decidedAt: Date;
      readonly expiresAt: Date;
    }
  | {
      readonly eligible: false;
      readonly reasons: EligibilityFailureReason[];
    };

function compareCodePoints(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(i)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

function sortUniqueReasons(reasons: readonly EligibilityFailureReason[]): EligibilityFailureReason[] {
  return [...new Set(reasons)].sort(compareCodePoints);
}

function parseTimestampMs(value: Date | string): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

function compareReceiptsNewestFirst(a: ApprovalReceiptRow, b: ApprovalReceiptRow): number {
  const aMs = parseTimestampMs(a.decided_at);
  const bMs = parseTimestampMs(b.decided_at);
  const aValid = Number.isFinite(aMs);
  const bValid = Number.isFinite(bMs);
  if (aValid && bValid && aMs !== bMs) {
    return bMs - aMs;
  }
  if (aValid !== bValid) {
    return bValid ? 1 : -1;
  }
  return compareCodePoints(b.id, a.id);
}

/**
 * Pure fail-closed approval eligibility evaluator (P6-09).
 * Re-evaluates immutable receipts against policy, manifest, deploy request, and current time.
 */
export function evaluateApprovalEligibility(
  input: EvaluateApprovalEligibilityInput,
): EvaluateApprovalEligibilityResult {
  const { policy, manifest, environment, deployRequest, receipts, receiptChecks, now } = input;
  const globalReasons: EligibilityFailureReason[] = [];

  const ttlMinutes = policy.approval_record.ttl_minutes;
  if (
    ttlMinutes === null ||
    typeof ttlMinutes !== "number" ||
    !Number.isFinite(ttlMinutes) ||
    ttlMinutes <= 0
  ) {
    globalReasons.push("ttl_not_configured");
  }

  if (
    (environment !== "uat" && environment !== "production") ||
    (environment === "production" &&
      policy.release_train.require_owner_approval_before_production !== true)
  ) {
    globalReasons.push("policy_invalid");
  }

  if (!manifestMatchesEffectivePolicy(manifest, policy)) {
    globalReasons.push("policy_version_mismatch");
  }

  if (globalReasons.length > 0) {
    return { eligible: false, reasons: sortUniqueReasons(globalReasons) };
  }

  const approvedReceipts = receipts
    .filter(
      (r) =>
        r.project_id === deployRequest.projectId &&
        r.environment === environment &&
        r.decision === "approved",
    )
    .sort(compareReceiptsNewestFirst);

  if (approvedReceipts.length === 0) {
    return { eligible: false, reasons: ["no_approval"] };
  }

  const approvedForDigest = approvedReceipts.find(
    (r) => r.release_manifest_digest === deployRequest.manifestDigest,
  );
  if (approvedForDigest) {
    const approvedMs = parseTimestampMs(approvedForDigest.decided_at);
    const hasNewerRejection = receipts.some((r) => {
      if (
        r.project_id !== deployRequest.projectId ||
        r.environment !== environment ||
        r.decision !== "rejected" ||
        r.release_manifest_digest !== deployRequest.manifestDigest
      ) {
        return false;
      }
      const rejMs = parseTimestampMs(r.decided_at);
      if (!Number.isFinite(rejMs) || !Number.isFinite(approvedMs)) {
        return true;
      }
      return rejMs >= approvedMs;
    });
    if (hasNewerRejection) {
      return { eligible: false, reasons: ["rejected_after_approval"] };
    }
  }

  const ttlMs = (ttlMinutes as number) * 60_000;
  const nowMs = now instanceof Date ? now.getTime() : Number.NaN;
  const allowedApprovers = policy.approval_channel.allowed_approver_user_ids;
  // A used receipt also spends every approval of the same manifest given no later than it. Otherwise a
  // duplicate comment would let the same release be deployed twice.
  const usedAtMs = approvedReceipts
    .filter(
      (r) =>
        r.release_manifest_digest === deployRequest.manifestDigest &&
        receiptChecks?.deployedReceiptIds.includes(r.id),
    )
    .map((r) => parseTimestampMs(r.decided_at));
  let newestReasons: EligibilityFailureReason[] | null = null;

  for (const receipt of approvedReceipts) {
    const reasons: EligibilityFailureReason[] = [];

    if (
      policy.approval_record.reject_on_target_sha_change &&
      receipt.target_sha !== deployRequest.targetSha
    ) {
      reasons.push("target_sha_changed");
    }

    if (
      policy.approval_record.reject_on_manifest_change &&
      receipt.release_manifest_digest !== deployRequest.manifestDigest
    ) {
      reasons.push("manifest_changed");
    }

    // Always verify pipeline_run_id per CLAUDE.md §9 even if policy flags change.
    if (receipt.pipeline_run_id !== deployRequest.pipelineRunId) {
      reasons.push("pipeline_run_changed");
    }

    const decidedAtMs = parseTimestampMs(receipt.decided_at);
    const expiresAtMs = decidedAtMs + ttlMs;
    if (!Number.isFinite(decidedAtMs) || !Number.isFinite(nowMs) || !(nowMs < expiresAtMs)) {
      reasons.push("approval_expired");
    }

    if (
      !Number.isSafeInteger(receipt.approver_github_user_id) ||
      receipt.approver_github_user_id <= 0 ||
      !allowedApprovers.includes(receipt.approver_github_user_id)
    ) {
      reasons.push("approver_not_in_policy");
    }

    if (receiptChecks) {
      if (!receiptChecks.allowlistedApproverIds.includes(receipt.approver_github_user_id)) {
        reasons.push("approver_not_in_allowlist");
      }
      if (
        receiptChecks.deployedReceiptIds.includes(receipt.id) ||
        (receipt.release_manifest_digest === deployRequest.manifestDigest &&
          usedAtMs.some((usedMs) => !(decidedAtMs > usedMs)))
      ) {
        reasons.push("receipt_already_deployed");
      }
    }

    if (reasons.length === 0) {
      return {
        eligible: true,
        receiptId: receipt.id,
        approverGithubUserId: receipt.approver_github_user_id,
        decidedAt: new Date(decidedAtMs),
        expiresAt: new Date(expiresAtMs),
      };
    }

    if (newestReasons === null) {
      newestReasons = reasons;
    }
  }

  return {
    eligible: false,
    reasons: sortUniqueReasons(newestReasons ?? ["no_approval"]),
  };
}
