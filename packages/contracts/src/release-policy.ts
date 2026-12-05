import { z } from "zod";

export const EFFECTIVE_POLICY_VERSION = "1.0.2" as const;
export type EffectivePolicyVersion = typeof EFFECTIVE_POLICY_VERSION;

export const KNOWN_POLICY_VERSIONS = ["1.0.1", "1.0.2"] as const;
export type KnownPolicyVersion = (typeof KNOWN_POLICY_VERSIONS)[number];

export const RELEASE_POLICY_FAILURE_REASONS = [
  "policy_missing",
  "policy_version_missing",
  "policy_version_unsupported",
  "policy_invalid",
] as const;
export type ReleasePolicyFailureReason = (typeof RELEASE_POLICY_FAILURE_REASONS)[number];

const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LocalTimeHhMmSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const NonEmptyStringSchema = z.string().min(1);
const PositiveIntSchema = z.number().int().positive();

const OwnerDecisionSchema = z
  .object({
    confirmed: z.boolean(),
    confirmed_on: IsoDateSchema,
    release_train_frequency: NonEmptyStringSchema,
    sev1_sev2_requires_separate_owner_approval: z.literal(true),
    github_owner_username: NonEmptyStringSchema,
    github_owner_user_id: PositiveIntSchema,
    owner_account_2fa: NonEmptyStringSchema,
  })
  .strict();

const DefaultsSchema = z
  .object({
    fail_closed: z.literal(true),
    production_deploy_by_agents: z.literal(false),
    bypass_branch_protection: z.literal(false),
    approval_is_bound_to_exact_artifact: z.literal(true),
  })
  .strict();

const EnvironmentsSchema = z
  .object({
    staging: z
      .object({
        used: z.boolean(),
      })
      .strict(),
    production: z
      .object({
        used: z.boolean(),
      })
      .strict(),
    uat_location: NonEmptyStringSchema,
  })
  .strict();

const ReleaseTrainSchema = z
  .object({
    enabled: z.boolean(),
    frequency: NonEmptyStringSchema,
    execution_time_local: LocalTimeHhMmSchema.nullable(),
    applicable_severities: z.array(NonEmptyStringSchema),
    batch_strategy: NonEmptyStringSchema,
    require_owner_approval_before_production: z.literal(true),
    allow_unapproved_items: z.literal(false),
    carry_over_unapproved_items: z.boolean(),
    required_gates: z.array(NonEmptyStringSchema).min(1),
    post_deploy_gates: z.array(NonEmptyStringSchema).min(1),
    first_planned_release_date: IsoDateSchema,
  })
  .strict();

const EmergencyHotfixSchema = z
  .object({
    enabled: z.boolean(),
    applicable_severities: z.array(NonEmptyStringSchema),
    release_train_exempt: z.boolean(),
    require_separate_owner_approval_before_production: z.literal(true),
    auto_approve: z.literal(false),
    approval_reuse_from_release_train: z.literal(false),
    required_gates: z.array(NonEmptyStringSchema).min(1),
    post_release: z.array(NonEmptyStringSchema),
  })
  .strict();

const HighRiskChangesSchema = z
  .object({
    require_separate_owner_approval: z.literal(true),
    triggers: z.array(NonEmptyStringSchema),
  })
  .strict();

const ApprovalChannelSchema = z
  .object({
    phase: PositiveIntSchema,
    kind: z.literal("pr_comment"),
    pull_request: NonEmptyStringSchema,
    commands: z
      .object({
        uat: NonEmptyStringSchema,
        production: NonEmptyStringSchema,
      })
      .strict(),
    command_must_be_exact: z.literal(true),
    edited_comment_is_invalid: z.literal(true),
    approver_identity: z.literal("github_numeric_user_id"),
    allowed_approver_user_ids: z
      .array(PositiveIntSchema)
      .min(1)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "allowed_approver_user_ids must not contain duplicates",
      }),
    bot_or_app_comments_are_invalid: z.literal(true),
    same_approver_for_uat_and_production_allowed: z.boolean(),
    gui_records_decisions: z.literal(false),
    chat_or_notification_is_approval: z.literal(false),
    verification: z
      .object({
        backend_automated: NonEmptyStringSchema,
        operator_manual_check_allowed: z.boolean(),
      })
      .strict(),
  })
  .strict();

