import { describe, expect, it } from "vitest";
import {
  evaluateGoNoGo,
  GoNoGoInputSchema,
  NON_WAIVABLE_REASONS,
  WAIVABLE_REASONS,
  type GoNoGoCiRun,
  type GoNoGoInput,
} from "./release-go-no-go";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "./release-manifest";

const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const API_REF = `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`;
const WRONG_DIGEST = `sha256:${"f".repeat(64)}`;
const CI_RUN_ID = "47959664816";
const BUILD_RUN_ID = "47959664803";
const DECIDER_ID = 900000001;

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "aidevteam",
    release_version: "0.4.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [
      { name: "api", ref: API_REF },
      { name: "web", ref: WEB_REF },
    ],
    pipeline_runs: [
      { workflow: "ci", run_id: CI_RUN_ID },
      { workflow: "build-image", run_id: BUILD_RUN_ID },
    ],
    pull_requests: [170, 177],
    migrations: ["0041_support_tickets"],
    rollback_plan: "Rollback to previous digest and restore DB backup if needed.",
    policy_version: "1.0.2",
    ...overrides,
  };
}

function makeCiRuns(overrides?: Partial<Record<"ci" | "build-image", Partial<GoNoGoCiRun>>>): GoNoGoCiRun[] {
  return [
    {
      workflow: "ci",
      run_id: CI_RUN_ID,
      head_sha: TARGET_SHA,
      conclusion: "success",
      ...overrides?.ci,
    },
    {
      workflow: "build-image",
      run_id: BUILD_RUN_ID,
      head_sha: TARGET_SHA,
      conclusion: "success",
      ...overrides?.["build-image"],
    },
  ];
}

function makeInput(overrides: Partial<GoNoGoInput> = {}): GoNoGoInput {
  const manifest = overrides.manifest ?? makeManifest();
  const digest = computeReleaseManifestDigest(manifest);
  return {
    manifest,
    manifest_digest_claimed: digest,
    registered_digest: digest,
    ci: makeCiRuns(),
    evidence: {
      rollback_plan_present: true,
      backup_plan_present: true,
      migrations_additive: true,
      high_risk_triggers: [],
      high_risk_acknowledged: false,
    },
    exceptions: [],
    train: {
      date: "2026-12-08",
      window: "14:00",
    },
    ...overrides,
  };
}

