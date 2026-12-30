import { describe, expect, it } from "vitest";
import {
  classifyHighRiskTriggers,
  EFFECTIVE_POLICY_VERSION,
  evaluatePostDeployGates,
  evaluateReleaseGates,
  getTrainWindows,
  KNOWN_POLICY_VERSIONS,
  parseReleasePolicy,
  parseReleasePolicyV1_0_3,
  parseReleasePolicyV1_0_4,
  POLICY_VERSION_1_0_4,
  resolveProjectTrainConfig,
  type ReleasePolicyV1_0_2,
  type ReleasePolicyV1_0_3,
  type ReleasePolicyV1_0_4,
} from "./release-policy";
import {
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
} from "./release-policy.fixture";

type PolicyDraft = Record<
  | "owner_decision"
  | "defaults"
  | "environments"
  | "release_train"
  | "emergency_hotfix"
  | "high_risk_changes"
  | "approval_channel"
  | "approval_record"
  | "github_controls"
  | "audit"
  | "owner_absence",
  Record<string, unknown>
>;

function cloneFixture(): Record<string, unknown> {
  return structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, unknown>;
}

function parseValidPolicy(mutator?: (draft: Record<string, unknown>) => void): ReleasePolicyV1_0_4 {
  const draft = cloneFixture();
  mutator?.(draft);
  const res = parseReleasePolicyV1_0_4(draft);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(`Expected valid policy, got ${res.reason}`);
  return res.policy;
}

