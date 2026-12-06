import { redact } from "./redact";
import { selectApprovalPipelineRunId } from "./release-approval";
import {
  evaluateApprovalEligibility,
  type ApprovalReceiptRow,
} from "./release-eligibility";
import {
  computeReleaseManifestDigest,
  manifestMatchesEffectivePolicy,
  type ReleaseManifestV1,
} from "./release-manifest";
import {
  evaluateReleaseGates,
  type ReleaseEvidence,
  type ReleasePolicyV1_0_2,
} from "./release-policy";

/**
 * Official emergency hotfix states per `docs/operations/RELEASE_POLICY.md` §7
 * plus terminal `CANCELLED` (allowed only before `PRODUCTION_DEPLOY`).
 */
export const HOTFIX_WORKFLOW_STATES = [
  "INCIDENT_CONFIRMED",
  "HOTFIX_BRANCH",
  "TARGETED_TESTS",
  "SECURITY_QA_REVIEW",
  "AWAITING_SEPARATE_OWNER_APPROVAL",
  "PRODUCTION_DEPLOY",
  "HEALTHCHECK",
  "INCIDENT_POSTMORTEM",
] as const;

export const HOTFIX_STATES = [...HOTFIX_WORKFLOW_STATES, "CANCELLED"] as const;
export type HotfixState = (typeof HOTFIX_STATES)[number];

export const HOTFIX_TRANSITIONS: Readonly<Record<HotfixState, readonly HotfixState[]>> = {
  INCIDENT_CONFIRMED: ["HOTFIX_BRANCH", "CANCELLED"],
  HOTFIX_BRANCH: ["TARGETED_TESTS", "CANCELLED"],
  TARGETED_TESTS: ["SECURITY_QA_REVIEW", "CANCELLED"],
  SECURITY_QA_REVIEW: ["AWAITING_SEPARATE_OWNER_APPROVAL", "CANCELLED"],
  AWAITING_SEPARATE_OWNER_APPROVAL: ["PRODUCTION_DEPLOY", "CANCELLED"],
  PRODUCTION_DEPLOY: ["HEALTHCHECK"],
  HEALTHCHECK: ["INCIDENT_POSTMORTEM"],
  INCIDENT_POSTMORTEM: [],
  CANCELLED: [],
};

export const HOTFIX_EVIDENCE_MAX_BYTES = 16 * 1024;
export const HOTFIX_JUSTIFICATION_MIN_LEN = 20;
export const HOTFIX_JUSTIFICATION_MAX_LEN = 2000;

export const HOTFIX_EVIDENCE_ALLOWED_KEYS: Readonly<Record<HotfixState, readonly string[]>> = {
  INCIDENT_CONFIRMED: ["incident_id", "severity", "severity_justification"],
  HOTFIX_BRANCH: ["branch_name"],
  TARGETED_TESTS: ["ci_run_id", "ci_conclusion", "test_summary"],
  SECURITY_QA_REVIEW: ["reviewer_github_user_id", "review_note"],
  AWAITING_SEPARATE_OWNER_APPROVAL: ["manifest_digest", "rollback_plan_confirmed"],
  PRODUCTION_DEPLOY: ["backup_file", "backup_sha256", "pipeline_run_id", "target_sha"],
  HEALTHCHECK: ["healthcheck_note", "healthcheck_passed"],
  INCIDENT_POSTMORTEM: ["postmortem_note", "incident_report_ref"],
  CANCELLED: ["cancel_reason"],
};