const ApprovalRecordSchema = z
  .object({
    required_fields: z.array(NonEmptyStringSchema).min(1),
    environments: z.array(NonEmptyStringSchema).min(1),
    valid_decisions: z.array(NonEmptyStringSchema).min(1),
    reject_on_manifest_change: z.literal(true),
    reject_on_target_sha_change: z.literal(true),
    reject_on_pipeline_run_change: z.literal(true),
    reject_on_expiry: z.literal(true),
    ttl_minutes: PositiveIntSchema.nullable(),
    production_approval_before_deploy: z.literal(true),
    uat_approval_after_deploy: z.boolean(),
  })
  .strict();

const GithubControlsSchema = z
  .object({
    required_status_checks: z.array(NonEmptyStringSchema),
    require_code_ci_checks: z.literal(true),
    require_protected_production_environment: z.boolean(),
    required_production_reviewer: NonEmptyStringSchema,
    do_not_treat_bot_review_as_human_approval: z.literal(true),
    no_self_approval_by_ai: z.literal(true),
    required_production_reviewer_username: NonEmptyStringSchema,
  })
  .strict();

const AuditSchema = z
  .object({
    append_only: z.literal(true),
    record_decisions_and_pipeline_evidence: z.boolean(),
    notification_channels: z.array(NonEmptyStringSchema),
    notification_required_before_automated_verification: z.literal(true),
  })
  .strict();

const OwnerAbsenceSchema = z
  .object({
    alternate_approver: PositiveIntSchema.nullable(),
  })
  .strict();

const ImplementationSchema = z
  .object({
    policy_document_approved: z.boolean(),
    automation_enforced: z.boolean(),
    notes: z.string(),
  })
  .strict();

export const ReleasePolicyV1_0_2Schema = z
  .object({
    policy_id: z.literal("ai-dev-team-release-governance"),
    policy_version: z.literal(EFFECTIVE_POLICY_VERSION),
    supersedes: NonEmptyStringSchema,
    effective_date: IsoDateSchema,
    timezone: NonEmptyStringSchema,
    owner_decision: OwnerDecisionSchema,
    defaults: DefaultsSchema,
    environments: EnvironmentsSchema,
    release_train: ReleaseTrainSchema,
    emergency_hotfix: EmergencyHotfixSchema,
    high_risk_changes: HighRiskChangesSchema,
    approval_channel: ApprovalChannelSchema,
    approval_record: ApprovalRecordSchema,
    github_controls: GithubControlsSchema,
    audit: AuditSchema,
    owner_absence: OwnerAbsenceSchema,
    implementation: ImplementationSchema,
  })
  .strict();

export type ReleasePolicyV1_0_2 = z.infer<typeof ReleasePolicyV1_0_2Schema>;

export type ParseReleasePolicyResult =
  | {
      readonly ok: true;
      readonly policy: ReleasePolicyV1_0_2;
      readonly version: EffectivePolicyVersion;
    }
  | {
      readonly ok: false;
      readonly reason: ReleasePolicyFailureReason;
      readonly message: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Safety rules of v1.0.2 are pinned with z.literal(...): an edited file that keeps
// policy_version 1.0.2 but weakens any of them is rejected as policy_invalid.

/**
 * Pure versioned release policy parser (fail-closed).
 * Only accepts the single effective policy version (`EFFECTIVE_POLICY_VERSION = "1.0.2"`).
 */
export function parseReleasePolicy(raw: unknown): ParseReleasePolicyResult {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      reason: "policy_missing",
      message: "policy document is missing or not an object",
    };
  }

  const rawVersion = Object.prototype.hasOwnProperty.call(raw, "policy_version")
    ? raw.policy_version
    : undefined;
  if (typeof rawVersion !== "string" || rawVersion.length === 0) {
    return {
      ok: false,
      reason: "policy_version_missing",
      message: "policy_version is missing or not a string",
    };
  }

  if (rawVersion !== EFFECTIVE_POLICY_VERSION) {
    return {
      ok: false,
      reason: "policy_version_unsupported",
      message: "policy_version is not supported",
    };
  }

  const parsed = ReleasePolicyV1_0_2Schema.safeParse(raw);
  if (!parsed.success) {
    const paths = parsed.error.issues
      .slice(0, 5)
      .map((issue) => (issue.path.length > 0 ? issue.path.join(".") : "root"));
    const uniquePaths = [...new Set(paths)];
    return {
      ok: false,
      reason: "policy_invalid",
      message:
        uniquePaths.length > 0
          ? `policy schema invalid at: ${uniquePaths.join(", ")}`
          : "policy schema invalid",
    };
  }

  return {
    ok: true,
    policy: parsed.data,
    version: parsed.data.policy_version,
  };
}

