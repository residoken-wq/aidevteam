import { z } from "zod";

export const EFFECTIVE_POLICY_VERSION = "1.0.2" as const;
export type EffectivePolicyVersion = typeof EFFECTIVE_POLICY_VERSION;

export const DRAFT_POLICY_VERSION_1_0_3 = "1.0.3" as const;
export type SupportedPolicyVersion = EffectivePolicyVersion | typeof DRAFT_POLICY_VERSION_1_0_3;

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
const LOCAL_TIME_HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LocalTimeHhMmSchema = z.string().regex(LOCAL_TIME_HH_MM_RE);
const NonEmptyStringSchema = z.string().min(1);
const PositiveIntSchema = z.number().int().positive();

function hhmmToMinutes(hhmm: string): number {
  const m = LOCAL_TIME_HH_MM_RE.exec(hhmm);
  if (!m) return Number.NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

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

const OwnerDecisionV1_0_3Schema = z
  .object({
    confirmed: z.boolean(),
    confirmed_on: IsoDateSchema.nullable(),
    release_train_frequency: NonEmptyStringSchema,
    sev1_sev2_requires_separate_owner_approval: z.literal(true),
    github_owner_username: NonEmptyStringSchema,
    github_owner_user_id: PositiveIntSchema,
    owner_account_2fa: NonEmptyStringSchema,
  })
  .strict();

const ReleaseTrainV1_0_3Schema = z
  .object({
    enabled: z.boolean(),
    frequency: NonEmptyStringSchema,
    execution_windows_local: z
      .array(LocalTimeHhMmSchema)
      .min(1)
      .max(2)
      .superRefine((windows, ctx) => {
        for (let i = 1; i < windows.length; i++) {
          const prev = hhmmToMinutes(windows[i - 1]!);
          const curr = hhmmToMinutes(windows[i]!);
          if (!(curr > prev)) {
            ctx.addIssue({
              code: "custom",
              message: "execution_windows_local must be strictly ascending without duplicates",
            });
            return;
          }
        }
      }),
    max_batches_per_project_per_day: z.number().int().min(1).max(2),
    applicable_severities: z.array(NonEmptyStringSchema),
    batch_strategy: z.literal("one_manifest_per_project_per_window"),
    early_deploy_tolerance_minutes: z.number().int().min(0).max(15).default(0),
    require_owner_approval_before_production: z.literal(true),
    allow_unapproved_items: z.literal(false),
    carry_over_unapproved_items: z.boolean(),
    required_gates: z.array(NonEmptyStringSchema).min(1),
    post_deploy_gates: z.array(NonEmptyStringSchema).min(1),
    first_planned_release_date: IsoDateSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.max_batches_per_project_per_day !== data.execution_windows_local.length) {
      ctx.addIssue({
        code: "custom",
        path: ["max_batches_per_project_per_day"],
        message: "max_batches_per_project_per_day must equal execution_windows_local length",
      });
    }
  });

const ApprovalChannelV1_0_3Schema = ApprovalChannelSchema.extend({
  release_manifest_digest: z.literal("json_canonical_sha256"),
  manifest_registered_before_approval: z.literal(true),
}).strict();

const AuditV1_0_3Schema = AuditSchema.extend({
  notification_channels: z
    .array(z.literal("email"))
    .min(1)
    .refine((channels) => new Set(channels).size === channels.length, {
      message: "notification_channels must not contain duplicates",
    }),
}).strict();

export const ReleasePolicyV1_0_3Schema = z
  .object({
    policy_id: z.literal("ai-dev-team-release-governance"),
    policy_version: z.literal(DRAFT_POLICY_VERSION_1_0_3),
    supersedes: NonEmptyStringSchema,
    effective_date: IsoDateSchema.nullable(),
    timezone: NonEmptyStringSchema,
    owner_decision: OwnerDecisionV1_0_3Schema,
    defaults: DefaultsSchema,
    environments: EnvironmentsSchema,
    release_train: ReleaseTrainV1_0_3Schema,
    emergency_hotfix: EmergencyHotfixSchema,
    high_risk_changes: HighRiskChangesSchema,
    approval_channel: ApprovalChannelV1_0_3Schema,
    approval_record: ApprovalRecordSchema,
    github_controls: GithubControlsSchema,
    audit: AuditV1_0_3Schema,
    owner_absence: OwnerAbsenceSchema,
    implementation: ImplementationSchema,
  })
  .strict();

export type ReleasePolicyV1_0_3 = z.infer<typeof ReleasePolicyV1_0_3Schema>;
export type ReleasePolicy = ReleasePolicyV1_0_2 | ReleasePolicyV1_0_3;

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