const INCIDENT_ID_RE = /^INC-(\d{8})-(\d{3})$/;
const HOTFIX_BRANCH_RE = /^hotfix\/(INC-\d{8}-\d{3})-([a-z0-9][a-z0-9-]{0,40})$/;
const CI_RUN_ID_RE = /^[1-9]\d{0,19}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DOCS_REF_RE = /^docs\/[A-Za-z0-9._/-]{1,200}$/;
const GITHUB_URL_REF_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/(?:issues|pull|blob|tree|discussions|commit)\/[A-Za-z0-9._/#-]{1,200}$/;

const FREE_TEXT_EVIDENCE_KEYS = new Set([
  "severity_justification",
  "test_summary",
  "review_note",
  "healthcheck_note",
  "postmortem_note",
  "cancel_reason",
]);

export interface ParsedIncidentId {
  incidentId: string;
  date: string;
  sequence: string;
}

/**
 * Strictly parses an incident ID matching `^INC-\d{8}-\d{3}$`.
 */
export function parseIncidentId(s: string): ParsedIncidentId | null {
  if (typeof s !== "string") return null;
  const match = INCIDENT_ID_RE.exec(s);
  if (!match) return null;
  return {
    incidentId: s,
    date: match[1]!,
    sequence: match[2]!,
  };
}

export type ValidateHotfixBranchResult =
  | {
      readonly ok: true;
      readonly branch: string;
      readonly incidentId: string;
      readonly slug: string;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_incident_id" | "invalid_branch_format" | "branch_incident_mismatch";
    };

/**
 * Validates that a branch matches `hotfix/<incident_id>-<slug>` with slug `^[a-z0-9][a-z0-9-]{0,40}$`
 * and belongs to the expected incident ID.
 */
export function validateHotfixBranch(
  branch: string,
  incidentId: string,
): ValidateHotfixBranchResult {
  if (!parseIncidentId(incidentId)) {
    return { ok: false, reason: "invalid_incident_id" };
  }
  if (typeof branch !== "string") {
    return { ok: false, reason: "invalid_branch_format" };
  }
  const match = HOTFIX_BRANCH_RE.exec(branch);
  if (!match) {
    return { ok: false, reason: "invalid_branch_format" };
  }
  if (match[1] !== incidentId) {
    return { ok: false, reason: "branch_incident_mismatch" };
  }
  return {
    ok: true,
    branch,
    incidentId,
    slug: match[2]!,
  };
}

/**
 * Checks whether transitioning from `from` (or `null` for creation) to `to` is structurally allowed.
 */
export function isAllowedHotfixTransition(from: HotfixState | null, to: HotfixState): boolean {
  if (from === null) return to === "INCIDENT_CONFIRMED";
  return HOTFIX_TRANSITIONS[from].includes(to);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidTrimmedText(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== "string" || /[\0]/.test(value)) return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen;
}

function isValidBackupFile(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < 1 || value.length > 255) return false;
  if (/[\r\n\0\s]/.test(value)) return false;
  if (value.includes("..")) return false;
  return true;
}

function isValidIncidentReportRef(value: unknown): value is string {
  if (typeof value !== "string" || /[\r\n\0\s]/.test(value) || value.includes("..")) {
    return false;
  }
  return DOCS_REF_RE.test(value) || GITHUB_URL_REF_RE.test(value);
}

/**
 * Filters evidence to the allowlist for `toState` and redacts free-text fields before persistence.
 */
export function sanitizeHotfixEvidence(
  toState: HotfixState,
  evidence: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = new Set(HOTFIX_EVIDENCE_ALLOWED_KEYS[toState]);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(evidence)) {
    if (!allowed.has(key)) continue;
    const val = evidence[key];
    if (val === undefined) continue;
    out[key] =
      typeof val === "string" && FREE_TEXT_EVIDENCE_KEYS.has(key) ? redact(val.trim()) : val;
  }
  return out;
}

export interface HotfixPriorContext {
  severity?: string;
  severityJustification?: string;
  ciRunId?: string;
  reviewerGithubUserId?: number;
}

export interface PlanHotfixTransitionInput {
  policy: ReleasePolicyV1_0_2;
  from: HotfixState | null;
  to: HotfixState;
  evidence: Record<string, unknown>;
  incidentId?: string;
  projectId?: string;
  manifest?: ReleaseManifestV1 | null;
  manifestDigest?: string | null;
  receipts?: readonly ApprovalReceiptRow[];
  now?: Date;
  priorContext?: HotfixPriorContext;
}

export type PlanHotfixTransitionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reasons: string[] };

function checkAllowedEvidenceKeys(to: HotfixState, evidence: Record<string, unknown>): string[] {
  const allowed = new Set(HOTFIX_EVIDENCE_ALLOWED_KEYS[to]);
  for (const key of Object.keys(evidence)) {
    if (!allowed.has(key)) {
      return ["unknown_evidence_key"];
    }
  }
  return [];
}

function validateOpenStep(
  policy: ReleasePolicyV1_0_2,
  evidence: Record<string, unknown>,
  incidentId: string | undefined,
): string[] {
  const reasons: string[] = [];
  if (policy.emergency_hotfix.enabled !== true) {
    reasons.push("hotfix_disabled");
  }

  const evIncidentId =
    typeof evidence.incident_id === "string" ? evidence.incident_id : undefined;
  const resolvedIncidentId = incidentId ?? evIncidentId;
  if (!resolvedIncidentId || !parseIncidentId(resolvedIncidentId)) {
    reasons.push("invalid_incident_id");
  } else if (evIncidentId !== undefined && evIncidentId !== resolvedIncidentId) {
    reasons.push("incident_id_mismatch");
  }

  const severity = evidence.severity;
  if (
    typeof severity !== "string" ||
    !policy.emergency_hotfix.applicable_severities.includes(severity)
  ) {
    reasons.push("severity_not_applicable");
  }

  if (
    !isValidTrimmedText(
      evidence.severity_justification,
      HOTFIX_JUSTIFICATION_MIN_LEN,
      HOTFIX_JUSTIFICATION_MAX_LEN,
    )
  ) {
    reasons.push("severity_justification_invalid");
  }

  return reasons;
}