describe("parseReleasePolicy (v1.0.4)", () => {
  it("1. accepts the v1.0.4 fixture and exports EFFECTIVE_POLICY_VERSION and KNOWN_POLICY_VERSIONS", () => {
    expect(EFFECTIVE_POLICY_VERSION).toBe("1.0.4");
    expect(POLICY_VERSION_1_0_4).toBe("1.0.4");
    expect(KNOWN_POLICY_VERSIONS).toEqual(["1.0.1", "1.0.2", "1.0.3", "1.0.4"]);
    const res = parseReleasePolicy(cloneFixture());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe("1.0.4");
      expect(res.policy).toEqual(RELEASE_POLICY_V1_0_4_FIXTURE);
    }
  });

  it.each([null, undefined, "text", [], 123, true])(
    "2. returns policy_missing for non-object raw value: %p",
    (raw) => {
      const res = parseReleasePolicy(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe("policy_missing");
      }
    },
  );

  it("3. returns policy_version_missing when policy_version is missing or not a string", () => {
    const missingVersion = cloneFixture();
    delete missingVersion.policy_version;
    const r1 = parseReleasePolicy(missingVersion);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("policy_version_missing");

    const numericVersion = cloneFixture();
    numericVersion.policy_version = 102;
    const r2 = parseReleasePolicy(numericVersion);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("policy_version_missing");
  });

  it.each(["1.0.1", "1.0.2", "1.0.3", "2.0.0", "1.0.4 "])(
    "4. returns policy_version_unsupported for version %j (fail closed for non-effective versions)",
    (version) => {
      const draft =
        version === "1.0.2"
          ? (structuredClone(RELEASE_POLICY_V1_0_2_FIXTURE) as unknown as Record<string, unknown>)
          : version === "1.0.3"
            ? (structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as Record<string, unknown>)
            : cloneFixture();
      draft.policy_version = version;
      const res = parseReleasePolicy(draft);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("policy_version_unsupported");
    },
  );

  it("5. rejects unknown keys at root, approval_channel, and nested objects with policy_invalid", () => {
    const rootExtra = cloneFixture();
    rootExtra.extra_key = "unexpected";
    const r1 = parseReleasePolicy(rootExtra);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("policy_invalid");

    const channelExtra = cloneFixture();
    (channelExtra.approval_channel as Record<string, unknown>).extra_channel = true;
    const r2 = parseReleasePolicy(channelExtra);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("policy_invalid");

    const commandsExtra = cloneFixture();
    ((commandsExtra.approval_channel as Record<string, unknown>).commands as Record<string, unknown>).extra_cmd = "/x";
    const r3 = parseReleasePolicy(commandsExtra);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toBe("policy_invalid");

    const verificationExtra = cloneFixture();
    ((verificationExtra.approval_channel as Record<string, unknown>).verification as Record<string, unknown>).extra_ver = true;
    const r4 = parseReleasePolicy(verificationExtra);
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.reason).toBe("policy_invalid");

    const stagingExtra = cloneFixture();
    ((stagingExtra.environments as Record<string, unknown>).staging as Record<string, unknown>).extra_env = true;
    const r5 = parseReleasePolicy(stagingExtra);
    expect(r5.ok).toBe(false);
    if (!r5.ok) expect(r5.reason).toBe("policy_invalid");

    const absenceExtra = cloneFixture();
    (absenceExtra.owner_absence as Record<string, unknown>).extra_absence = "x";
    const r6 = parseReleasePolicy(absenceExtra);
    expect(r6.ok).toBe(false);
    if (!r6.ok) expect(r6.reason).toBe("policy_invalid");
  });

  it("6. validates field types and bounds (execution_windows_local, ttl_minutes, staging.used, alternate_approver, allowed_approver_user_ids, ISO dates)", () => {
    const invalidTime = cloneFixture();
    (invalidTime.release_train as Record<string, unknown>).execution_windows_local = ["25:00"];
    expect(parseReleasePolicy(invalidTime)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const singleWindow = cloneFixture();
    (singleWindow.release_train as Record<string, unknown>).execution_windows_local = ["14:00"];
    (singleWindow.release_train as Record<string, unknown>).max_batches_per_project_per_day = 1;
    expect(parseReleasePolicy(singleWindow).ok).toBe(true);

    const invalidTtl = cloneFixture();
    (invalidTtl.approval_record as Record<string, unknown>).ttl_minutes = 0;
    expect(parseReleasePolicy(invalidTtl)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const nullTtl = cloneFixture();
    (nullTtl.approval_record as Record<string, unknown>).ttl_minutes = null;
    expect(parseReleasePolicy(nullTtl).ok).toBe(true);

    const stagingUsedTrue = cloneFixture();
    ((stagingUsedTrue.environments as Record<string, unknown>).staging as Record<string, unknown>).used = true;
    expect(parseReleasePolicy(stagingUsedTrue).ok).toBe(true);

    const stagingUsedString = cloneFixture();
    ((stagingUsedString.environments as Record<string, unknown>).staging as Record<string, unknown>).used = "no";
    expect(parseReleasePolicy(stagingUsedString)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const validAlternate = cloneFixture();
    (validAlternate.owner_absence as Record<string, unknown>).alternate_approver = 900000001;
    expect(parseReleasePolicy(validAlternate).ok).toBe(true);

    for (const badAlt of [0, -5, 1.5, "900000001"]) {
      const d = cloneFixture();
      (d.owner_absence as Record<string, unknown>).alternate_approver = badAlt;
      expect(parseReleasePolicy(d)).toMatchObject({ ok: false, reason: "policy_invalid" });
    }

    const badApproversCases: unknown[] = [
      [],
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      [228839459, 228839459],
      [0],
      [-10],
      [12.5],
    ];
    for (const ids of badApproversCases) {
      const d = cloneFixture();
      (d.approval_channel as Record<string, unknown>).allowed_approver_user_ids = ids;
      expect(parseReleasePolicy(d)).toMatchObject({ ok: false, reason: "policy_invalid" });
    }

    const validTenApprovers = cloneFixture();
    (validTenApprovers.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ];
    expect(parseReleasePolicy(validTenApprovers).ok).toBe(true);

    const missingEffectiveDate = cloneFixture();
    delete missingEffectiveDate.effective_date;
    expect(parseReleasePolicy(missingEffectiveDate)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const badEffectiveDate = cloneFixture();
    badEffectiveDate.effective_date = "2026/12/05";
    expect(parseReleasePolicy(badEffectiveDate)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const missingConfirmedOn = cloneFixture();
    delete (missingConfirmedOn.owner_decision as Record<string, unknown>).confirmed_on;
    expect(parseReleasePolicy(missingConfirmedOn)).toMatchObject({ ok: false, reason: "policy_invalid" });

    const badConfirmedOn = cloneFixture();
    (badConfirmedOn.owner_decision as Record<string, unknown>).confirmed_on = "05-12-2026";
    expect(parseReleasePolicy(badConfirmedOn)).toMatchObject({ ok: false, reason: "policy_invalid" });
  });
});

describe("parseReleasePolicy: pinned safety literals (v1.0.4)", () => {
  const weakenings: Array<[string, (d: Record<string, unknown>) => void]> = [
    ["policy_id='other-policy'", (d) => { d.policy_id = "other-policy"; }],
    ["owner_decision.sev1_sev2_requires_separate_owner_approval=false", (d) => { (d as PolicyDraft).owner_decision.sev1_sev2_requires_separate_owner_approval = false; }],
    ["defaults.fail_closed=false", (d) => { (d as PolicyDraft).defaults.fail_closed = false; }],
    ["defaults.production_deploy_by_agents=true", (d) => { (d as PolicyDraft).defaults.production_deploy_by_agents = true; }],
    ["defaults.bypass_branch_protection=true", (d) => { (d as PolicyDraft).defaults.bypass_branch_protection = true; }],
    ["defaults.approval_is_bound_to_exact_artifact=false", (d) => { (d as PolicyDraft).defaults.approval_is_bound_to_exact_artifact = false; }],
    ["release_train.require_owner_approval_before_production=false", (d) => { (d as PolicyDraft).release_train.require_owner_approval_before_production = false; }],
    ["release_train.allow_unapproved_items=true", (d) => { (d as PolicyDraft).release_train.allow_unapproved_items = true; }],
    ["emergency_hotfix.require_separate_owner_approval_before_production=false", (d) => { (d as PolicyDraft).emergency_hotfix.require_separate_owner_approval_before_production = false; }],
    ["emergency_hotfix.auto_approve=true", (d) => { (d as PolicyDraft).emergency_hotfix.auto_approve = true; }],
    ["emergency_hotfix.approval_reuse_from_release_train=true", (d) => { (d as PolicyDraft).emergency_hotfix.approval_reuse_from_release_train = true; }],
    ["high_risk_changes.require_separate_owner_approval=false", (d) => { (d as PolicyDraft).high_risk_changes.require_separate_owner_approval = false; }],
    ["approval_channel.kind='gui'", (d) => { (d as PolicyDraft).approval_channel.kind = "gui"; }],
    ["approval_channel.command_must_be_exact=false", (d) => { (d as PolicyDraft).approval_channel.command_must_be_exact = false; }],
    ["approval_channel.edited_comment_is_invalid=false", (d) => { (d as PolicyDraft).approval_channel.edited_comment_is_invalid = false; }],
    ["approval_channel.approver_identity='github_username'", (d) => { (d as PolicyDraft).approval_channel.approver_identity = "github_username"; }],
    ["approval_channel.bot_or_app_comments_are_invalid=false", (d) => { (d as PolicyDraft).approval_channel.bot_or_app_comments_are_invalid = false; }],
    ["approval_channel.gui_records_decisions=true", (d) => { (d as PolicyDraft).approval_channel.gui_records_decisions = true; }],
    ["approval_channel.chat_or_notification_is_approval=true", (d) => { (d as PolicyDraft).approval_channel.chat_or_notification_is_approval = true; }],
    ["approval_record.reject_on_manifest_change=false", (d) => { (d as PolicyDraft).approval_record.reject_on_manifest_change = false; }],
    ["approval_record.reject_on_target_sha_change=false", (d) => { (d as PolicyDraft).approval_record.reject_on_target_sha_change = false; }],
    ["approval_record.reject_on_pipeline_run_change=false", (d) => { (d as PolicyDraft).approval_record.reject_on_pipeline_run_change = false; }],
    ["approval_record.reject_on_expiry=false", (d) => { (d as PolicyDraft).approval_record.reject_on_expiry = false; }],
    ["approval_record.production_approval_before_deploy=false", (d) => { (d as PolicyDraft).approval_record.production_approval_before_deploy = false; }],
    ["github_controls.require_code_ci_checks=false", (d) => { (d as PolicyDraft).github_controls.require_code_ci_checks = false; }],
    ["github_controls.do_not_treat_bot_review_as_human_approval=false", (d) => { (d as PolicyDraft).github_controls.do_not_treat_bot_review_as_human_approval = false; }],
    ["github_controls.no_self_approval_by_ai=false", (d) => { (d as PolicyDraft).github_controls.no_self_approval_by_ai = false; }],
    ["audit.append_only=false", (d) => { (d as PolicyDraft).audit.append_only = false; }],
    ["audit.notification_required_before_automated_verification=false", (d) => { (d as PolicyDraft).audit.notification_required_before_automated_verification = false; }],
  ];

  it.each(weakenings)(
    "rejects weakened literal %s with policy_invalid",
    (_label, mutate) => {
      const draft = cloneFixture();
      mutate(draft);
      const res = parseReleasePolicy(draft);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("policy_invalid");
    },
  );
});

describe("evaluateReleaseGates (v1.0.4)", () => {
  const allTrainGatesTrue = {
    pull_request_checks_passed: true,
    claude_review_status_passed: true,
    ci_passed_on_target_sha: true,
    deploy_dry_run_passed: true,
    pre_deploy_backup_taken: true,
    release_manifest_generated: true,
    rollback_plan_ready: true,
    owner_approval_valid: true,
  };

  it("evaluates all 8 v1.0.4 release_train gates without staging_verified and with no execution time blocker", () => {
    const policy = parseValidPolicy();
    const eligible = evaluateReleaseGates(policy, "release_train", allTrainGatesTrue);
    expect(eligible.eligible).toBe(true);
    expect(eligible.policyVersion).toBe("1.0.4");
    expect(eligible.blockers).toEqual([]);
    expect(eligible.gates).toHaveLength(8);
    expect(eligible.gates.some((g) => g.gate === "staging_verified")).toBe(false);

    const { deploy_dry_run_passed: _omit, ...missingDryRun } = allTrainGatesTrue;
    void _omit;
    const missing = evaluateReleaseGates(policy, "release_train", missingDryRun);
    expect(missing.eligible).toBe(false);
    expect(missing.gates.find((g) => g.gate === "deploy_dry_run_passed")?.status).toBe("MISSING");

    const failed = evaluateReleaseGates(policy, "release_train", {
      ...allTrainGatesTrue,
      deploy_dry_run_passed: false,
    });
    expect(failed.eligible).toBe(false);
    expect(failed.gates.find((g) => g.gate === "deploy_dry_run_passed")?.status).toBe("FAIL");

    const withIgnoredStaging = evaluateReleaseGates(policy, "release_train", {
      ...allTrainGatesTrue,
      staging_verified: true,
    });
    expect(withIgnoredStaging.eligible).toBe(true);
    expect(withIgnoredStaging.ignoredEvidence).toEqual(["staging_verified"]);
  });

  it("blocks release_train with train_execution_time_unset when getTrainWindows returns null (legacy 1.0.2 null execution_time_local)", () => {
    const nullTime102 = structuredClone(
      RELEASE_POLICY_V1_0_2_FIXTURE,
    ) as unknown as Record<string, unknown>;
    (nullTime102.release_train as Record<string, unknown>).execution_time_local = null;
    const parsed102 = parseReleasePolicy(nullTime102, { allowedVersions: ["1.0.2"] });
    expect(parsed102.ok).toBe(true);
    if (!parsed102.ok) throw new Error("expected valid 1.0.2 policy");
    const blocked = evaluateReleaseGates(parsed102.policy, "release_train", allTrainGatesTrue);
    expect(blocked.eligible).toBe(false);
    expect(blocked.blockers).toContain("train_execution_time_unset");
    expect(blocked.gates.every((g) => g.status === "PASS")).toBe(true);
  });

  it("reads required_gates dynamically from policy rather than hard-coding", () => {
    const customPolicy = parseValidPolicy((d) => {
      const rt = d.release_train as Record<string, unknown>;
      rt.required_gates = (rt.required_gates as string[]).filter(
        (g) => g !== "deploy_dry_run_passed",
      );
    });

    const { deploy_dry_run_passed: _omit, ...sevenGates } = allTrainGatesTrue;
    void _omit;
    const res = evaluateReleaseGates(customPolicy, "release_train", sevenGates);
    expect(res.eligible).toBe(true);
    expect(res.gates).toHaveLength(7);
    expect(res.gates.some((g) => g.gate === "deploy_dry_run_passed")).toBe(false);
  });

  it("evaluates emergency_hotfix with all 7 gates (including pre_deploy_backup_taken)", () => {
    const policy = parseValidPolicy();
    const res = evaluateReleaseGates(policy, "emergency_hotfix", {
      incident_id_recorded: true,
      severity_justified: true,
      targeted_fix_reviewed: true,
      minimum_safety_tests_passed: true,
      pre_deploy_backup_taken: true,
      rollback_plan_ready: true,
      owner_approval_valid: true,
    });
    expect(res.eligible).toBe(true);
    expect(res.blockers).toEqual([]);
    expect(res.gates).toHaveLength(7);
  });

  it("is never eligible when the release kind is disabled in policy", () => {
    const trainOff = parseValidPolicy((d) => {
      (d as PolicyDraft).release_train.enabled = false;
    });
    const train = evaluateReleaseGates(trainOff, "release_train", allTrainGatesTrue);
    expect(train.eligible).toBe(false);
    expect(train.blockers).toContain("release_kind_disabled");

    const hotfixOff = parseValidPolicy((d) => {
      (d as PolicyDraft).emergency_hotfix.enabled = false;
    });
    const hotfix = evaluateReleaseGates(hotfixOff, "emergency_hotfix", {
      incident_id_recorded: true,
      severity_justified: true,
      targeted_fix_reviewed: true,
      minimum_safety_tests_passed: true,
      pre_deploy_backup_taken: true,
      rollback_plan_ready: true,
      owner_approval_valid: true,
    });
    expect(hotfix.eligible).toBe(false);
    expect(hotfix.blockers).toContain("release_kind_disabled");
  });
});

describe("evaluatePostDeployGates (v1.0.4)", () => {
  it("evaluates release_train.post_deploy_gates and fails when uat_signed_off is missing or false", () => {
    const policy = parseValidPolicy();

    const ok = evaluatePostDeployGates(policy, {
      production_healthcheck_passed: true,
      uat_signed_off: true,
    });
    expect(ok.passed).toBe(true);
    expect(ok.policyVersion).toBe("1.0.4");
    expect(ok.blockers).toEqual([]);
    expect(ok.gates).toHaveLength(2);

    const missingUat = evaluatePostDeployGates(policy, {
      production_healthcheck_passed: true,
    });
    expect(missingUat.passed).toBe(false);
    expect(missingUat.gates.find((g) => g.gate === "uat_signed_off")?.status).toBe("MISSING");

    const failedUat = evaluatePostDeployGates(policy, {
      production_healthcheck_passed: true,
      uat_signed_off: false,
    });
    expect(failedUat.passed).toBe(false);
    expect(failedUat.gates.find((g) => g.gate === "uat_signed_off")?.status).toBe("FAIL");

    const trainOff = parseValidPolicy((d) => {
      (d as PolicyDraft).release_train.enabled = false;
    });
    const disabled = evaluatePostDeployGates(trainOff, {
      production_healthcheck_passed: true,
      uat_signed_off: true,
    });
    expect(disabled.passed).toBe(false);
    expect(disabled.blockers).toContain("release_kind_disabled");
  });
});

describe("classifyHighRiskTriggers (v1.0.4)", () => {
  it("classifies the 8 known triggers including payment_or_billing and multi_tenant_isolation, and fails closed on unknown triggers", () => {
    const policy = parseValidPolicy();

    expect(
      classifyHighRiskTriggers(policy, ["payment_or_billing", "multi_tenant_isolation"]),
    ).toEqual({
      known: ["payment_or_billing", "multi_tenant_isolation"],
      unknown: [],
      requiresSeparateOwnerApproval: true,
    });

    expect(classifyHighRiskTriggers(policy, ["unknown_new_trigger"])).toEqual({
      known: [],
      unknown: ["unknown_new_trigger"],
      requiresSeparateOwnerApproval: true,
    });

    expect(classifyHighRiskTriggers(policy, [])).toEqual({
      known: [],
      unknown: [],
      requiresSeparateOwnerApproval: false,
    });

    const relaxedFlagPolicy = {
      ...policy,
      high_risk_changes: { ...policy.high_risk_changes, require_separate_owner_approval: false },
    } as unknown as ReleasePolicyV1_0_4;
    expect(classifyHighRiskTriggers(relaxedFlagPolicy, ["unknown_new_trigger"])).toEqual({
      known: [],
      unknown: ["unknown_new_trigger"],
      requiresSeparateOwnerApproval: true,
    });
  });
});

describe("parseReleasePolicyV1_0_3 & getTrainWindows (P6-03B / P6-01c)", () => {
  function clonePolicy103(): Record<string, unknown> {
    return structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as Record<string, unknown>;
  }

  it("parses the 1.0.3 fixture (early_deploy_tolerance_minutes=15) and defaults tolerance to 0 when omitted", () => {
    const active = clonePolicy103();
    const res = parseReleasePolicyV1_0_3(active);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe("1.0.3");
      expect(res.policy.release_train.execution_windows_local).toEqual(["09:00", "17:00"]);
      expect(res.policy.release_train.max_batches_per_project_per_day).toBe(2);
      expect(res.policy.release_train.batch_strategy).toBe("one_manifest_per_project_per_window");
      expect(res.policy.release_train.early_deploy_tolerance_minutes).toBe(15);
      expect(res.policy.approval_channel.release_manifest_digest).toBe("json_canonical_sha256");
      expect(res.policy.approval_channel.manifest_registered_before_approval).toBe(true);
      expect(res.policy.audit.notification_channels).toEqual(["email"]);
      expect(res.policy.audit.notification_required_before_automated_verification).toBe(true);
      expect(getTrainWindows(res.policy)).toEqual(["09:00", "17:00"]);
    }

    const withoutTol = clonePolicy103();
    delete (withoutTol.release_train as Record<string, unknown>).early_deploy_tolerance_minutes;
    const resTol = parseReleasePolicyV1_0_3(withoutTol);
    expect(resTol.ok).toBe(true);
    if (resTol.ok) {
      expect(resTol.policy.release_train.early_deploy_tolerance_minutes).toBe(0);
    }

    const singleWindow = clonePolicy103();
    (singleWindow.release_train as Record<string, unknown>).execution_windows_local = ["14:00"];
    (singleWindow.release_train as Record<string, unknown>).max_batches_per_project_per_day = 1;
    expect(parseReleasePolicyV1_0_3(singleWindow).ok).toBe(true);
  });

  it("getTrainWindows handles legacy 1.0.2 (including null) and effective 1.0.3 uniformly", () => {
    const r102 = parseReleasePolicy(RELEASE_POLICY_V1_0_2_FIXTURE, { allowedVersions: ["1.0.2"] });
    expect(r102.ok).toBe(true);
    if (r102.ok) {
      expect(getTrainWindows(r102.policy as ReleasePolicyV1_0_2)).toEqual(["14:00"]);
    }

    const p102NullDraft = structuredClone(
      RELEASE_POLICY_V1_0_2_FIXTURE,
    ) as unknown as Record<string, unknown>;
    (p102NullDraft.release_train as Record<string, unknown>).execution_time_local = null;
    const r102Null = parseReleasePolicy(p102NullDraft, { allowedVersions: ["1.0.2"] });
    expect(r102Null.ok).toBe(true);
    if (r102Null.ok) {
      expect(getTrainWindows(r102Null.policy as ReleasePolicyV1_0_2)).toBeNull();
    }

    const r103 = parseReleasePolicyV1_0_3(clonePolicy103());
    expect(r103.ok).toBe(true);
    if (r103.ok) {
      expect(getTrainWindows(r103.policy as ReleasePolicyV1_0_3)).toEqual(["09:00", "17:00"]);
    }
  });

  it("rejects invalid 1.0.3 variants fail-closed (>= 10 rejection cases)", () => {
    const rejections: Array<[string, (d: Record<string, unknown>) => void]> = [
      [
        "1. missing execution_windows_local",
        (d) => {
          delete (d.release_train as Record<string, unknown>).execution_windows_local;
        },
      ],
      [
        "2. empty execution_windows_local",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = [];
        },
      ],
      [
        "3. duplicate windows",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = ["09:00", "09:00"];
        },
      ],
      [
        "4. descending windows (not ascending)",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = ["14:00", "09:00"];
        },
      ],
      [
        "5. malformed HH:MM format",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = ["9:00", "25:00"];
        },
      ],
      [
        "6. 3 windows exceeds max 2",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = [
            "09:00",
            "12:00",
            "14:00",
          ];
        },
      ],
      [
        "7. includes legacy execution_time_local",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_time_local = "14:00";
        },
      ],
      [
        "8. wrong batch_strategy",
        (d) => {
          (d.release_train as Record<string, unknown>).batch_strategy =
            "one_manifest_per_project_per_day";
        },
      ],
      [
        "9. max_batches_per_project_per_day mismatches window count",
        (d) => {
          (d.release_train as Record<string, unknown>).max_batches_per_project_per_day = 1;
        },
      ],
      [
        "10. early_deploy_tolerance_minutes > 15",
        (d) => {
          (d.release_train as Record<string, unknown>).early_deploy_tolerance_minutes = 16;
        },
      ],
      [
        "11. early_deploy_tolerance_minutes < 0",
        (d) => {
          (d.release_train as Record<string, unknown>).early_deploy_tolerance_minutes = -1;
        },
      ],
      [
        "12. unknown notification_channels",
        (d) => {
          (d.audit as Record<string, unknown>).notification_channels = ["slack"];
        },
      ],
      [
        "13. empty notification_channels",
        (d) => {
          (d.audit as Record<string, unknown>).notification_channels = [];
        },
      ],
      [
        "14. wrong approval_channel.release_manifest_digest",
        (d) => {
          (d.approval_channel as Record<string, unknown>).release_manifest_digest = "md_sha256";
        },
      ],
      [
        "15. manifest_registered_before_approval=false",
        (d) => {
          (d.approval_channel as Record<string, unknown>).manifest_registered_before_approval = false;
        },
      ],
    ];

    for (const [label, mutate] of rejections) {
      const draft = clonePolicy103();
      mutate(draft);
      const res = parseReleasePolicyV1_0_3(draft);
      expect(res.ok, label).toBe(false);
      if (!res.ok) {
        expect(res.reason, label).toBe("policy_invalid");
      }
    }

    const unknownVer = clonePolicy103();
    unknownVer.policy_version = "1.0.4";
    expect(parseReleasePolicyV1_0_3(unknownVer)).toMatchObject({
      ok: false,
      reason: "policy_version_unsupported",
    });

    expect(parseReleasePolicy(clonePolicy103())).toMatchObject({
      ok: false,
      reason: "policy_version_unsupported",
    });
  });
});

