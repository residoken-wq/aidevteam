import { describe, expect, it } from "vitest";
import {
  evaluateApprovalEligibility,
  type ApprovalReceiptRow,
  type EvaluateApprovalEligibilityInput,
} from "./release-eligibility";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "./release-manifest";
import type { ReleasePolicyV1_0_4 } from "./release-policy";
import { RELEASE_POLICY_V1_0_4_FIXTURE } from "./release-policy.fixture";

const APPROVER_ID = 900000001;
const OTHER_APPROVER_ID = 900000002;
const PROJECT_ID = "00000000-0000-4000-8000-000000000101";
const OTHER_PROJECT_ID = "00000000-0000-4000-8000-000000000102";
const MANIFEST_ID = "00000000-0000-4000-8000-000000000201";
const RECEIPT_ID_1 = "00000000-0000-4000-8000-000000000301";
const RECEIPT_ID_2 = "00000000-0000-4000-8000-000000000302";
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234568";
const PIPELINE_RUN_ID = "47461651176";
const OTHER_PIPELINE_RUN_ID = "47461651177";

function makePolicy(overrides?: {
  ttl_minutes?: number | null;
  allowed_approver_user_ids?: number[];
  require_owner_approval_before_production?: boolean;
  reject_on_manifest_change?: boolean;
  reject_on_target_sha_change?: boolean;
  reject_on_expiry?: boolean;
}): ReleasePolicyV1_0_4 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4;
  const mutable = cloned as unknown as {
    owner_decision: { github_owner_user_id: number; github_owner_username: string };
    approval_channel: { allowed_approver_user_ids: number[] };
    approval_record: {
      ttl_minutes: number | null;
      reject_on_manifest_change: boolean;
      reject_on_target_sha_change: boolean;
      reject_on_expiry: boolean;
    };
    release_train: { require_owner_approval_before_production: boolean };
  };
  mutable.owner_decision.github_owner_user_id = APPROVER_ID;
  mutable.owner_decision.github_owner_username = "test-user-01";
  mutable.approval_channel.allowed_approver_user_ids =
    overrides?.allowed_approver_user_ids ?? [APPROVER_ID];
  if (overrides && "ttl_minutes" in overrides) {
    mutable.approval_record.ttl_minutes = overrides.ttl_minutes ?? null;
  }
  if (overrides?.require_owner_approval_before_production !== undefined) {
    mutable.release_train.require_owner_approval_before_production =
      overrides.require_owner_approval_before_production;
  }
  if (overrides?.reject_on_manifest_change !== undefined) {
    mutable.approval_record.reject_on_manifest_change = overrides.reject_on_manifest_change;
  }
  if (overrides?.reject_on_target_sha_change !== undefined) {
    mutable.approval_record.reject_on_target_sha_change = overrides.reject_on_target_sha_change;
  }
  if (overrides?.reject_on_expiry !== undefined) {
    mutable.approval_record.reject_on_expiry = overrides.reject_on_expiry;
  }
  return cloned;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-alpha",
    release_version: "0.3.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: PIPELINE_RUN_ID }],
    pull_requests: [101],
    migrations: [],
    rollback_plan: "Roll back to previous digest.",
    policy_version: "1.0.4",
    ...overrides,
  };
}

const BASE_MANIFEST = makeManifest();
const BASE_DIGEST = computeReleaseManifestDigest(BASE_MANIFEST);
const OTHER_DIGEST = `sha256:${"f".repeat(64)}`;
const DECIDED_AT = new Date("2026-12-05T10:00:00.000Z");

