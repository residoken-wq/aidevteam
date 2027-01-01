import { describe, expect, it } from "vitest";
import {
  evaluateDeployGate,
  type DeployGateTrainState,
  type DeployGateHotfixState,
  type EvaluateDeployGateInput,
} from "./deploy-gate";
import type { ApprovalReceiptRow } from "./release-eligibility";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "./release-manifest";
import type { ReleasePolicyV1_0_4 } from "./release-policy";
import {
  RELEASE_POLICY_V1_0_4_FIXTURE,
} from "./release-policy.fixture";

const APPROVER_ID = 900000001;
const PROJECT_ID = "00000000-0000-4000-8000-000000000101";
const MANIFEST_ID = "00000000-0000-4000-8000-000000000201";
const OTHER_MANIFEST_ID = "00000000-0000-4000-8000-000000000202";
const RECEIPT_ID = "00000000-0000-4000-8000-000000000301";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234568";
const PIPELINE_RUN_ID = "47461651176";
const OTHER_RUN_ID = "47461651177";
const API_REF = `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`;
const OTHER_WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"c".repeat(64)}`;

const DECIDED_AT = new Date("2026-12-06T06:00:00.000Z"); // 13:00 Asia/Ho_Chi_Minh on 2026-12-06
const NOW = new Date("2026-12-06T06:30:00.000Z"); // 13:30 Asia/Ho_Chi_Minh on 2026-12-06
const TODAY_TRAIN_DATE = "2026-12-06";
const YESTERDAY_TRAIN_DATE = "2026-12-05";

function makePolicy(overrides?: {
  ttl_minutes?: number | null;
  train_enabled?: boolean;
  execution_windows_local?: string[];
  early_deploy_tolerance_minutes?: number;
}): ReleasePolicyV1_0_4 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4;
  const mutable = cloned as unknown as {
    owner_decision: { github_owner_user_id: number; github_owner_username: string };
    approval_channel: { allowed_approver_user_ids: number[] };
    approval_record: { ttl_minutes: number | null };
    release_train: {
      enabled: boolean;
      execution_windows_local: string[];
      max_batches_per_project_per_day: number;
      early_deploy_tolerance_minutes: number;
    };
  };
  mutable.owner_decision.github_owner_user_id = APPROVER_ID;
  mutable.owner_decision.github_owner_username = "test-user-01";
  mutable.approval_channel.allowed_approver_user_ids = [APPROVER_ID];
  if (overrides && "ttl_minutes" in overrides) {
    mutable.approval_record.ttl_minutes = overrides.ttl_minutes ?? null;
  }
  if (overrides?.train_enabled !== undefined) {
    mutable.release_train.enabled = overrides.train_enabled;
  }
  if (overrides?.execution_windows_local !== undefined) {
    mutable.release_train.execution_windows_local = overrides.execution_windows_local;
    mutable.release_train.max_batches_per_project_per_day = overrides.execution_windows_local.length;
  }
  if (overrides?.early_deploy_tolerance_minutes !== undefined) {
    mutable.release_train.early_deploy_tolerance_minutes = overrides.early_deploy_tolerance_minutes;
  }
  return cloned;
}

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
      { workflow: "ci", run_id: PIPELINE_RUN_ID },
      { workflow: "build-image", run_id: "47461651999" },
    ],
    pull_requests: [120],
    migrations: [],
    rollback_plan: "Rollback to previous digest.",
    policy_version: "1.0.4",
    ...overrides,
  };
}

const BASE_MANIFEST = makeManifest();
const BASE_DIGEST = computeReleaseManifestDigest(BASE_MANIFEST);

function makeReceipt(overrides: Partial<ApprovalReceiptRow> = {}): ApprovalReceiptRow {
  return {
    id: RECEIPT_ID,
    project_id: PROJECT_ID,
    manifest_id: MANIFEST_ID,
    environment: "production",
    decision: "approved",
    target_sha: TARGET_SHA,
    release_manifest_digest: BASE_DIGEST,
    pipeline_run_id: PIPELINE_RUN_ID,
    approver_github_user_id: APPROVER_ID,
    decided_at: DECIDED_AT,
    ...overrides,
  };
}

function makeTrain(overrides: Partial<DeployGateTrainState> = {}): DeployGateTrainState {
  return {
    trainDate: TODAY_TRAIN_DATE,
    trainWindow: "09:00",
    state: "manifest_attached",
    manifestId: MANIFEST_ID,
    ...overrides,
  };
}

function makeHotfix(overrides: Partial<DeployGateHotfixState> = {}): DeployGateHotfixState {
  return {
    state: "AWAITING_SEPARATE_OWNER_APPROVAL",
    manifestId: MANIFEST_ID,
    ...overrides,
  };
}

function makeInput(overrides: Partial<EvaluateDeployGateInput> = {}): EvaluateDeployGateInput {
  return {
    policy: makePolicy(),
    manifest: BASE_MANIFEST,
    storedDigest: BASE_DIGEST,
    request: {
      orgSlug: "org-test",
      projectId: PROJECT_ID,
      manifestDigest: BASE_DIGEST,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      images: [
        { name: "api", ref: API_REF },
        { name: "web", ref: WEB_REF },
      ],
    },
    receipts: [makeReceipt()],
    receiptChecks: { deployedReceiptIds: [], allowlistedApproverIds: [APPROVER_ID] },
    train: makeTrain(),
    hotfix: null,
    manifestId: MANIFEST_ID,
    now: NOW,
    ...overrides,
  };
}

describe("evaluateDeployGate (P6-08)", () => {
  it("1. passes when all checks succeed and returns expiresAt per P6-09", () => {
    const policy = makePolicy({ ttl_minutes: 120 });
    const res = evaluateDeployGate(makeInput({ policy }));

    expect(res).toEqual({
      ok: true,
      receiptId: RECEIPT_ID,
      expiresAt: new Date(DECIDED_AT.getTime() + 120 * 60_000),
    });
  });

  it("1b. passes for emergency_hotfix when hotfix is in AWAITING_SEPARATE_OWNER_APPROVAL with matching manifestId", () => {
    const hfManifest = makeManifest({
      kind: "emergency_hotfix",
      incident_id: "INC-20261206-001",
    });
    const hfDigest = computeReleaseManifestDigest(hfManifest);
    const res = evaluateDeployGate(
      makeInput({
        manifest: hfManifest,
        storedDigest: hfDigest,
        request: {
          projectId: PROJECT_ID,
          manifestDigest: hfDigest,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
        receipts: [makeReceipt({ release_manifest_digest: hfDigest })],
        train: null,
        hotfix: makeHotfix(),
      }),
    );

    expect(res).toEqual({
      ok: true,
      receiptId: RECEIPT_ID,
      expiresAt: new Date(DECIDED_AT.getTime() + 120 * 60_000),
    });
  });

  it("2. rejects with target_sha_mismatch when request targetSha differs by 1 char", () => {
    const res = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: OTHER_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
      }),
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reasons).toContain("target_sha_mismatch");
    }
  });

  it("3a. rejects with image_mismatch when web image ref differs", () => {
    const res = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: OTHER_WEB_REF },
          ],
        },
      }),
    );

    expect(res).toEqual({ ok: false, reasons: ["image_mismatch"] });
  });

  it("3b. rejects with image_mismatch when web image is missing from request", () => {
    const res = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [{ name: "api", ref: API_REF }],
        },
      }),
    );

    expect(res).toEqual({ ok: false, reasons: ["image_mismatch"] });
  });

  it("3c. rejects with image_mismatch when request contains an extra image or duplicate name", () => {
    const extraRes = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
            { name: "worker", ref: API_REF },
          ],
        },
      }),
    );
    expect(extraRes).toEqual({ ok: false, reasons: ["image_mismatch"] });

    const dupRes = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "api", ref: API_REF },
          ],
        },
      }),
    );
    expect(dupRes).toEqual({ ok: false, reasons: ["image_mismatch"] });
  });

  it("4. rejects with pipeline_run_not_in_manifest when request run is not in manifest", () => {
    const res = evaluateDeployGate(
      makeInput({
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: OTHER_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
      }),
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reasons).toContain("pipeline_run_not_in_manifest");
    }
  });

  it("5. rejects with digest_mismatch when storedDigest differs from recomputed digest", () => {
    const res = evaluateDeployGate(
      makeInput({
        storedDigest: `sha256:${"f".repeat(64)}`,
      }),
    );

    expect(res).toEqual({ ok: false, reasons: ["digest_mismatch"] });
  });

  it("6. rejects release_train when train is unattached, attached to another manifest, or from yesterday", () => {
    const unattached = evaluateDeployGate(
      makeInput({
        train: makeTrain({ state: "open", manifestId: null }),
      }),
    );
    expect(unattached).toEqual({ ok: false, reasons: ["train_manifest_mismatch"] });

    const otherManifest = evaluateDeployGate(
      makeInput({
        train: makeTrain({ state: "manifest_attached", manifestId: OTHER_MANIFEST_ID }),
      }),
    );
    expect(otherManifest).toEqual({ ok: false, reasons: ["train_manifest_mismatch"] });

    const yesterday = evaluateDeployGate(
      makeInput({
        train: makeTrain({ trainDate: YESTERDAY_TRAIN_DATE }),
      }),
    );
    expect(yesterday).toEqual({ ok: false, reasons: ["train_missing"] });

    const missing = evaluateDeployGate(
      makeInput({
        train: null,
      }),
    );
    expect(missing).toEqual({ ok: false, reasons: ["train_missing"] });
  });

  it("7. rejects emergency_hotfix with hotfix_not_ready when not in AWAITING_SEPARATE_OWNER_APPROVAL or manifestId differs", () => {
    const hfManifest = makeManifest({
      kind: "emergency_hotfix",
      incident_id: "INC-20261206-001",
    });
    const hfDigest = computeReleaseManifestDigest(hfManifest);
    const baseHf = makeInput({
      manifest: hfManifest,
      storedDigest: hfDigest,
      request: {
        projectId: PROJECT_ID,
        manifestDigest: hfDigest,
        targetSha: TARGET_SHA,
        pipelineRunId: PIPELINE_RUN_ID,
        images: [
          { name: "api", ref: API_REF },
          { name: "web", ref: WEB_REF },
        ],
      },
      receipts: [makeReceipt({ release_manifest_digest: hfDigest })],
      train: null,
    });

    const wrongState = evaluateDeployGate({
      ...baseHf,
      hotfix: makeHotfix({ state: "SECURITY_QA_REVIEW" }),
    });
    expect(wrongState).toEqual({ ok: false, reasons: ["hotfix_not_ready"] });

    const wrongManifest = evaluateDeployGate({
      ...baseHf,
      hotfix: makeHotfix({ manifestId: OTHER_MANIFEST_ID }),
    });
    expect(wrongManifest).toEqual({ ok: false, reasons: ["hotfix_not_ready"] });

    const nullHotfix = evaluateDeployGate({
      ...baseHf,
      hotfix: null,
    });
    expect(nullHotfix).toEqual({ ok: false, reasons: ["hotfix_not_ready"] });
  });

  it("8. prefixes P6-09 approval failure reasons with approval:", () => {
    const noApproval = evaluateDeployGate(makeInput({ receipts: [] }));
    expect(noApproval).toEqual({ ok: false, reasons: ["approval:no_approval"] });

    const expired = evaluateDeployGate(
      makeInput({
        now: new Date(DECIDED_AT.getTime() + 120 * 60_000),
      }),
    );
    expect(expired).toEqual({ ok: false, reasons: ["approval:approval_expired"] });
  });

  it("9. aggregates all failure reasons in deterministic sorted order", () => {
    const res = evaluateDeployGate(
      makeInput({
        manifest: makeManifest({ policy_version: "1.0.1" }),
        storedDigest: `sha256:${"e".repeat(64)}`,
        request: {
          orgSlug: "org-test",
          projectId: PROJECT_ID,
          manifestDigest: BASE_DIGEST,
          targetSha: OTHER_SHA,
          pipelineRunId: OTHER_RUN_ID,
          images: [{ name: "api", ref: API_REF }],
        },
        receipts: [],
        train: makeTrain({ state: "open", manifestId: null }),
      }),
    );

    expect(res).toEqual({
      ok: false,
      reasons: [
        "approval:policy_version_mismatch",
        "digest_mismatch",
        "image_mismatch",
        "pipeline_run_not_in_manifest",
        "policy_version_mismatch",
        "target_sha_mismatch",
        "train_manifest_mismatch",
      ],
    });
  });

  it("10. enforces [window - early_deploy_tolerance_minutes, ...) for 1.0.4 train windows", () => {
    const policy104 = makePolicy({ early_deploy_tolerance_minutes: 15 });

    // At 08:44 +07 (01:44Z) for 09:00 window (tolerance 15m -> 08:45): too early
    const tooEarly = evaluateDeployGate(
      makeInput({
        policy: policy104,
        train: makeTrain({ trainWindow: "09:00" }),
        receipts: [makeReceipt({ decided_at: new Date("2026-12-06T01:00:00.000Z") })],
        now: new Date("2026-12-06T01:44:59.999Z"),
      }),
    );
    expect(tooEarly.ok).toBe(false);
    if (!tooEarly.ok) {
      expect(tooEarly.reasons).toContain("deploy_before_train_window");
    }

    // At 08:45 +07 (01:45Z) for 09:00 window: inside tolerance window -> passes
    const atBoundary = evaluateDeployGate(
      makeInput({
        policy: policy104,
        train: makeTrain({ trainWindow: "09:00" }),
        receipts: [makeReceipt({ decided_at: new Date("2026-12-06T01:00:00.000Z") })],
        now: new Date("2026-12-06T01:45:00.000Z"),
      }),
    );
    expect(atBoundary.ok).toBe(true);

    // Legacy 1.0.2 and 1.0.3 manifests are rejected with policy_version_mismatch under effective 1.0.4 policy
    for (const legacyVer of ["1.0.2", "1.0.3"] as const) {
      const legacyManifest = makeManifest({ policy_version: legacyVer });
      const legacyDigest = computeReleaseManifestDigest(legacyManifest);
      const rejectedLegacy = evaluateDeployGate(
        makeInput({
          policy: policy104,
          manifest: legacyManifest,
          storedDigest: legacyDigest,
          request: {
            orgSlug: "org-test",
            projectId: PROJECT_ID,
            manifestDigest: legacyDigest,
            targetSha: TARGET_SHA,
            pipelineRunId: PIPELINE_RUN_ID,
            images: [
              { name: "api", ref: API_REF },
              { name: "web", ref: WEB_REF },
            ],
          },
          train: makeTrain({ trainWindow: "09:00" }),
          receipts: [
            makeReceipt({
              release_manifest_digest: legacyDigest,
              decided_at: new Date("2026-12-06T01:00:00.000Z"),
            }),
          ],
          now: new Date("2026-12-06T01:45:00.000Z"),
        }),
      );
      expect(rejectedLegacy.ok).toBe(false);
      if (!rejectedLegacy.ok) {
        expect(rejectedLegacy.reasons).toEqual([
          "approval:policy_version_mismatch",
          "policy_version_mismatch",
        ]);
      }
    }

    // Missing/unknown trainWindow on 1.0.4 train is rejected fail-closed
    const badWin = evaluateDeployGate(
      makeInput({
        policy: policy104,
        train: makeTrain({ trainWindow: "10:00" }),
        receipts: [makeReceipt({ decided_at: new Date("2026-12-06T01:00:00.000Z") })],
        now: new Date("2026-12-06T02:00:00.000Z"),
      }),
    );
    expect(badWin.ok).toBe(false);
    if (!badWin.ok) {
      expect(badWin.reasons).toContain("train_window_invalid");
    }
  });

  it("11. enforces v1.0.4 per-project train overrides, expiry, freeze, hotfix exemption, and no 1.0.3 grace period", () => {
    function makePolicy104(
      overrides: Array<{
        org_slug: string;
        project_slug: string;
        max_batches_per_project_per_day: number;
        windows: string[];
        reason: string;
        approved_by: number;
        expires_on: string;
      }>,
    ): ReleasePolicyV1_0_4 {
      const cloned = structuredClone(
        RELEASE_POLICY_V1_0_4_FIXTURE,
      ) as unknown as ReleasePolicyV1_0_4;
      const mutable = cloned as unknown as {
        owner_decision: { github_owner_user_id: number; github_owner_username: string };
        approval_channel: { allowed_approver_user_ids: number[] };
        release_train: { project_overrides: typeof overrides };
      };
      mutable.owner_decision.github_owner_user_id = APPROVER_ID;
      mutable.owner_decision.github_owner_username = "test-user-01";
      mutable.approval_channel.allowed_approver_user_ids = [APPROVER_ID];
      mutable.release_train.project_overrides = overrides;
      return cloned;
    }

    const m104 = makeManifest({ policy_version: "1.0.4" });
    const d104 = computeReleaseManifestDigest(m104);
    const gateNow = new Date("2026-12-28T02:30:00.000Z"); // 09:30 +07 on 2026-12-28
    const decidedAt = new Date("2026-12-28T02:00:00.000Z");

    const base104Input = (
      policy: ReleasePolicyV1_0_4,
      extra: Partial<EvaluateDeployGateInput> = {},
    ): EvaluateDeployGateInput => ({
      policy,
      manifest: m104,
      storedDigest: d104,
      request: {
        orgSlug: "org-alpha",
        projectId: PROJECT_ID,
        projectSlug: "aidevteam",
        manifestDigest: d104,
        targetSha: TARGET_SHA,
        pipelineRunId: PIPELINE_RUN_ID,
        images: [
          { name: "api", ref: API_REF },
          { name: "web", ref: WEB_REF },
        ],
      },
      receipts: [makeReceipt({ release_manifest_digest: d104, decided_at: decidedAt })],
      receiptChecks: { deployedReceiptIds: [], allowlistedApproverIds: [APPROVER_ID] },
      train: makeTrain({ trainDate: "2026-12-28", trainWindow: "09:00" }),
      hotfix: null,
      manifestId: MANIFEST_ID,
      now: gateNow,
      ...extra,
    });

    const policyWithOverride = makePolicy104([
      {
        org_slug: "org-alpha",
        project_slug: "aidevteam",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Pilot once daily",
        approved_by: APPROVER_ID,
        expires_on: "2026-12-28",
      },
    ]);

    // Passes on 09:00 when expires_on == today_local
    expect(evaluateDeployGate(base104Input(policyWithOverride)).ok).toBe(true);

    // Blocks 17:00 window excluded by project override -> train_window_invalid
    expect(
      evaluateDeployGate(
        base104Input(policyWithOverride, {
          train: makeTrain({ trainDate: "2026-12-28", trainWindow: "17:00" }),
        }),
      ),
    ).toEqual({ ok: false, reasons: ["train_window_invalid"] });

    // Missing orgSlug -> project_context_missing
    expect(
      evaluateDeployGate(
        base104Input(policyWithOverride, {
          request: {
            projectId: PROJECT_ID,
            manifestDigest: d104,
            targetSha: TARGET_SHA,
            pipelineRunId: PIPELINE_RUN_ID,
            images: [
              { name: "api", ref: API_REF },
              { name: "web", ref: WEB_REF },
            ],
          },
        }),
      ),
    ).toEqual({ ok: false, reasons: ["project_context_missing"] });

    // Expired override -> project_override_expired
    const expiredPolicy = makePolicy104([
      {
        org_slug: "org-alpha",
        project_slug: "aidevteam",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Expired",
        approved_by: APPROVER_ID,
        expires_on: "2026-12-27",
      },
    ]);
    expect(evaluateDeployGate(base104Input(expiredPolicy))).toEqual({
      ok: false,
      reasons: ["project_override_expired"],
    });

    // Frozen project -> project_train_frozen for release_train
    const frozenPolicy = makePolicy104([
      {
        org_slug: "org-alpha",
        project_slug: "aidevteam",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "Freeze",
        approved_by: APPROVER_ID,
        expires_on: "2027-01-15",
      },
    ]);
    expect(evaluateDeployGate(base104Input(frozenPolicy))).toEqual({
      ok: false,
      reasons: ["project_train_frozen"],
    });

    // Emergency hotfix is NOT affected by project_train_frozen (Q4)
    const hf104 = makeManifest({
      kind: "emergency_hotfix",
      incident_id: "INC-20261228-001",
      policy_version: "1.0.4",
    });
    const hf104Digest = computeReleaseManifestDigest(hf104);
    expect(
      evaluateDeployGate({
        policy: frozenPolicy,
        manifest: hf104,
        storedDigest: hf104Digest,
        request: {
          orgSlug: "org-alpha",
          projectId: PROJECT_ID,
          projectSlug: "aidevteam",
          manifestDigest: hf104Digest,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
        receipts: [makeReceipt({ release_manifest_digest: hf104Digest, decided_at: decidedAt })],
        receiptChecks: { deployedReceiptIds: [], allowlistedApproverIds: [APPROVER_ID] },
        train: null,
        hotfix: makeHotfix(),
        manifestId: MANIFEST_ID,
        now: gateNow,
      }).ok,
    ).toBe(true);

    // No grace period (Q6): 1.0.3 manifest rejected under 1.0.4 policy
    const legacy103 = makeManifest({ policy_version: "1.0.3" });
    const legacy103Digest = computeReleaseManifestDigest(legacy103);
    expect(
      evaluateDeployGate(
        base104Input(policyWithOverride, {
          manifest: legacy103,
          storedDigest: legacy103Digest,
          request: {
            orgSlug: "org-alpha",
            projectId: PROJECT_ID,
            projectSlug: "aidevteam",
            manifestDigest: legacy103Digest,
            targetSha: TARGET_SHA,
            pipelineRunId: PIPELINE_RUN_ID,
            images: [
              { name: "api", ref: API_REF },
              { name: "web", ref: WEB_REF },
            ],
          },
          receipts: [makeReceipt({ release_manifest_digest: legacy103Digest, decided_at: decidedAt })],
        }),
      ),
    ).toEqual({
      ok: false,
      reasons: ["approval:policy_version_mismatch", "policy_version_mismatch"],
    });
  });

  it("refuses a receipt already used for a completed deployment and a receipt whose approver left the allowlist (GATE-FIX-1)", () => {
    const allowlistedApproverIds = [APPROVER_ID];
    expect(
      evaluateDeployGate(
        makeInput({ receiptChecks: { deployedReceiptIds: [RECEIPT_ID], allowlistedApproverIds } }),
      ),
    ).toEqual({ ok: false, reasons: ["approval:receipt_already_deployed"] });
    expect(
      evaluateDeployGate(
        makeInput({ receiptChecks: { deployedReceiptIds: [], allowlistedApproverIds: [] } }),
      ),
    ).toEqual({ ok: false, reasons: ["approval:approver_not_in_allowlist"] });
  });
});