export type ReleaseKind = "release_train" | "emergency_hotfix";
export type GateStatus = "PASS" | "FAIL" | "MISSING";
export type ReleaseEvidence = Record<string, boolean | undefined>;

export interface EvaluatedGate {
  gate: string;
  status: GateStatus;
}

export interface ReleaseGateEvaluation {
  kind: ReleaseKind;
  policyVersion: EffectivePolicyVersion;
  eligible: boolean;
  gates: EvaluatedGate[];
  ignoredEvidence: string[];
  blockers: string[];
}

export interface PostDeployGateEvaluation {
  policyVersion: EffectivePolicyVersion;
  passed: boolean;
  gates: EvaluatedGate[];
  ignoredEvidence: string[];
  blockers: string[];
}

function evaluateGateList(
  requiredGates: readonly string[],
  evidence: ReleaseEvidence,
): { gates: EvaluatedGate[]; ignoredEvidence: string[]; allPassed: boolean } {
  const requiredSet = new Set(requiredGates);

  const gates: EvaluatedGate[] = requiredGates.map((gate) => {
    const value = Object.prototype.hasOwnProperty.call(evidence, gate)
      ? evidence[gate]
      : undefined;
    let status: GateStatus;
    if (value === true) {
      status = "PASS";
    } else if (value === false) {
      status = "FAIL";
    } else {
      status = "MISSING";
    }
    return { gate, status };
  });

  const ignoredEvidence = Object.keys(evidence).filter((key) => !requiredSet.has(key));
  const allPassed = gates.length > 0 && gates.every((entry) => entry.status === "PASS");
  return { gates, ignoredEvidence, allPassed };
}

/**
 * Pure gate evaluator driven solely by `required_gates` from the active policy.
 * Never hard-codes gates; fails closed when `release_train.execution_time_local === null`.
 */
export function evaluateReleaseGates(
  policy: ReleasePolicyV1_0_2,
  kind: ReleaseKind,
  evidence: ReleaseEvidence,
): ReleaseGateEvaluation {
  const requiredGates =
    kind === "release_train"
      ? policy.release_train.required_gates
      : policy.emergency_hotfix.required_gates;
  const { gates, ignoredEvidence, allPassed } = evaluateGateList(requiredGates, evidence);

  const blockers: string[] = [];
  const kindEnabled =
    kind === "release_train" ? policy.release_train.enabled : policy.emergency_hotfix.enabled;
  if (!kindEnabled) {
    blockers.push("release_kind_disabled");
  }
  if (kind === "release_train" && policy.release_train.execution_time_local === null) {
    blockers.push("train_execution_time_unset");
  }

  return {
    kind,
    policyVersion: policy.policy_version,
    eligible: allPassed && blockers.length === 0,
    gates,
    ignoredEvidence,
    blockers,
  };
}

/**
 * Pure evaluator for `release_train.post_deploy_gates` from the active policy.
 */
export function evaluatePostDeployGates(
  policy: ReleasePolicyV1_0_2,
  evidence: ReleaseEvidence,
): PostDeployGateEvaluation {
  const { gates, ignoredEvidence, allPassed } = evaluateGateList(
    policy.release_train.post_deploy_gates,
    evidence,
  );
  const blockers: string[] = [];
  if (!policy.release_train.enabled) {
    blockers.push("release_kind_disabled");
  }

  return {
    policyVersion: policy.policy_version,
    passed: allPassed && blockers.length === 0,
    gates,
    ignoredEvidence,
    blockers,
  };
}

export interface HighRiskClassification {
  known: string[];
  unknown: string[];
  requiresSeparateOwnerApproval: boolean;
}

/**
 * Pure classifier for high-risk change triggers defined by the active policy.
 * Unknown triggers fail closed by always requiring separate owner approval.
 */
export function classifyHighRiskTriggers(
  policy: ReleasePolicyV1_0_2,
  triggers: readonly string[],
): HighRiskClassification {
  const knownTriggers = new Set(policy.high_risk_changes.triggers);
  const known: string[] = [];
  const unknown: string[] = [];

  for (const trigger of triggers) {
    if (knownTriggers.has(trigger)) {
      known.push(trigger);
    } else {
      unknown.push(trigger);
    }
  }

  const hasUnknown = unknown.length > 0;
  const hasKnown = known.length > 0;
  const requiresSeparateOwnerApproval =
    hasUnknown || (hasKnown && policy.high_risk_changes.require_separate_owner_approval);

  return {
    known,
    unknown,
    requiresSeparateOwnerApproval,
  };
}