function validateManifestForHotfix(
  policy: ReleasePolicyV1_0_2,
  manifest: ReleaseManifestV1 | null | undefined,
  manifestDigest: string | null | undefined,
  incidentId: string | undefined,
): { reasons: string[]; computedDigest: string | null } {
  if (!manifest) {
    return { reasons: ["manifest_not_attached"], computedDigest: null };
  }

  const reasons: string[] = [];
  if (
    policy.emergency_hotfix.approval_reuse_from_release_train !== false ||
    manifest.kind !== "emergency_hotfix"
  ) {
    reasons.push("manifest_kind_not_hotfix");
  }

  if (!manifestMatchesEffectivePolicy(manifest, policy)) {
    reasons.push("policy_version_mismatch");
  }

  if (!isValidTrimmedText(manifest.rollback_plan, 1, 4000)) {
    reasons.push("rollback_plan_missing");
  }

  if (incidentId && manifest.incident_id !== incidentId) {
    reasons.push("manifest_incident_mismatch");
  }

  const computedDigest = computeReleaseManifestDigest(manifest);
  if (manifestDigest && manifestDigest !== computedDigest) {
    reasons.push("manifest_digest_mismatch");
  }

  return { reasons, computedDigest };
}

function validateProductionDeployStep(
  input: PlanHotfixTransitionInput,
): string[] {
  const { policy, evidence, incidentId, manifest, manifestDigest, priorContext } = input;
  const manifestCheck = validateManifestForHotfix(policy, manifest, manifestDigest, incidentId);
  const reasons: string[] = [...manifestCheck.reasons];

  const hasBackupFile = isValidBackupFile(evidence.backup_file);
  if (!hasBackupFile) {
    reasons.push("backup_file_invalid");
  }

  const hasBackupSha =
    typeof evidence.backup_sha256 === "string" && SHA256_HEX_RE.test(evidence.backup_sha256);
  if (!hasBackupSha) {
    reasons.push("backup_sha256_invalid");
  }

  if (!manifest || !manifestCheck.computedDigest) {
    return reasons;
  }

  if (
    evidence.target_sha !== undefined &&
    evidence.target_sha !== manifest.target_sha
  ) {
    reasons.push("target_sha_mismatch");
  }

  let pipelineRunId: string | null = selectApprovalPipelineRunId(manifest.pipeline_runs);
  if (evidence.pipeline_run_id !== undefined) {
    if (
      typeof evidence.pipeline_run_id !== "string" ||
      !CI_RUN_ID_RE.test(evidence.pipeline_run_id)
    ) {
      reasons.push("pipeline_run_id_invalid");
      pipelineRunId = null;
    } else {
      pipelineRunId = evidence.pipeline_run_id;
    }
  }

  const eligibility = evaluateApprovalEligibility({
    policy,
    manifest,
    environment: "production",
    deployRequest: {
      projectId: input.projectId ?? "",
      targetSha: manifest.target_sha,
      manifestDigest: manifestCheck.computedDigest,
      pipelineRunId: pipelineRunId ?? "",
    },
    receipts: input.receipts ?? [],
    now: input.now ?? new Date(),
  });

  if (!eligibility.eligible) {
    reasons.push(...eligibility.reasons);
  }

  const severityValid =
    priorContext?.severity !== undefined &&
    policy.emergency_hotfix.applicable_severities.includes(priorContext.severity) &&
    isValidTrimmedText(
      priorContext.severityJustification,
      HOTFIX_JUSTIFICATION_MIN_LEN,
      HOTFIX_JUSTIFICATION_MAX_LEN,
    );

  const gateEvidence: ReleaseEvidence = {
    incident_id_recorded: Boolean(incidentId && parseIncidentId(incidentId)),
    severity_justified: severityValid,
    targeted_fix_reviewed: Boolean(
      priorContext?.reviewerGithubUserId !== undefined &&
        Number.isSafeInteger(priorContext.reviewerGithubUserId) &&
        priorContext.reviewerGithubUserId > 0,
    ),
    minimum_safety_tests_passed: Boolean(
      priorContext?.ciRunId !== undefined && CI_RUN_ID_RE.test(priorContext.ciRunId),
    ),
    pre_deploy_backup_taken: hasBackupFile && hasBackupSha,
    rollback_plan_ready:
      manifest.kind === "emergency_hotfix" && isValidTrimmedText(manifest.rollback_plan, 1, 4000),
    owner_approval_valid: eligibility.eligible,
  };

  const gateEval = evaluateReleaseGates(policy, "emergency_hotfix", gateEvidence);
  for (const blocker of gateEval.blockers) {
    reasons.push(blocker);
  }
  for (const gate of gateEval.gates) {
    if (gate.status !== "PASS" && gate.gate !== "owner_approval_valid") {
      reasons.push(`gate_failed:${gate.gate}`);
    }
  }

  return reasons;
}

