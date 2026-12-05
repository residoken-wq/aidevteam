import { z } from "zod";

export const SUPPORTED_POLICY_VERSIONS = ["1.0.1"] as const;
export type SupportedPolicyVersion = (typeof SUPPORTED_POLICY_VERSIONS)[number];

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

const OwnerDecisionSchema = z
  .object({
    confirmed: z.boolean(),
    confirmed_on: IsoDateSchema,
    release_train_frequency: NonEmptyStringSchema,
    sev1_sev2_requires_separate_owner_approval: z.boolean(),
    github_owner_username: NonEmptyStringSchema,
  })
  .strict();

const DefaultsSchema = z
  .object({
    fail_closed: z.literal(true),
    production_deploy_by_agents: z.literal(false),
    bypass_branch_protection: z.literal(false),
    approval_is_bound_to_exact_artifact: z.boolean(),
  })
  .strict();

const ReleaseTrainSchema = z
  .object({
    enabled: z.boolean(),
    frequency: NonEmptyStringSchema,
    execution_time_local: LocalTimeHhMmSchema.nullable(),
    applicable_severities: z.array(NonEmptyStringSchema),
    batch_strategy: NonEmptyStringSchema,
    require_owner_approval_before_production: z.boolean(),
    allow_unapproved_items: z.boolean(),
    carry_over_unapproved_items: z.boolean(),
    required_gates: z.array(NonEmptyStringSchema).min(1),
    first_planned_release_date: IsoDateSchema,
  })
  .strict();

const EmergencyHotfixSchema = z
  .object({
    enabled: z.boolean(),
    applicable_severities: z.array(NonEmptyStringSchema),
    release_train_exempt: z.boolean(),
    require_separate_owner_approval_before_production: z.boolean(),
    auto_approve: z.boolean(),
    approval_reuse_from_release_train: z.boolean(),
    required_gates: z.array(NonEmptyStringSchema).min(1),
    post_release: z.array(NonEmptyStringSchema),
  })
  .strict();

const HighRiskChangesSchema = z
  .object({
    require_separate_owner_approval: z.boolean(),
    triggers: z.array(NonEmptyStringSchema),
  })
  .strict();

const ApprovalRecordSchema = z
  .object({
    required_fields: z.array(NonEmptyStringSchema).min(1),
    valid_decisions: z.array(NonEmptyStringSchema).min(1),
    reject_on_manifest_change: z.boolean(),
    reject_on_target_sha_change: z.boolean(),
    reject_on_expiry: z.boolean(),
    ttl_minutes: z.number().int().positive().nullable(),
  })
  .strict();

const GithubControlsSchema = z
  .object({
    required_status_checks: z.array(NonEmptyStringSchema),
    require_code_ci_checks: z.boolean(),
    require_protected_production_environment: z.boolean(),
    required_production_reviewer: NonEmptyStringSchema,
    do_not_treat_bot_review_as_human_approval: z.boolean(),
    no_self_approval_by_ai: z.boolean(),
    required_production_reviewer_username: NonEmptyStringSchema,
  })
  .strict();

const AuditSchema = z
  .object({
    append_only: z.boolean(),
    record_decisions_and_pipeline_evidence: z.boolean(),
    notification_channels: z.array(NonEmptyStringSchema),
  })
  .strict();

const ImplementationSchema = z
  .object({
    policy_document_approved: z.boolean(),
    automation_enforced: z.boolean(),
    notes: z.string(),
  })
  .strict();

export const ReleasePolicyV1_0_1Schema = z
  .object({
    policy_id: z.literal("ai-dev-team-release-governance"),
    policy_version: z.literal("1.0.1"),
    effective_date: IsoDateSchema,
    timezone: NonEmptyStringSchema,
    owner_decision: OwnerDecisionSchema,
    defaults: DefaultsSchema,
    release_train: ReleaseTrainSchema,
    emergency_hotfix: EmergencyHotfixSchema,
    high_risk_changes: HighRiskChangesSchema,
    approval_record: ApprovalRecordSchema,
    github_controls: GithubControlsSchema,
    audit: AuditSchema,
    implementation: ImplementationSchema,
  })
  .strict();

export type ReleasePolicyV1_0_1 = z.infer<typeof ReleasePolicyV1_0_1Schema>;

export type ParseReleasePolicyResult =
  | {
      readonly ok: true;
      readonly policy: ReleasePolicyV1_0_1;
      readonly version: SupportedPolicyVersion;
    }
  | {
      readonly ok: false;
      readonly reason: ReleasePolicyFailureReason;
      readonly message: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Pure versioned release policy parser (fail-closed).
 * Rejects missing, unrecognized, or weakened policies without echoing file contents.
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

  if (!(SUPPORTED_POLICY_VERSIONS as readonly string[]).includes(rawVersion)) {
    return {
      ok: false,
      reason: "policy_version_unsupported",
      message: "policy_version is not supported",
    };
  }

  const parsed = ReleasePolicyV1_0_1Schema.safeParse(raw);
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
  policyVersion: SupportedPolicyVersion;
  eligible: boolean;
  gates: EvaluatedGate[];
  ignoredEvidence: string[];
  blockers: string[];
}

/**
 * Pure gate evaluator driven solely by `required_gates` from the active policy.
 * Never hard-codes gates; fails closed when `release_train.execution_time_local === null`.
 */
export function evaluateReleaseGates(
  policy: ReleasePolicyV1_0_1,
  kind: ReleaseKind,
  evidence: ReleaseEvidence,
): ReleaseGateEvaluation {
  const requiredGates =
    kind === "release_train"
      ? policy.release_train.required_gates
      : policy.emergency_hotfix.required_gates;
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

  const blockers: string[] = [];
  if (kind === "release_train" && policy.release_train.execution_time_local === null) {
    blockers.push("train_execution_time_unset");
  }

  const allGatesPassed = gates.length > 0 && gates.every((entry) => entry.status === "PASS");
  const eligible = allGatesPassed && blockers.length === 0;

  return {
    kind,
    policyVersion: policy.policy_version,
    eligible,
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
  policy: ReleasePolicyV1_0_1,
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
