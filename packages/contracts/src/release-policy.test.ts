import { describe, expect, it } from "vitest";
import {
  classifyHighRiskTriggers,
  evaluateReleaseGates,
  parseReleasePolicy,
  SUPPORTED_POLICY_VERSIONS,
  type ReleasePolicyV1_0_1,
} from "./release-policy";
import { RELEASE_POLICY_V1_0_1_FIXTURE } from "./release-policy.fixture";

type PolicyDraft = Record<
  | "owner_decision"
  | "defaults"
  | "release_train"
  | "emergency_hotfix"
  | "high_risk_changes"
  | "approval_record"
  | "github_controls"
  | "audit",
  Record<string, unknown>
>;

function cloneFixture(): Record<string, unknown> {
  return structuredClone(RELEASE_POLICY_V1_0_1_FIXTURE) as unknown as Record<string, unknown>;
}

function parseValidPolicy(mutator?: (draft: Record<string, unknown>) => void): ReleasePolicyV1_0_1 {
  const draft = cloneFixture();
  mutator?.(draft);
  const res = parseReleasePolicy(draft);
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(`Expected valid policy, got ${res.reason}`);
  return res.policy;
}

describe("parseReleasePolicy", () => {
  it("1. accepts the v1.0.1 fixture and returns ok with version 1.0.1", () => {
    expect(SUPPORTED_POLICY_VERSIONS).toEqual(["1.0.1"]);
    const res = parseReleasePolicy(cloneFixture());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.version).toBe("1.0.1");
      expect(res.policy).toEqual(RELEASE_POLICY_V1_0_1_FIXTURE);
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
    numericVersion.policy_version = 101;
    const r2 = parseReleasePolicy(numericVersion);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("policy_version_missing");
  });

  it.each(["1.0.2", "2.0.0", "1.0.1 "])(
    "4. returns policy_version_unsupported for version %j",
    (version) => {
      const draft = cloneFixture();
      draft.policy_version = version;
      const res = parseReleasePolicy(draft);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("policy_version_unsupported");
    },
  );

  it("5. rejects unknown keys at root and nested objects (release_train) with policy_invalid", () => {
    const rootExtra = cloneFixture();
    rootExtra.extra_key = "unexpected";
    const r1 = parseReleasePolicy(rootExtra);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("policy_invalid");

    const nestedExtra = cloneFixture();
    (nestedExtra.release_train as Record<string, unknown>).extra_nested = true;
    const r2 = parseReleasePolicy(nestedExtra);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("policy_invalid");
  });

  it("6. rejects weakened safety defaults with policy_invalid", () => {
    const failOpen = cloneFixture();
    (failOpen.defaults as Record<string, unknown>).fail_closed = false;
    const r1 = parseReleasePolicy(failOpen);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("policy_invalid");

    const agentDeploy = cloneFixture();
    (agentDeploy.defaults as Record<string, unknown>).production_deploy_by_agents = true;
    const r2 = parseReleasePolicy(agentDeploy);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.reason).toBe("policy_invalid");

    const bypassBranch = cloneFixture();
    (bypassBranch.defaults as Record<string, unknown>).bypass_branch_protection = true;
    const r3 = parseReleasePolicy(bypassBranch);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toBe("policy_invalid");

    const wrongPolicyId = cloneFixture();
    wrongPolicyId.policy_id = "other-policy";
    const r4 = parseReleasePolicy(wrongPolicyId);
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.reason).toBe("policy_invalid");
  });

  it("7. validates release_train.execution_time_local format and ttl_minutes", () => {
    const invalidTime = cloneFixture();
    (invalidTime.release_train as Record<string, unknown>).execution_time_local = "25:00";
    const r1 = parseReleasePolicy(invalidTime);
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.reason).toBe("policy_invalid");

    const validTime = cloneFixture();
    (validTime.release_train as Record<string, unknown>).execution_time_local = "14:00";
    const r2 = parseReleasePolicy(validTime);
    expect(r2.ok).toBe(true);

    const invalidTtl = cloneFixture();
    (invalidTtl.approval_record as Record<string, unknown>).ttl_minutes = 0;
    const r3 = parseReleasePolicy(invalidTtl);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.reason).toBe("policy_invalid");
  });
});

