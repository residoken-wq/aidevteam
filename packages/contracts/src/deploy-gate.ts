import {
  evaluateApprovalEligibility,
  type ApprovalReceiptChecks,
  type ApprovalReceiptRow,
} from "./release-eligibility";
import {
  computeReleaseManifestDigest,
  manifestMatchesEffectivePolicy,
  type ReleaseManifestV1,
} from "./release-manifest";
import {
  validatePolicy104OverridesAtNow,
  type ReleasePolicy,
} from "./release-policy";
import { planReleaseTrain, planReleaseTrainWindows } from "./release-train";

export interface DeployGateImageRef {
  name: string;
  ref: string;
}

export interface DeployGateRequest {
  orgSlug?: string;
  projectId: string;
  projectSlug?: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
  images: readonly DeployGateImageRef[];
}

export interface DeployGateTrainState {
  trainDate: string;
  trainWindow?: string;
  state: string;
  manifestId: string | null;
}

export interface DeployGateHotfixState {
  state: string;
  manifestId: string | null;
}

export interface EvaluateDeployGateInput {
  policy: ReleasePolicy;
  manifest: ReleaseManifestV1;
  storedDigest: string;
  request: DeployGateRequest;
  receipts: readonly ApprovalReceiptRow[];
  receiptChecks: ApprovalReceiptChecks;
  train: DeployGateTrainState | null;
  hotfix: DeployGateHotfixState | null;
  manifestId: string;
  now: Date;
}

export type EvaluateDeployGateResult =
  | {
      readonly ok: true;
      readonly receiptId: string;
      readonly expiresAt: Date;
    }
  | {
      readonly ok: false;
      readonly reasons: string[];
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

function sortUniqueReasons(reasons: readonly string[]): string[] {
  return [...new Set(reasons)].sort(compareCodePoints);
}

function imagesMatchExact(
  manifestImages: readonly DeployGateImageRef[],
  requestImages: readonly DeployGateImageRef[],
): boolean {
  const manifestMap = new Map<string, string>();
  for (const img of manifestImages) {
    if (!img.name || !img.ref || manifestMap.has(img.name)) {
      return false;
    }
    manifestMap.set(img.name, img.ref);
  }

  const requestMap = new Map<string, string>();
  for (const img of requestImages) {
    if (!img.name || !img.ref || requestMap.has(img.name)) {
      return false;
    }
    requestMap.set(img.name, img.ref);
  }

  if (requestMap.size !== manifestMap.size) {
    return false;
  }

  for (const [name, expectedRef] of manifestMap) {
    if (requestMap.get(name) !== expectedRef) {
      return false;
    }
  }
  return true;
}

/**
 * Pure fail-closed deploy gate evaluator (P6-08).
 * Binds deployment request (SHA, digest, pipeline run, images) to stored manifest,
 * active train/hotfix state, policy, and P6-09 production approval eligibility.
 */
export function evaluateDeployGate(
  input: EvaluateDeployGateInput,
): EvaluateDeployGateResult {
  const {
    policy,
    manifest,
    storedDigest,
    request,
    receipts,
    receiptChecks,
    train,
    hotfix,
    manifestId,
    now,
  } = input;
  const reasons: string[] = [];

  // 1. Canonical digest consistency across manifest, stored DB digest, and deploy request.
  const computedDigest = computeReleaseManifestDigest(manifest);
  if (computedDigest !== storedDigest || computedDigest !== request.manifestDigest) {
    reasons.push("digest_mismatch");
  }

  // 2. Target SHA exact match.
  if (manifest.target_sha !== request.targetSha) {
    reasons.push("target_sha_mismatch");
  }

  // 3. Exact image set {name -> ref} match (no missing, no extra, exact character-for-character ref).
  if (!imagesMatchExact(manifest.images, request.images)) {
    reasons.push("image_mismatch");
  }

  // 4. Pipeline run belongs to manifest.pipeline_runs.
  if (!manifest.pipeline_runs.some((run) => run.run_id === request.pipelineRunId)) {
    reasons.push("pipeline_run_not_in_manifest");
  }

  // 5. Effective policy version match & v1.0.4 policy horizon validation.
  if (!manifestMatchesEffectivePolicy(manifest, policy)) {
    reasons.push("policy_version_mismatch");
  }
  if (policy.policy_version === "1.0.4") {
    const horizon = validatePolicy104OverridesAtNow(policy, now);
    if (!horizon.ok) {
      reasons.push("policy_invalid");
    }
  }
  if (request.projectSlug !== undefined && request.projectSlug !== manifest.project_slug) {
    reasons.push("project_mismatch");
  }

  // 6 & 7. Release vehicle state check (release_train vs emergency_hotfix).
  if (manifest.kind === "release_train") {
    if (policy.policy_version === "1.0.2") {
      const trainPlan = planReleaseTrain({ policy, now });
      if (!trainPlan.ok) {
        reasons.push(trainPlan.reason);
      } else if (train === null || train.trainDate !== trainPlan.trainDate) {
        reasons.push("train_missing");
      } else if (train.state !== "manifest_attached" || train.manifestId !== manifestId) {
        reasons.push("train_manifest_mismatch");
      }
    } else {
      const resolvedProjectSlug = request.projectSlug ?? manifest.project_slug;
      const trainPlan = planReleaseTrainWindows({
        policy,
        now,
        ...(policy.policy_version === "1.0.4" || request.orgSlug !== undefined
          ? { orgSlug: request.orgSlug ?? "", projectSlug: resolvedProjectSlug }
          : {}),
      });
      if (!trainPlan.ok) {
        reasons.push(trainPlan.reason);
      } else if (train === null || train.trainDate !== trainPlan.trainDate) {
        reasons.push("train_missing");
      } else if (train.state !== "manifest_attached" || train.manifestId !== manifestId) {
        reasons.push("train_manifest_mismatch");
      } else {
        const matchedWindow = train.trainWindow
          ? trainPlan.windows.find((w) => w.window === train.trainWindow)
          : undefined;
        if (!matchedWindow) {
          reasons.push("train_window_invalid");
        } else if (now.getTime() < matchedWindow.earlyDeployFrom.getTime()) {
          reasons.push("deploy_before_train_window");
        }
      }
    }
  } else if (manifest.kind === "emergency_hotfix") {
    if (
      hotfix === null ||
      hotfix.state !== "AWAITING_SEPARATE_OWNER_APPROVAL" ||
      hotfix.manifestId !== manifestId
    ) {
      reasons.push("hotfix_not_ready");
    }
  } else {
    reasons.push("manifest_kind_invalid");
  }

  // 8. Production approval eligibility (P6-09).
  const eligibility = evaluateApprovalEligibility({
    policy,
    manifest,
    environment: "production",
    deployRequest: {
      projectId: request.projectId,
      manifestDigest: request.manifestDigest,
      targetSha: request.targetSha,
      pipelineRunId: request.pipelineRunId,
    },
    receipts,
    receiptChecks,
    now,
  });

  if (!eligibility.eligible) {
    for (const reason of eligibility.reasons) {
      reasons.push(`approval:${reason}`);
    }
  }

  if (reasons.length > 0 || !eligibility.eligible) {
    return {
      ok: false,
      reasons: sortUniqueReasons(reasons),
    };
  }

  return {
    ok: true,
    receiptId: eligibility.receiptId,
    expiresAt: eligibility.expiresAt,
  };
}