/**
 * Pure fail-closed planner for SEV1/SEV2 emergency hotfix transitions (P6-04).
 * Enforces policy §7 state order, branch naming, manifest kind separation, P6-01 gate evaluation,
 * and P6-09 production approval eligibility bound to the exact hotfix manifest digest.
 */
export function planHotfixTransition(
  input: PlanHotfixTransitionInput,
): PlanHotfixTransitionResult {
  const { policy, from, to, evidence } = input;
  if (!isPlainRecord(evidence)) {
    return { ok: false, reasons: ["evidence_invalid"] };
  }

  if (!isAllowedHotfixTransition(from, to)) {
    return { ok: false, reasons: ["invalid_transition"] };
  }

  const keyErrors = checkAllowedEvidenceKeys(to, evidence);
  if (keyErrors.length > 0) {
    return { ok: false, reasons: keyErrors };
  }

  let reasons: string[] = [];

  if (to === "INCIDENT_CONFIRMED") {
    reasons = validateOpenStep(policy, evidence, input.incidentId);
  } else if (to === "HOTFIX_BRANCH") {
    if (!input.incidentId) {
      reasons.push("missing_incident_id");
    } else if (typeof evidence.branch_name !== "string") {
      reasons.push("invalid_branch_format");
    } else {
      const branchRes = validateHotfixBranch(evidence.branch_name, input.incidentId);
      if (!branchRes.ok) {
        reasons.push(branchRes.reason);
      }
    }
  } else if (to === "TARGETED_TESTS") {
    if (typeof evidence.ci_run_id !== "string" || !CI_RUN_ID_RE.test(evidence.ci_run_id)) {
      reasons.push("ci_run_id_invalid");
    }
    if (evidence.ci_conclusion !== undefined && evidence.ci_conclusion !== "success") {
      reasons.push("ci_run_not_green");
    }
    if (
      evidence.test_summary !== undefined &&
      !isValidTrimmedText(evidence.test_summary, 1, 2000)
    ) {
      reasons.push("test_summary_invalid");
    }
  } else if (to === "SECURITY_QA_REVIEW") {
    const reviewerId = evidence.reviewer_github_user_id;
    if (typeof reviewerId !== "number" || !Number.isSafeInteger(reviewerId) || reviewerId <= 0) {
      reasons.push("reviewer_github_user_id_invalid");
    }
    if (
      evidence.review_note !== undefined &&
      !isValidTrimmedText(evidence.review_note, 1, 2000)
    ) {
      reasons.push("review_note_invalid");
    }
  } else if (to === "AWAITING_SEPARATE_OWNER_APPROVAL") {
    const manifestCheck = validateManifestForHotfix(
      policy,
      input.manifest,
      input.manifestDigest,
      input.incidentId,
    );
    reasons.push(...manifestCheck.reasons);
    if (
      evidence.manifest_digest !== undefined &&
      manifestCheck.computedDigest !== null &&
      evidence.manifest_digest !== manifestCheck.computedDigest
    ) {
      reasons.push("manifest_digest_mismatch");
    }
    if (
      evidence.rollback_plan_confirmed !== undefined &&
      evidence.rollback_plan_confirmed !== true
    ) {
      reasons.push("rollback_plan_not_confirmed");
    }
  } else if (to === "PRODUCTION_DEPLOY") {
    reasons = validateProductionDeployStep(input);
  } else if (to === "HEALTHCHECK") {
    if (!isValidTrimmedText(evidence.healthcheck_note, 1, 2000)) {
      reasons.push("healthcheck_note_invalid");
    }
    if (evidence.healthcheck_passed !== undefined && evidence.healthcheck_passed !== true) {
      reasons.push("healthcheck_failed");
    }
  } else if (to === "INCIDENT_POSTMORTEM") {
    if (!isValidTrimmedText(evidence.postmortem_note, 1, 2000)) {
      reasons.push("postmortem_note_invalid");
    }
    if (!isValidIncidentReportRef(evidence.incident_report_ref)) {
      reasons.push("incident_report_ref_invalid");
    }
  } else if (to === "CANCELLED") {
    if (!isValidTrimmedText(evidence.cancel_reason, 1, 500)) {
      reasons.push("cancel_reason_invalid");
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: [...new Set(reasons)] };
  }

  return { ok: true };
}