describe("parseReleasePolicy: pinned safety rules", () => {
  const weakenings: Array<[string, (d: PolicyDraft) => void]> = [
    ["owner_decision.sev1_sev2_requires_separate_owner_approval=false", (d) => { d.owner_decision.sev1_sev2_requires_separate_owner_approval = false; }],
    ["defaults.approval_is_bound_to_exact_artifact=false", (d) => { d.defaults.approval_is_bound_to_exact_artifact = false; }],
    ["release_train.require_owner_approval_before_production=false", (d) => { d.release_train.require_owner_approval_before_production = false; }],
    ["release_train.allow_unapproved_items=true", (d) => { d.release_train.allow_unapproved_items = true; }],
    ["emergency_hotfix.require_separate_owner_approval_before_production=false", (d) => { d.emergency_hotfix.require_separate_owner_approval_before_production = false; }],
    ["emergency_hotfix.auto_approve=true", (d) => { d.emergency_hotfix.auto_approve = true; }],
    ["emergency_hotfix.approval_reuse_from_release_train=true", (d) => { d.emergency_hotfix.approval_reuse_from_release_train = true; }],
    ["high_risk_changes.require_separate_owner_approval=false", (d) => { d.high_risk_changes.require_separate_owner_approval = false; }],
    ["approval_record.reject_on_manifest_change=false", (d) => { d.approval_record.reject_on_manifest_change = false; }],
    ["approval_record.reject_on_target_sha_change=false", (d) => { d.approval_record.reject_on_target_sha_change = false; }],
    ["approval_record.reject_on_expiry=false", (d) => { d.approval_record.reject_on_expiry = false; }],
    ["github_controls.require_code_ci_checks=false", (d) => { d.github_controls.require_code_ci_checks = false; }],
    ["github_controls.do_not_treat_bot_review_as_human_approval=false", (d) => { d.github_controls.do_not_treat_bot_review_as_human_approval = false; }],
    ["github_controls.no_self_approval_by_ai=false", (d) => { d.github_controls.no_self_approval_by_ai = false; }],
    ["audit.append_only=false", (d) => { d.audit.append_only = false; }],
  ];

  for (const [label, mutate] of weakenings) {
    it(`rejects weakened rule ${label} with policy_invalid`, () => {
      const draft = cloneFixture() as PolicyDraft;
      mutate(draft);
      const res = parseReleasePolicy(draft);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe("policy_invalid");
    });
  }
});

describe("evaluateReleaseGates", () => {
  const allTrainGatesTrue = {
    pull_request_checks_passed: true,
    claude_review_status_passed: true,
    staging_verified: true,
    uat_signed_off: true,
    release_manifest_generated: true,
    rollback_plan_ready: true,
    owner_approval_valid: true,
  };

  it("8. evaluates release_train gates and blocks when execution_time_local is null", () => {
    const nullTimePolicy = parseValidPolicy((d) => {
      (d.release_train as Record<string, unknown>).execution_time_local = null;
    });
    const blocked = evaluateReleaseGates(nullTimePolicy, "release_train", allTrainGatesTrue);
    expect(blocked.eligible).toBe(false);
    expect(blocked.blockers).toContain("train_execution_time_unset");
    expect(blocked.policyVersion).toBe("1.0.1");
    expect(blocked.gates.every((g) => g.status === "PASS")).toBe(true);

    const scheduledPolicy = parseValidPolicy((d) => {
      (d.release_train as Record<string, unknown>).execution_time_local = "14:00";
    });
    const eligible = evaluateReleaseGates(scheduledPolicy, "release_train", allTrainGatesTrue);
    expect(eligible.eligible).toBe(true);
    expect(eligible.blockers).toEqual([]);
    expect(eligible.ignoredEvidence).toEqual([]);

    const oneFail = evaluateReleaseGates(scheduledPolicy, "release_train", {
      ...allTrainGatesTrue,
      staging_verified: false,
    });
    expect(oneFail.eligible).toBe(false);
    expect(oneFail.gates.find((g) => g.gate === "staging_verified")?.status).toBe("FAIL");

    const { staging_verified: _omit, ...missingEvidence } = allTrainGatesTrue;
    void _omit;
    const oneMissing = evaluateReleaseGates(scheduledPolicy, "release_train", missingEvidence);
    expect(oneMissing.eligible).toBe(false);
    expect(oneMissing.gates.find((g) => g.gate === "staging_verified")?.status).toBe("MISSING");

    const withExtra = evaluateReleaseGates(scheduledPolicy, "release_train", {
      ...allTrainGatesTrue,
      bypass: true,
    });
    expect(withExtra.eligible).toBe(true);
    expect(withExtra.ignoredEvidence).toEqual(["bypass"]);
  });

  it("9. reads required_gates dynamically from policy rather than hard-coding", () => {
    const customPolicy = parseValidPolicy((d) => {
      const rt = d.release_train as Record<string, unknown>;
      rt.execution_time_local = "14:00";
      rt.required_gates = (rt.required_gates as string[]).filter((g) => g !== "staging_verified");
    });

    const { staging_verified: _omit, ...sixGates } = allTrainGatesTrue;
    void _omit;
    const res = evaluateReleaseGates(customPolicy, "release_train", sixGates);
    expect(res.eligible).toBe(true);
    expect(res.gates.some((g) => g.gate === "staging_verified")).toBe(false);
    expect(res.gates).toHaveLength(6);
  });

  it("10. evaluates emergency_hotfix with all 6 gates true and no train execution time blocker", () => {
    const policy = parseValidPolicy();
    const res = evaluateReleaseGates(policy, "emergency_hotfix", {
      incident_id_recorded: true,
      severity_justified: true,
      targeted_fix_reviewed: true,
      minimum_safety_tests_passed: true,
      rollback_plan_ready: true,
      owner_approval_valid: true,
    });
    expect(res.eligible).toBe(true);
    expect(res.blockers).toEqual([]);
    expect(res.gates).toHaveLength(6);
  });
});