describe("evaluateGoNoGo (P10-05A)", () => {
  it("1. returns GO with requiresHuman: true when all checks pass for release_train", () => {
    const result = evaluateGoNoGo(makeInput());
    expect(result).toEqual({
      verdict: "GO",
      reasons: [],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("2. returns GO for emergency_hotfix when train is null", () => {
    const manifest = makeManifest({
      kind: "emergency_hotfix",
      incident_id: "INC-20261208-001",
    });
    const result = evaluateGoNoGo(makeInput({ manifest, train: null }));
    expect(result).toEqual({
      verdict: "GO",
      reasons: [],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("3. returns NO_GO with digest_mismatch when claimed digest differs from computed digest", () => {
    const result = evaluateGoNoGo(makeInput({ manifest_digest_claimed: WRONG_DIGEST }));
    expect(result.verdict).toBe("NO_GO");
    expect(result.reasons).toContain("digest_mismatch");
    expect(result.requiresHuman).toBe(true);
  });

  it("4. returns NO_GO with manifest_not_registered when registered_digest is null", () => {
    const result = evaluateGoNoGo(makeInput({ registered_digest: null }));
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["manifest_not_registered"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("5. returns NO_GO with registered_digest_mismatch when registered_digest differs from computed digest", () => {
    const result = evaluateGoNoGo(makeInput({ registered_digest: WRONG_DIGEST }));
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["registered_digest_mismatch"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("6. returns NO_GO with ci_missing:ci when required ci workflow is absent", () => {
    const ciOnlyBuild = makeCiRuns().filter((r) => r.workflow !== "ci");
    const result = evaluateGoNoGo(makeInput({ ci: ciOnlyBuild }));
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["ci_missing:ci"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("7. returns NO_GO with ci_missing:build-image when build-image workflow is absent", () => {
    const ciOnlyCi = makeCiRuns().filter((r) => r.workflow !== "build-image");
    const result = evaluateGoNoGo(makeInput({ ci: ciOnlyCi }));
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["ci_missing:build-image"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("8. returns NO_GO with ci_not_success:<name> when workflow conclusion is failure or cancelled", () => {
    const failedCi = evaluateGoNoGo(
      makeInput({ ci: makeCiRuns({ ci: { conclusion: "failure" } }) }),
    );
    expect(failedCi.verdict).toBe("NO_GO");
    expect(failedCi.reasons).toEqual(["ci_not_success:ci"]);

    const cancelledBuild = evaluateGoNoGo(
      makeInput({ ci: makeCiRuns({ "build-image": { conclusion: "cancelled" } }) }),
    );
    expect(cancelledBuild.verdict).toBe("NO_GO");
    expect(cancelledBuild.reasons).toEqual(["ci_not_success:build-image"]);
  });

  it("9. returns NO_GO when CI workflow conclusion is pending", () => {
    const result = evaluateGoNoGo(
      makeInput({ ci: makeCiRuns({ ci: { conclusion: "pending" } }) }),
    );
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["ci_not_success:ci"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("10. returns NO_GO with ci_sha_mismatch:<name> when head_sha differs from manifest.target_sha", () => {
    const result = evaluateGoNoGo(
      makeInput({
        ci: makeCiRuns({
          ci: { head_sha: OTHER_SHA },
          "build-image": { head_sha: OTHER_SHA },
        }),
      }),
    );
    expect(result.verdict).toBe("NO_GO");
    expect(result.reasons).toEqual(["ci_sha_mismatch:build-image", "ci_sha_mismatch:ci"]);
  });

  it("11. returns NO_GO with ci_run_mismatch:<name> when run_id differs from manifest.pipeline_runs", () => {
    const result = evaluateGoNoGo(
      makeInput({
        ci: makeCiRuns({
          ci: { run_id: "99999999999" },
          "build-image": { run_id: "88888888888" },
        }),
      }),
    );
    expect(result.verdict).toBe("NO_GO");
    expect(result.reasons).toEqual(["ci_run_mismatch:build-image", "ci_run_mismatch:ci"]);
  });

  it("12. allows GO when manifest.pipeline_runs only records ci and both ci and build-image pass", () => {
    const manifest = makeManifest({
      pipeline_runs: [{ workflow: "ci", run_id: CI_RUN_ID }],
    });
    const result = evaluateGoNoGo(makeInput({ manifest }));
    expect(result.verdict).toBe("GO");
    expect(result.reasons).toEqual([]);
  });

  it("13. returns NO_GO with rollback_plan_missing when rollback_plan_present is false", () => {
    const input = makeInput();
    input.evidence.rollback_plan_present = false;
    const result = evaluateGoNoGo(input);
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["rollback_plan_missing"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("14. returns NO_GO with backup_plan_missing when backup_plan_present is false", () => {
    const input = makeInput();
    input.evidence.backup_plan_present = false;
    const result = evaluateGoNoGo(input);
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["backup_plan_missing"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("15. returns NO_GO with migrations_unknown when migrations_additive is null", () => {
    const input = makeInput();
    input.evidence.migrations_additive = null;
    const result = evaluateGoNoGo(input);
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["migrations_unknown"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("16. returns NO_GO with migrations_not_additive when migrations_additive is false", () => {
    const input = makeInput();
    input.evidence.migrations_additive = false;
    const result = evaluateGoNoGo(input);
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["migrations_not_additive"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("17. returns NO_GO with high_risk_not_acknowledged only when triggers exist and unacknowledged", () => {
    const unacked = makeInput();
    unacked.evidence.high_risk_triggers = ["auth_or_authorization"];
    unacked.evidence.high_risk_acknowledged = false;
    expect(evaluateGoNoGo(unacked)).toEqual({
      verdict: "NO_GO",
      reasons: ["high_risk_not_acknowledged"],
      exceptions_applied: [],
      requiresHuman: true,
    });

    const acked = makeInput();
    acked.evidence.high_risk_triggers = ["auth_or_authorization"];
    acked.evidence.high_risk_acknowledged = true;
    expect(evaluateGoNoGo(acked)).toEqual({
      verdict: "GO",
      reasons: [],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("18. returns NO_GO with train_missing when manifest.kind is release_train and train is null", () => {
    const result = evaluateGoNoGo(makeInput({ train: null }));
    expect(result).toEqual({
      verdict: "NO_GO",
      reasons: ["train_missing"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("19. valid exception with D-YYYY-MM-DD-NN waives migrations_unknown", () => {
    const input = makeInput({
      exceptions: [
        {
          id: "migrations_unknown",
          description: "Verified additive-only migration manually by Test User 01.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-01",
        },
      ],
    });
    input.evidence.migrations_additive = null;
    const result = evaluateGoNoGo(input);
    expect(result).toEqual({
      verdict: "GO",
      reasons: [],
      exceptions_applied: ["migrations_unknown"],
      requiresHuman: true,
    });
  });

  it("20. valid exception waives backup_plan_missing, and targeted id only waives matching waivable reason", () => {
    const inputBackup = makeInput({
      exceptions: [
        {
          id: "backup_plan_missing",
          description: "Backup snapshot verified prior to maintenance window.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-02",
        },
      ],
    });
    inputBackup.evidence.backup_plan_present = false;
    expect(evaluateGoNoGo(inputBackup)).toEqual({
      verdict: "GO",
      reasons: [],
      exceptions_applied: ["backup_plan_missing"],
      requiresHuman: true,
    });

    const inputScoped = makeInput({
      exceptions: [
        {
          id: "migrations_unknown",
          description: "Waives migrations_unknown only, not backup plan.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-03",
        },
      ],
    });
    inputScoped.evidence.migrations_additive = null;
    inputScoped.evidence.backup_plan_present = false;
    expect(evaluateGoNoGo(inputScoped)).toEqual({
      verdict: "NO_GO",
      reasons: ["backup_plan_missing"],
      exceptions_applied: ["migrations_unknown"],
      requiresHuman: true,
    });
  });

  it("20b. free-form exception id waives nothing; one exception waives one reason (D-2026-12-09-05)", () => {
    const input = makeInput({
      exceptions: [
        {
          id: "EX-FREE",
          description: "Free-form exception that names no reason code.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-09-05",
        },
      ],
    });
    input.evidence.migrations_additive = null;
    input.evidence.backup_plan_present = false;
    expect(evaluateGoNoGo(input)).toEqual({
      verdict: "NO_GO",
      reasons: ["backup_plan_missing", "migrations_unknown"],
      exceptions_applied: [],
      requiresHuman: true,
    });
  });

  it("21. exception with malformed decision_ref is not counted", () => {
    const badRefs = [
      "D-2026-12-8-01",
      "D-2026-12-08",
      "DEC-2026-12-08-01",
      "D-2026-12-08-1",
      "D-2026-12-08-001",
      "D-2026-12-08-01-extra",
    ];
    for (const badRef of badRefs) {
      const input = makeInput({
        exceptions: [
          {
            id: "EX-BAD",
            description: "Attempted waiver with invalid decision reference format.",
            decided_by_github_user_id: DECIDER_ID,
            decision_ref: badRef,
          },
        ],
      });
      input.evidence.migrations_additive = null;
      const result = evaluateGoNoGo(input);
      expect(result).toEqual({
        verdict: "NO_GO",
        reasons: ["migrations_unknown"],
        exceptions_applied: [],
        requiresHuman: true,
      });
    }
  });

  it("22. valid exceptions NEVER waive digest, CI, registered, rollback, non-additive, high-risk, or train reasons", () => {
    for (const reason of WAIVABLE_REASONS) {
      expect(NON_WAIVABLE_REASONS).not.toContain(reason);
    }

    const input = makeInput({
      manifest_digest_claimed: WRONG_DIGEST,
      registered_digest: null,
      ci: makeCiRuns({
        ci: { conclusion: "failure", head_sha: OTHER_SHA, run_id: "999" },
      }).filter((r) => r.workflow !== "build-image"),
      train: null,
      exceptions: [
        {
          id: "digest_mismatch",
          description: "Cannot waive non-waivable digest mismatch.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-01",
        },
        {
          id: "EX-ALL",
          description: "Generic exception still cannot waive non-waivable checks.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-02",
        },
      ],
    });
    input.evidence.rollback_plan_present = false;
    input.evidence.migrations_additive = false;
    input.evidence.high_risk_triggers = ["multi_tenant_isolation"];
    input.evidence.high_risk_acknowledged = false;

    const result = evaluateGoNoGo(input);
    expect(result.verdict).toBe("NO_GO");
    expect(result.requiresHuman).toBe(true);
    expect(result.exceptions_applied).toEqual([]);
    expect(result.reasons).toEqual([
      "ci_missing:build-image",
      "ci_not_success:ci",
      "ci_run_mismatch:ci",
      "ci_sha_mismatch:ci",
      "digest_mismatch",
      "high_risk_not_acknowledged",
      "manifest_not_registered",
      "migrations_not_additive",
      "rollback_plan_missing",
      "train_missing",
    ]);
  });

  it("23. produces deterministic sorted output regardless of CI or exception ordering", () => {
    const inputA = makeInput({
      ci: makeCiRuns({
        ci: { conclusion: "failure", head_sha: OTHER_SHA },
        "build-image": { conclusion: "pending", run_id: "777" },
      }),
      train: null,
      exceptions: [
        {
          id: "migrations_unknown",
          description: "Second exception description at least ten chars.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-02",
        },
        {
          id: "backup_plan_missing",
          description: "First exception description at least ten chars.",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-01",
        },
      ],
    });
    inputA.evidence.migrations_additive = null;
    inputA.evidence.backup_plan_present = false;

    const inputB = makeInput({
      ci: [...inputA.ci].reverse(),
      train: null,
      exceptions: [...inputA.exceptions].reverse(),
    });
    inputB.evidence.migrations_additive = null;
    inputB.evidence.backup_plan_present = false;

    const resA = evaluateGoNoGo(inputA);
    const resB = evaluateGoNoGo(inputB);
    expect(resA).toEqual(resB);
    expect(resA.reasons).toEqual([...resA.reasons].sort());
    expect(resA.exceptions_applied).toEqual(["backup_plan_missing", "migrations_unknown"]);
  });

  it("24. rejects null bytes (\\u0000) across string fields and fails closed with requiresHuman: true", () => {
    const cases: unknown[] = [
      (() => {
        const i = makeInput();
        return { ...i, manifest: { ...i.manifest, rollback_plan: "ok\u0000bad" } };
      })(),
      (() => {
        const i = makeInput();
        return {
          ...i,
          ci: [{ workflow: "ci\u0000", run_id: CI_RUN_ID, head_sha: TARGET_SHA, conclusion: "success" }],
        };
      })(),
      (() => {
        const i = makeInput();
        i.evidence.high_risk_triggers = ["auth\u0000"];
        return i;
      })(),
      makeInput({
        exceptions: [
          {
            id: "EX\u00001",
            description: "Valid length description here.",
            decided_by_github_user_id: DECIDER_ID,
            decision_ref: "D-2026-12-08-01",
          },
        ],
      }),
      makeInput({
        exceptions: [
          {
            id: "EX-1",
            description: "Contains null\u0000byte inside text.",
            decided_by_github_user_id: DECIDER_ID,
            decision_ref: "D-2026-12-08-01",
          },
        ],
      }),
      makeInput({
        exceptions: [
          {
            id: "EX-1",
            description: "Valid length description here.",
            decided_by_github_user_id: DECIDER_ID,
            decision_ref: "D-2026-12-08-01\u0000",
          },
        ],
      }),
    ];

    for (const payload of cases) {
      expect(GoNoGoInputSchema.safeParse(payload).success).toBe(false);
      const res = evaluateGoNoGo(payload);
      expect(res.verdict).toBe("NO_GO");
      expect(res.reasons).toEqual(["input_invalid"]);
      expect(res.requiresHuman).toBe(true);
    }
  });

  it("25. enforces strict Zod schemas, SHA 40 lowercase hex, sha256:+64 hex digest, train format, and bounds", () => {
    const extraRoot = { ...makeInput(), extra_field: true };
    const extraEvidence = {
      ...makeInput(),
      evidence: { ...makeInput().evidence, extra: 1 },
    };
    const upperSha = makeInput({
      ci: makeCiRuns({ ci: { head_sha: TARGET_SHA.toUpperCase() } }),
    });
    const shortSha = makeInput({
      ci: makeCiRuns({ ci: { head_sha: TARGET_SHA.slice(0, 39) } }),
    });
    const badDigest = makeInput({
      manifest_digest_claimed: `sha256:${"A".repeat(64)}`,
    });
    const badRegisteredDigest = makeInput({
      registered_digest: "md5:1234",
    });
    const shortDescription = makeInput({
      exceptions: [
        {
          id: "EX-1",
          description: "too short",
          decided_by_github_user_id: DECIDER_ID,
          decision_ref: "D-2026-12-08-01",
        },
      ],
    });
    const badTrainWindow = makeInput({
      train: { date: "2026-12-08", window: "24:00" },
    });
    const badTrainDate = makeInput({
      train: { date: "2026-02-30", window: "14:00" },
    });
    const duplicateCi = makeInput({
      ci: [
        { workflow: "ci", run_id: CI_RUN_ID, head_sha: TARGET_SHA, conclusion: "failure" },
        { workflow: "ci", run_id: CI_RUN_ID, head_sha: TARGET_SHA, conclusion: "success" },
      ],
    });

    for (const invalid of [
      extraRoot,
      extraEvidence,
      upperSha,
      shortSha,
      badDigest,
      badRegisteredDigest,
      shortDescription,
      badTrainWindow,
      badTrainDate,
      duplicateCi,
    ]) {
      expect(GoNoGoInputSchema.safeParse(invalid).success).toBe(false);
      const res = evaluateGoNoGo(invalid);
      expect(res.verdict).toBe("NO_GO");
      expect(res.reasons).toEqual(["input_invalid"]);
      expect(res.requiresHuman).toBe(true);
    }
  });
});