function makeReceipt(overrides: Partial<ApprovalReceiptRow> = {}): ApprovalReceiptRow {
  return {
    id: RECEIPT_ID_1,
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

function makeInput(
  overrides: Partial<EvaluateApprovalEligibilityInput> = {},
): EvaluateApprovalEligibilityInput {
  return {
    policy: makePolicy(),
    manifest: BASE_MANIFEST,
    environment: "production",
    deployRequest: {
      targetSha: TARGET_SHA,
      manifestDigest: BASE_DIGEST,
      pipelineRunId: PIPELINE_RUN_ID,
      projectId: PROJECT_ID,
    },
    receipts: [makeReceipt()],
    now: new Date(DECIDED_AT.getTime() + 60 * 60_000),
    ...overrides,
  };
}

describe("evaluateApprovalEligibility (P6-09)", () => {
  it("1. returns eligible=true with expiresAt = decided_at + ttl when receipt matches and is within TTL", () => {
    const policy = makePolicy({ ttl_minutes: 90 });
    const now = new Date(DECIDED_AT.getTime() + 30 * 60_000);
    const res = evaluateApprovalEligibility(makeInput({ policy, now }));

    expect(res).toEqual({
      eligible: true,
      receiptId: RECEIPT_ID_1,
      approverGithubUserId: APPROVER_ID,
      decidedAt: DECIDED_AT,
      expiresAt: new Date(DECIDED_AT.getTime() + 90 * 60_000),
    });
  });

  it("2. revokes immediately with target_sha_changed when 1 character of targetSha changes", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        deployRequest: {
          targetSha: OTHER_SHA,
          manifestDigest: BASE_DIGEST,
          pipelineRunId: PIPELINE_RUN_ID,
          projectId: PROJECT_ID,
        },
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["target_sha_changed"] });
  });

  it("3. revokes immediately with manifest_changed when digest differs", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        deployRequest: {
          targetSha: TARGET_SHA,
          manifestDigest: OTHER_DIGEST,
          pipelineRunId: PIPELINE_RUN_ID,
          projectId: PROJECT_ID,
        },
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["manifest_changed"] });
  });

  it("4. revokes immediately with pipeline_run_changed when pipelineRunId differs", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        deployRequest: {
          targetSha: TARGET_SHA,
          manifestDigest: BASE_DIGEST,
          pipelineRunId: OTHER_PIPELINE_RUN_ID,
          projectId: PROJECT_ID,
        },
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["pipeline_run_changed"] });
  });

  it("5. treats now == expiresAt as approval_expired and now == expiresAt - 1ms as eligible", () => {
    const expiresAtMs = DECIDED_AT.getTime() + 120 * 60_000;

    const atBoundary = evaluateApprovalEligibility(makeInput({ now: new Date(expiresAtMs) }));
    expect(atBoundary).toEqual({ eligible: false, reasons: ["approval_expired"] });

    const beforeBoundary = evaluateApprovalEligibility(
      makeInput({ now: new Date(expiresAtMs - 1) }),
    );
    expect(beforeBoundary.eligible).toBe(true);
    if (beforeBoundary.eligible) {
      expect(beforeBoundary.expiresAt.getTime()).toBe(expiresAtMs);
    }
  });

  it("6. fails closed with ttl_not_configured when ttl_minutes is null even if everything matches", () => {
    const res = evaluateApprovalEligibility(
      makeInput({ policy: makePolicy({ ttl_minutes: null }) }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["ttl_not_configured"] });
  });

  it("7. returns no_approval when only uat receipt exists and production is requested", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        environment: "production",
        receipts: [makeReceipt({ environment: "uat" })],
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["no_approval"] });
  });

  it("8. returns rejected_after_approval when a newer rejected receipt exists for same digest and environment", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [
          makeReceipt({ id: RECEIPT_ID_1, decision: "approved", decided_at: DECIDED_AT }),
          makeReceipt({
            id: RECEIPT_ID_2,
            decision: "rejected",
            decided_at: new Date(DECIDED_AT.getTime() + 60_000),
          }),
        ],
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["rejected_after_approval"] });
  });

  it("9a. selects newest matching approved receipt even when an older approved receipt is expired", () => {
    const oldDecided = new Date(DECIDED_AT.getTime() - 200 * 60_000);
    const newDecided = DECIDED_AT;
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [
          makeReceipt({ id: RECEIPT_ID_1, decided_at: oldDecided }),
          makeReceipt({ id: RECEIPT_ID_2, decided_at: newDecided }),
        ],
      }),
    );
    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.receiptId).toBe(RECEIPT_ID_2);
    }
  });

  it("9b. when newest receipt mismatches SHA and older receipt is expired, returns only newest receipt reasons", () => {
    const oldDecided = new Date(DECIDED_AT.getTime() - 200 * 60_000);
    const newDecided = DECIDED_AT;
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [
          makeReceipt({ id: RECEIPT_ID_1, decided_at: oldDecided, target_sha: TARGET_SHA }),
          makeReceipt({ id: RECEIPT_ID_2, decided_at: newDecided, target_sha: OTHER_SHA }),
        ],
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["target_sha_changed"] });
  });

  it("10. ignores receipts belonging to another project", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [makeReceipt({ project_id: OTHER_PROJECT_ID })],
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["no_approval"] });
  });

  it("11. fails closed with policy_version_mismatch when manifest policy_version is 1.0.1, 1.0.2, or 1.0.3", () => {
    for (const oldVersion of ["1.0.1", "1.0.2", "1.0.3"] as const) {
      const res = evaluateApprovalEligibility(
        makeInput({
          manifest: makeManifest({ policy_version: oldVersion }),
        }),
      );
      expect(res).toEqual({ eligible: false, reasons: ["policy_version_mismatch"] });
    }
  });

  it("12. fails closed with approver_not_in_policy when approver is not in allowed_approver_user_ids", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [makeReceipt({ approver_github_user_id: OTHER_APPROVER_ID })],
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["approver_not_in_policy"] });
  });

  it("returns policy_invalid for production when require_owner_approval_before_production is false", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        policy: makePolicy({ require_owner_approval_before_production: false }),
        environment: "production",
      }),
    );
    expect(res).toEqual({ eligible: false, reasons: ["policy_invalid"] });
  });

  it("allows re-approval after a rejection when approved receipt is newer than rejected receipt", () => {
    const t0 = DECIDED_AT;
    const t1 = new Date(DECIDED_AT.getTime() + 60_000);
    const t2 = new Date(DECIDED_AT.getTime() + 120_000);
    const res = evaluateApprovalEligibility(
      makeInput({
        now: new Date(t2.getTime() + 60_000),
        receipts: [
          makeReceipt({ id: RECEIPT_ID_1, decision: "approved", decided_at: t0 }),
          makeReceipt({ id: "00000000-0000-4000-8000-000000000303", decision: "rejected", decided_at: t1 }),
          makeReceipt({ id: RECEIPT_ID_2, decision: "approved", decided_at: t2 }),
        ],
      }),
    );
    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.receiptId).toBe(RECEIPT_ID_2);
    }
  });

  it("returns deterministically sorted unique reasons when newest receipt fails multiple checks", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        now: new Date(DECIDED_AT.getTime() + 120 * 60_000),
        receipts: [
          makeReceipt({
            target_sha: OTHER_SHA,
            release_manifest_digest: OTHER_DIGEST,
            pipeline_run_id: OTHER_PIPELINE_RUN_ID,
            approver_github_user_id: OTHER_APPROVER_ID,
          }),
        ],
      }),
    );
    expect(res).toEqual({
      eligible: false,
      reasons: [
        "approval_expired",
        "approver_not_in_policy",
        "manifest_changed",
        "pipeline_run_changed",
        "target_sha_changed",
      ],
    });
  });

  it("uses id descending tie-breaker when two receipts share identical decided_at", () => {
    const res = evaluateApprovalEligibility(
      makeInput({
        receipts: [
          makeReceipt({ id: RECEIPT_ID_1, decided_at: DECIDED_AT }),
          makeReceipt({ id: RECEIPT_ID_2, decided_at: DECIDED_AT }),
        ],
      }),
    );
    expect(res.eligible).toBe(true);
    if (res.eligible) {
      expect(res.receiptId).toBe(RECEIPT_ID_2);
    }
  });

  describe("receiptChecks (GATE-FIX-1)", () => {
    const minutesAfter = (n: number) => new Date(DECIDED_AT.getTime() + n * 60_000);
    const older = makeReceipt({ id: "00000000-0000-4000-8000-00000000f001", decided_at: minutesAfter(1) });
    const used = makeReceipt({ id: "00000000-0000-4000-8000-00000000f002", decided_at: minutesAfter(2) });
    const newer = makeReceipt({ id: "00000000-0000-4000-8000-00000000f003", decided_at: minutesAfter(3) });
    const check = (receipts: ApprovalReceiptRow[], deployed: string[], allowlisted = [APPROVER_ID]) =>
      evaluateApprovalEligibility(
        makeInput({
          receipts,
          receiptChecks: { deployedReceiptIds: deployed, allowlistedApproverIds: allowlisted },
        }),
      );

    it("refuses a used receipt but accepts a newer unused one", () => {
      expect(check([used], [used.id])).toEqual({ eligible: false, reasons: ["receipt_already_deployed"] });
      expect(check([used, newer], [used.id])).toMatchObject({ eligible: true, receiptId: newer.id });
      expect(check([used, newer], [used.id, newer.id])).toEqual({
        eligible: false,
        reasons: ["receipt_already_deployed"],
      });
    });

    it("does not fall back to an approval given before or at the same time as the used one", () => {
      const sameTime = makeReceipt({ id: "00000000-0000-4000-8000-00000000f004", decided_at: used.decided_at });
      expect(check([older, used], [used.id])).toEqual({ eligible: false, reasons: ["receipt_already_deployed"] });
      expect(check([sameTime, used], [used.id])).toEqual({ eligible: false, reasons: ["receipt_already_deployed"] });
      // Another manifest's deployment says nothing about this one.
      const otherUsed = { ...used, release_manifest_digest: OTHER_DIGEST };
      expect(check([older, otherUsed], [otherUsed.id])).toMatchObject({ eligible: true, receiptId: older.id });
    });

    it("refuses an approver who is in the policy but not in the allowlist", () => {
      expect(check([used], [], [])).toEqual({ eligible: false, reasons: ["approver_not_in_allowlist"] });
      expect(check([used], [used.id], [])).toEqual({
        eligible: false,
        reasons: ["approver_not_in_allowlist", "receipt_already_deployed"],
      });
    });
  });
});