describe("evaluateReleaseGates: disabled release kinds", () => {
  it("is never eligible when the release kind is disabled in policy", () => {
    const trainOff = parseValidPolicy((raw) => {
      const d = raw as PolicyDraft;
      d.release_train.enabled = false;
      d.release_train.execution_time_local = "14:00";
    });
    const train = evaluateReleaseGates(trainOff, "release_train", {
      pull_request_checks_passed: true,
      claude_review_status_passed: true,
      staging_verified: true,
      uat_signed_off: true,
      release_manifest_generated: true,
      rollback_plan_ready: true,
      owner_approval_valid: true,
    });
    expect(train.eligible).toBe(false);
    expect(train.blockers).toContain("release_kind_disabled");

    const hotfixOff = parseValidPolicy((raw) => {
      const d = raw as PolicyDraft;
      d.emergency_hotfix.enabled = false;
    });
    const hotfix = evaluateReleaseGates(hotfixOff, "emergency_hotfix", {
      incident_id_recorded: true,
      severity_justified: true,
      targeted_fix_reviewed: true,
      minimum_safety_tests_passed: true,
      rollback_plan_ready: true,
      owner_approval_valid: true,
    });
    expect(hotfix.eligible).toBe(false);
    expect(hotfix.blockers).toContain("release_kind_disabled");
  });
});

describe("classifyHighRiskTriggers", () => {
  it("11. classifies known, unknown (fail closed), and empty trigger lists", () => {
    const policy = parseValidPolicy();

    expect(classifyHighRiskTriggers(policy, ["auth_or_authorization"])).toEqual({
      known: ["auth_or_authorization"],
      unknown: [],
      requiresSeparateOwnerApproval: true,
    });

    expect(classifyHighRiskTriggers(policy, ["payment_or_billing"])).toEqual({
      known: [],
      unknown: ["payment_or_billing"],
      requiresSeparateOwnerApproval: true,
    });

    expect(classifyHighRiskTriggers(policy, [])).toEqual({
      known: [],
      unknown: [],
      requiresSeparateOwnerApproval: false,
    });

    // The parser rejects this flag being false (pinned rule), so build the object directly to
    // prove the classifier itself still fails closed on unknown triggers.
    const valid = parseValidPolicy();
    const relaxedFlagPolicy = {
      ...valid,
      high_risk_changes: { ...valid.high_risk_changes, require_separate_owner_approval: false },
    } as unknown as ReleasePolicyV1_0_1;
    expect(classifyHighRiskTriggers(relaxedFlagPolicy, ["payment_or_billing"])).toEqual({
      known: [],
      unknown: ["payment_or_billing"],
      requiresSeparateOwnerApproval: true,
    });
  });
});