describe("ReleasePolicyV1_0_4Schema & resolveProjectTrainConfig (MO-14B)", () => {
  const TODAY_UTC_FOR_VN_DEC_28 = new Date("2026-12-28T06:00:00.000Z"); // 2026-12-28 13:00 +07

  function clonePolicy104(): Record<string, unknown> {
    return structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, unknown>;
  }

  function makeOverride(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      org_slug: "org-alpha",
      project_slug: "proj-alpha",
      max_batches_per_project_per_day: 1,
      windows: ["09:00"],
      reason: "Pilot once daily",
      approved_by: 228839459,
      expires_on: "2027-01-31",
      ...overrides,
    };
  }

  it("parses v1.0.4 fixture (default empty overrides) and valid per-project overrides", () => {
    const base = clonePolicy104();
    const resDefault = parseReleasePolicy(base);
    expect(resDefault.ok).toBe(true);
    if (resDefault.ok) {
      expect(resDefault.version).toBe("1.0.4");
      expect(getTrainWindows(resDefault.policy)).toEqual(["09:00", "17:00"]);
    }

    const omittedOverrides = clonePolicy104();
    delete (omittedOverrides.release_train as Record<string, unknown>).project_overrides;
    const resOmitted = parseReleasePolicyV1_0_4(omittedOverrides);
    expect(resOmitted.ok).toBe(true);
    if (resOmitted.ok) {
      expect(resOmitted.policy.release_train.project_overrides).toEqual([]);
    }

    const withOverrides = clonePolicy104();
    (withOverrides.release_train as Record<string, unknown>).project_overrides = [
      makeOverride({ org_slug: "org-alpha", project_slug: "shared-app", windows: ["09:00"] }),
      makeOverride({
        org_slug: "org-beta",
        project_slug: "shared-app",
        max_batches_per_project_per_day: 2,
        windows: ["09:00", "17:00"],
      }),
      makeOverride({
        org_slug: "org-alpha",
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
      }),
    ];

    const resOverrides = parseReleasePolicyV1_0_4(withOverrides, { now: TODAY_UTC_FOR_VN_DEC_28 });
    expect(resOverrides.ok).toBe(true);
  });

  it("rejects every invalid project_overrides rule with policy_invalid (never skipping bad entries)", () => {
    const baseValid = makeOverride({ org_slug: "org-good", project_slug: "proj-good" });
    const rejections: Array<[string, (d: Record<string, unknown>) => void]> = [
      [
        "missing org_slug",
        (d) => {
          const entry = makeOverride();
          delete entry.org_slug;
          (d.release_train as Record<string, unknown>).project_overrides = [baseValid, entry];
        },
      ],
      [
        "missing project_slug",
        (d) => {
          const entry = makeOverride();
          delete entry.project_slug;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "missing max_batches_per_project_per_day",
        (d) => {
          const entry = makeOverride();
          delete entry.max_batches_per_project_per_day;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "missing windows",
        (d) => {
          const entry = makeOverride();
          delete entry.windows;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "missing reason",
        (d) => {
          const entry = makeOverride();
          delete entry.reason;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "missing approved_by",
        (d) => {
          const entry = makeOverride();
          delete entry.approved_by;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "missing expires_on",
        (d) => {
          const entry = makeOverride();
          delete entry.expires_on;
          (d.release_train as Record<string, unknown>).project_overrides = [entry];
        },
      ],
      [
        "extra unknown key in override entry",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ extra_key: true }),
          ];
        },
      ],
      [
        "invalid org_slug",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ org_slug: "Invalid_Org" }),
          ];
        },
      ],
      [
        "invalid project_slug (too short)",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ project_slug: "a" }),
          ];
        },
      ],
      [
        "max < 0",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: -1, windows: [] }),
          ];
        },
      ],
      [
        "max exceeds global max_batches_per_project_per_day (global=1, override=2)",
        (d) => {
          (d.release_train as Record<string, unknown>).execution_windows_local = ["09:00"];
          (d.release_train as Record<string, unknown>).max_batches_per_project_per_day = 1;
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 2, windows: ["09:00", "17:00"] }),
          ];
        },
      ],
      [
        "max=0 with non-empty windows",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 0, windows: ["09:00"] }),
          ];
        },
      ],
      [
        "max=1 with empty windows",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 1, windows: [] }),
          ];
        },
      ],
      [
        "max !== windows.length (max=1, windows=2)",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 1, windows: ["09:00", "17:00"] }),
          ];
        },
      ],
      [
        "window not in global execution_windows_local",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ windows: ["14:00"] }),
          ];
        },
      ],
      [
        "windows descending order",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 2, windows: ["17:00", "09:00"] }),
          ];
        },
      ],
      [
        "duplicate windows",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ max_batches_per_project_per_day: 2, windows: ["09:00", "09:00"] }),
          ];
        },
      ],
      [
        "whitespace-only reason",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ reason: "   " }),
          ];
        },
      ],
      [
        "duplicate (org_slug, project_slug)",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ windows: ["09:00"] }),
            makeOverride({ windows: ["17:00"] }),
          ];
        },
      ],
      [
        "approved_by not in allowed_approver_user_ids",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ approved_by: 999999999 }),
          ];
        },
      ],
      [
        "expires_on invalid calendar date 2026-02-30",
        (d) => {
          (d.release_train as Record<string, unknown>).project_overrides = [
            makeOverride({ expires_on: "2026-02-30" }),
          ];
        },
      ],
      [
        "invalid policy timezone",
        (d) => {
          d.timezone = "Not/A_Zone";
        },
      ],
      [
        "weakened defaults.fail_closed=false",
        (d) => {
          (d.defaults as Record<string, unknown>).fail_closed = false;
        },
      ],
    ];

    for (const [label, mutate] of rejections) {
      const draft = clonePolicy104();
      mutate(draft);
      const res = parseReleasePolicyV1_0_4(draft, { now: TODAY_UTC_FOR_VN_DEC_28 });
      expect(res.ok, label).toBe(false);
      if (!res.ok) {
        expect(res.reason, label).toBe("policy_invalid");
      }
    }
  });

  it("enforces the 90-day expires_on cap relative to today in policy.timezone (never Date.now)", () => {
    // 2026-12-28 + 90 days = 2027-03-28 (Dec: 3, Jan: 31, Feb: 28, Mar: 28 -> 90 days)
    const at90Days = clonePolicy104();
    (at90Days.release_train as Record<string, unknown>).project_overrides = [
      makeOverride({ expires_on: "2027-03-28" }),
    ];
    expect(parseReleasePolicyV1_0_4(at90Days, { now: TODAY_UTC_FOR_VN_DEC_28 }).ok).toBe(true);

    // 91 days -> policy_invalid at load and evaluation time
    const at91Days = clonePolicy104();
    (at91Days.release_train as Record<string, unknown>).project_overrides = [
      makeOverride({ expires_on: "2027-03-29" }),
    ];
    expect(parseReleasePolicyV1_0_4(at91Days, { now: TODAY_UTC_FOR_VN_DEC_28 })).toMatchObject({
      ok: false,
      reason: "policy_invalid",
    });

    const parsedWithoutNow = parseReleasePolicyV1_0_4(at91Days);
    expect(parsedWithoutNow.ok).toBe(true);
    if (parsedWithoutNow.ok) {
      // Even for another project, an invalid >90d override fails closed the entire policy
      expect(
        resolveProjectTrainConfig({
          policy: parsedWithoutNow.policy,
          orgSlug: "other-org",
          projectSlug: "other-proj",
          now: TODAY_UTC_FOR_VN_DEC_28,
        }),
      ).toEqual({ ok: false, reason: "policy_invalid" });
    }

    // Timezone boundary: 2026-12-28T17:30:00Z is 2026-12-29 00:30 +07 -> 2027-03-29 is now 90 days!
    const vnNextDay = new Date("2026-12-28T17:30:00.000Z");
    expect(parseReleasePolicyV1_0_4(at91Days, { now: vnNextDay }).ok).toBe(true);
  });

  it("resolveProjectTrainConfig handles expiry boundary, freeze, unoverridden projects, org isolation, and missing context", () => {
    const draft = clonePolicy104();
    (draft.release_train as Record<string, unknown>).project_overrides = [
      makeOverride({
        org_slug: "org-alpha",
        project_slug: "proj-expiring",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        expires_on: "2026-12-28",
      }),
      makeOverride({
        org_slug: "org-alpha",
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        expires_on: "2027-01-31",
      }),
    ];
    const parsed = parseReleasePolicyV1_0_4(draft, { now: TODAY_UTC_FOR_VN_DEC_28 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("expected valid 1.0.4 policy");
    const policy104: ReleasePolicyV1_0_4 = parsed.policy;

    // Missing project context -> fail closed
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "",
        projectSlug: "proj-expiring",
        now: TODAY_UTC_FOR_VN_DEC_28,
      }),
    ).toEqual({ ok: false, reason: "project_context_missing" });
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "org-alpha",
        projectSlug: "Invalid_Slug",
        now: TODAY_UTC_FOR_VN_DEC_28,
      }),
    ).toEqual({ ok: false, reason: "project_context_missing" });

    // expires_on == today_local -> ok
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "org-alpha",
        projectSlug: "proj-expiring",
        now: new Date("2026-12-28T16:59:59.999Z"), // 23:59:59.999 +07 on 2026-12-28
      }),
    ).toMatchObject({
      ok: true,
      maxBatchesPerProjectPerDay: 1,
      windows: ["09:00"],
      globalWindows: ["09:00", "17:00"],
    });

    // today_local == expires_on + 1 day -> project_override_expired
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "org-alpha",
        projectSlug: "proj-expiring",
        now: new Date("2026-12-28T17:00:00.000Z"), // 00:00:00 +07 on 2026-12-29
      }),
    ).toEqual({ ok: false, reason: "project_override_expired" });

    // max = 0 -> project_train_frozen
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "org-alpha",
        projectSlug: "proj-frozen",
        now: TODAY_UTC_FOR_VN_DEC_28,
      }),
    ).toEqual({ ok: false, reason: "project_train_frozen" });

    // Different org with same project_slug does NOT match org-alpha override -> uses global config
    expect(
      resolveProjectTrainConfig({
        policy: policy104,
        orgSlug: "org-beta",
        projectSlug: "proj-frozen",
        now: TODAY_UTC_FOR_VN_DEC_28,
      }),
    ).toEqual({
      ok: true,
      policyVersion: "1.0.4",
      maxBatchesPerProjectPerDay: 2,
      windows: ["09:00", "17:00"],
      globalMaxBatchesPerProjectPerDay: 2,
      globalWindows: ["09:00", "17:00"],
      override: null,
    });
  });
});