export type ParseReleasePolicyV1_0_3Result =
  | {
      readonly ok: true;
      readonly policy: ReleasePolicyV1_0_3;
      readonly version: typeof DRAFT_POLICY_VERSION_1_0_3;
    }
  | {
      readonly ok: false;
      readonly reason: ReleasePolicyFailureReason;
      readonly message: string;
    };

export type ParseReleasePolicyAnyResult =
  | {
      readonly ok: true;
      readonly policy: ReleasePolicy;
      readonly version: SupportedPolicyVersion;
    }
  | {
      readonly ok: false;
      readonly reason: ReleasePolicyFailureReason;
      readonly message: string;
    };

export interface ParseReleasePolicyOptions {
  allowedVersions?: readonly SupportedPolicyVersion[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function formatSchemaFailure(error: z.ZodError): {
  readonly ok: false;
  readonly reason: "policy_invalid";
  readonly message: string;
} {
  const paths = error.issues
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

// Safety rules of v1.0.2 and v1.0.3 are pinned with z.literal(...): an edited file
// that weakens any of them is rejected as policy_invalid.

/**
 * Pure versioned release policy parser (fail-closed).
 * By default only accepts `EFFECTIVE_POLICY_VERSION = "1.0.2"` unless `allowedVersions` is supplied.
 */
export function parseReleasePolicy(raw: unknown): ParseReleasePolicyResult;
export function parseReleasePolicy(
  raw: unknown,
  options: ParseReleasePolicyOptions,
): ParseReleasePolicyAnyResult;
export function parseReleasePolicy(
  raw: unknown,
  options?: ParseReleasePolicyOptions,
): ParseReleasePolicyResult | ParseReleasePolicyAnyResult {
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

  const allowedVersions: readonly SupportedPolicyVersion[] = options?.allowedVersions ?? [
    EFFECTIVE_POLICY_VERSION,
  ];

  if (!allowedVersions.includes(rawVersion as SupportedPolicyVersion)) {
    return {
      ok: false,
      reason: "policy_version_unsupported",
      message: "policy_version is not supported",
    };
  }

  if (rawVersion === DRAFT_POLICY_VERSION_1_0_3) {
    const parsed103 = ReleasePolicyV1_0_3Schema.safeParse(raw);
    if (!parsed103.success) {
      return formatSchemaFailure(parsed103.error);
    }
    return {
      ok: true,
      policy: parsed103.data,
      version: parsed103.data.policy_version,
    };
  }

  const parsed = ReleasePolicyV1_0_2Schema.safeParse(raw);
  if (!parsed.success) {
    return formatSchemaFailure(parsed.error);
  }

  return {
    ok: true,
    policy: parsed.data,
    version: parsed.data.policy_version,
  };
}

/**
 * Pure strict parser for draft v1.0.3 release policy (fail-closed).
 */
export function parseReleasePolicyV1_0_3(raw: unknown): ParseReleasePolicyV1_0_3Result {
  const res = parseReleasePolicy(raw, { allowedVersions: [DRAFT_POLICY_VERSION_1_0_3] });
  if (!res.ok) return res;
  if (res.policy.policy_version !== DRAFT_POLICY_VERSION_1_0_3) {
    return {
      ok: false,
      reason: "policy_version_unsupported",
      message: "policy_version is not supported",
    };
  }
  return {
    ok: true,
    policy: res.policy,
    version: res.policy.policy_version,
  };
}

/**
 * Normalizes daily release train windows across policy v1.0.2 (`[execution_time_local]`, null -> null)
 * and v1.0.3 (`execution_windows_local`). Fails closed by returning null when unset or invalid.
 */
export function getTrainWindows(policy: ReleasePolicy): string[] | null {
  if (policy.policy_version === EFFECTIVE_POLICY_VERSION) {
    const single = policy.release_train.execution_time_local;
    if (single === null) {
      return null;
    }
    return [single];
  }
  if (policy.policy_version === DRAFT_POLICY_VERSION_1_0_3) {
    const windows = policy.release_train.execution_windows_local;
    if (!Array.isArray(windows) || windows.length === 0) {
      return null;
    }
    return [...windows];
  }
  return null;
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

export interface PostDeployGateEvaluation {
  policyVersion: SupportedPolicyVersion;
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
 * Never hard-codes gates; fails closed when train execution windows are unset.
 */
export function evaluateReleaseGates(
  policy: ReleasePolicy,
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
  if (kind === "release_train") {
    const windows = getTrainWindows(policy);
    if (windows === null || windows.length === 0) {
      blockers.push("train_execution_time_unset");
    }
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
  policy: ReleasePolicy,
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
  policy: ReleasePolicy,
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
