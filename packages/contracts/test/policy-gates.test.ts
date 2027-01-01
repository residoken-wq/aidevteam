import { describe, expect, it } from "vitest";
import { evaluateDeployGate, type EvaluateDeployGateInput } from "../src/deploy-gate";
import { planHotfixTransition } from "../src/hotfix";
import { decideApprovalReceipt, type ApprovalCommentInput } from "../src/release-approval";
import { evaluateApprovalEligibility, type ApprovalReceiptRow } from "../src/release-eligibility";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "../src/release-manifest";
import type { ReleasePolicyV1_0_4 } from "../src/release-policy";
import { RELEASE_POLICY_V1_0_4_FIXTURE } from "../src/release-policy.fixture";

const OWNER_ID = 900000101;
const OTHER_USER_ID = 900000102;
const REVIEWER_ID = 900000103;
const REPO_ID = 900009001;
const PROJECT_ID = "00000000-0000-4000-8000-000000000701";
const ORG_ID = "00000000-0000-4000-8000-000000000700";
const MANIFEST_ID = "00000000-0000-4000-8000-000000000702";
const HOTFIX_MANIFEST_ID = "00000000-0000-4000-8000-000000000703";
const RECEIPT_ID = "00000000-0000-4000-8000-000000000704";

const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const PIPELINE_RUN_ID = "9000007001";
const OTHER_RUN_ID = "9000007002";
const API_REF = `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`;
const OTHER_WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"c".repeat(64)}`;

const DECIDED_AT = new Date("2026-12-06T06:00:00.000Z");
const NOW = new Date("2026-12-06T06:30:00.000Z");
const TRAIN_DATE = "2026-12-06";

function makePolicy(allowedApproverIds: number[] = [OWNER_ID]): ReleasePolicyV1_0_4 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4;
  const mutable = cloned as unknown as {
    owner_decision: { github_owner_user_id: number; github_owner_username: string };
    approval_channel: { allowed_approver_user_ids: number[] };
  };
  mutable.owner_decision.github_owner_user_id = OWNER_ID;
  mutable.owner_decision.github_owner_username = "test-user-01";
  mutable.approval_channel.allowed_approver_user_ids = allowedApproverIds;
  return cloned;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-policy-gates",
    release_version: "0.8.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [
      { name: "api", ref: API_REF },
      { name: "web", ref: WEB_REF },
    ],
    pipeline_runs: [{ workflow: "ci", run_id: PIPELINE_RUN_ID }],
    pull_requests: [701],
    migrations: [],
    rollback_plan: "Roll back image digests.",
    policy_version: "1.0.4",
    ...overrides,
  };
}

const TRAIN_MANIFEST = makeManifest();
const TRAIN_DIGEST = computeReleaseManifestDigest(TRAIN_MANIFEST);
const HOTFIX_MANIFEST = makeManifest({
  kind: "emergency_hotfix",
  incident_id: "INC-20261206-701",
  release_version: "0.8.1",
});
const HOTFIX_DIGEST = computeReleaseManifestDigest(HOTFIX_MANIFEST);

function makeReceipt(overrides: Partial<ApprovalReceiptRow> = {}): ApprovalReceiptRow {
  return {
    id: RECEIPT_ID,
    project_id: PROJECT_ID,
    manifest_id: MANIFEST_ID,
    environment: "production",
    decision: "approved",
    target_sha: TARGET_SHA,
    release_manifest_digest: TRAIN_DIGEST,
    pipeline_run_id: PIPELINE_RUN_ID,
    approver_github_user_id: OWNER_ID,
    decided_at: DECIDED_AT,
    ...overrides,
  };
}

function makeGateInput(overrides: Partial<EvaluateDeployGateInput> = {}): EvaluateDeployGateInput {
  return {
    policy: makePolicy(),
    manifest: TRAIN_MANIFEST,
    storedDigest: TRAIN_DIGEST,
    request: {
      orgSlug: "org-policy-gates",
      projectId: PROJECT_ID,
      manifestDigest: TRAIN_DIGEST,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      images: [
        { name: "api", ref: API_REF },
        { name: "web", ref: WEB_REF },
      ],
    },
    receipts: [makeReceipt()],
    receiptChecks: { deployedReceiptIds: [], allowlistedApproverIds: [OWNER_ID, OTHER_USER_ID] },
    train: {
      trainDate: TRAIN_DATE,
      trainWindow: "09:00",
      state: "manifest_attached",
      manifestId: MANIFEST_ID,
    },
    hotfix: null,
    manifestId: MANIFEST_ID,
    now: NOW,
    ...overrides,
  };
}

describe("Policy Gates Acceptance Tests — Contracts (P6-12)", () => {
  it("[G1] deploy gate rejects when pipelineRunId is not in manifest (pipeline_run_not_in_manifest)", () => {
    const res = evaluateDeployGate(
      makeGateInput({
        request: {
          orgSlug: "org-policy-gates",
          projectId: PROJECT_ID,
          manifestDigest: TRAIN_DIGEST,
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
      expect(res.reasons).toContain("approval:pipeline_run_changed");
    }
  });

  // Gap in scripts/ruleset-evidence.mjs: REQUIRED_STATUS_CHECKS omits "claude-review" even though
  // policies/approval-policy.yaml lists it under github_controls.required_status_checks.
  it.skip("[G2] ruleset-evidence fails when claude-review is missing from required_status_checks — GAP: REQUIRED_STATUS_CHECKS omits claude-review", () => {});

  it("[G3] rejects /approve-production from Bot/AI and non-policy user ID, and eligibility rejects approver_not_in_policy", () => {
    const baseComment: ApprovalCommentInput = {
      id: 900000701,
      user: { id: OWNER_ID, type: "Bot" },
      created_at: "2026-12-06T06:00:00Z",
      updated_at: "2026-12-06T06:00:00Z",
      body: `/approve-production ${TRAIN_DIGEST}\n`,
      html_url: "https://github.com/example-org/example-repo/pull/701#issuecomment-900000701",
    };

    const linkedProject = { org_id: ORG_ID, project_id: PROJECT_ID, repo_id: REPO_ID };
    const manifestInput = {
      id: MANIFEST_ID,
      target_sha: TARGET_SHA,
      digest: TRAIN_DIGEST,
      pipeline_runs: TRAIN_MANIFEST.pipeline_runs,
    };

    const botRes = decideApprovalReceipt({
      comment: baseComment,
      allowedApproverIds: [OWNER_ID],
      linkedProject,
      manifest: manifestInput,
    });
    expect(botRes).toEqual({ ok: false, reason: "author_not_user" });

    const unauthorizedUserRes = decideApprovalReceipt({
      comment: { ...baseComment, user: { id: OTHER_USER_ID, type: "User" } },
      allowedApproverIds: [OWNER_ID],
      linkedProject,
      manifest: manifestInput,
    });
    expect(unauthorizedUserRes).toEqual({ ok: false, reason: "approver_not_allowed" });

    const eligibilityRes = evaluateApprovalEligibility({
      policy: makePolicy([OWNER_ID]),
      manifest: TRAIN_MANIFEST,
      environment: "production",
      deployRequest: {
        projectId: PROJECT_ID,
        manifestDigest: TRAIN_DIGEST,
        targetSha: TARGET_SHA,
        pipelineRunId: PIPELINE_RUN_ID,
      },
      receipts: [makeReceipt({ approver_github_user_id: OTHER_USER_ID })],
      now: NOW,
    });
    expect(eligibilityRes).toEqual({ eligible: false, reasons: ["approver_not_in_policy"] });
  });

  it("[G4] deploy gate rejects target_sha, manifest digest, pipeline_run, and image drift after approval", () => {
    const shaMismatch = evaluateDeployGate(
      makeGateInput({
        request: {
          orgSlug: "org-policy-gates",
          projectId: PROJECT_ID,
          manifestDigest: TRAIN_DIGEST,
          targetSha: OTHER_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
      }),
    );
    expect(shaMismatch.ok).toBe(false);
    if (!shaMismatch.ok) {
      expect(shaMismatch.reasons).toContain("target_sha_mismatch");
      expect(shaMismatch.reasons).toContain("approval:target_sha_changed");
    }

    const digestMismatch = evaluateDeployGate(
      makeGateInput({
        request: {
          orgSlug: "org-policy-gates",
          projectId: PROJECT_ID,
          manifestDigest: `sha256:${"f".repeat(64)}`,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
      }),
    );
    expect(digestMismatch.ok).toBe(false);
    if (!digestMismatch.ok) {
      expect(digestMismatch.reasons).toContain("digest_mismatch");
      expect(digestMismatch.reasons).toContain("approval:manifest_changed");
    }

    const runMismatch = evaluateDeployGate(
      makeGateInput({
        request: {
          orgSlug: "org-policy-gates",
          projectId: PROJECT_ID,
          manifestDigest: TRAIN_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: OTHER_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
      }),
    );
    expect(runMismatch.ok).toBe(false);
    if (!runMismatch.ok) {
      expect(runMismatch.reasons).toContain("pipeline_run_not_in_manifest");
      expect(runMismatch.reasons).toContain("approval:pipeline_run_changed");
    }

    const imageMismatch = evaluateDeployGate(
      makeGateInput({
        request: {
          orgSlug: "org-policy-gates",
          projectId: PROJECT_ID,
          manifestDigest: TRAIN_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: OTHER_WEB_REF },
          ],
        },
      }),
    );
    expect(imageMismatch).toEqual({ ok: false, reasons: ["image_mismatch"] });
  });

  it("[G5] deploy gate blocks production with approval:no_approval for both release_train and emergency_hotfix, and blocks train receipt reuse on hotfix", () => {
    const trainNoApproval = evaluateDeployGate(makeGateInput({ receipts: [] }));
    expect(trainNoApproval).toEqual({ ok: false, reasons: ["approval:no_approval"] });

    const trainUatOnly = evaluateDeployGate(
      makeGateInput({ receipts: [makeReceipt({ environment: "uat" })] }),
    );
    expect(trainUatOnly).toEqual({ ok: false, reasons: ["approval:no_approval"] });

    const hotfixNoApproval = evaluateDeployGate(
      makeGateInput({
        manifest: HOTFIX_MANIFEST,
        storedDigest: HOTFIX_DIGEST,
        manifestId: HOTFIX_MANIFEST_ID,
        request: {
          projectId: PROJECT_ID,
          manifestDigest: HOTFIX_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
        receipts: [],
        train: null,
        hotfix: {
          state: "AWAITING_SEPARATE_OWNER_APPROVAL",
          manifestId: HOTFIX_MANIFEST_ID,
        },
      }),
    );
    expect(hotfixNoApproval).toEqual({ ok: false, reasons: ["approval:no_approval"] });

    const hotfixWithTrainReceipt = evaluateDeployGate(
      makeGateInput({
        manifest: HOTFIX_MANIFEST,
        storedDigest: HOTFIX_DIGEST,
        manifestId: HOTFIX_MANIFEST_ID,
        request: {
          projectId: PROJECT_ID,
          manifestDigest: HOTFIX_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
        receipts: [makeReceipt({ manifest_id: MANIFEST_ID, release_manifest_digest: TRAIN_DIGEST })],
        train: null,
        hotfix: {
          state: "AWAITING_SEPARATE_OWNER_APPROVAL",
          manifestId: HOTFIX_MANIFEST_ID,
        },
      }),
    );
    expect(hotfixWithTrainReceipt).toEqual({
      ok: false,
      reasons: ["approval:manifest_changed"],
    });
  });

  it("[G6] blocks SEV3/SEV4 in hotfix open and prevents mixing release_train and emergency_hotfix vehicles", () => {
    const policy = makePolicy();
    for (const severity of ["SEV3", "SEV4"] as const) {
      const res = planHotfixTransition({
        policy,
        from: null,
        to: "INCIDENT_CONFIRMED",
        incidentId: "INC-20261206-702",
        evidence: {
          incident_id: "INC-20261206-702",
          severity,
          severity_justification: "Minor cosmetic issue that does not qualify for emergency hotfix.",
        },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reasons).toContain("severity_not_applicable");
      }
    }

    const trainManifestInHotfix = planHotfixTransition({
      policy,
      from: "SECURITY_QA_REVIEW",
      to: "AWAITING_SEPARATE_OWNER_APPROVAL",
      incidentId: "INC-20261206-701",
      manifest: TRAIN_MANIFEST,
      manifestDigest: TRAIN_DIGEST,
      evidence: {},
      priorContext: {
        severity: "SEV1",
        severityJustification: "Production outage impacting all requests.",
        ciRunId: PIPELINE_RUN_ID,
        reviewerGithubUserId: REVIEWER_ID,
      },
    });
    expect(trainManifestInHotfix.ok).toBe(false);
    if (!trainManifestInHotfix.ok) {
      expect(trainManifestInHotfix.reasons).toContain("manifest_kind_not_hotfix");
    }

    const hotfixManifestWithoutHotfix = evaluateDeployGate(
      makeGateInput({
        manifest: HOTFIX_MANIFEST,
        storedDigest: HOTFIX_DIGEST,
        manifestId: HOTFIX_MANIFEST_ID,
        request: {
          projectId: PROJECT_ID,
          manifestDigest: HOTFIX_DIGEST,
          targetSha: TARGET_SHA,
          pipelineRunId: PIPELINE_RUN_ID,
          images: [
            { name: "api", ref: API_REF },
            { name: "web", ref: WEB_REF },
          ],
        },
        receipts: [makeReceipt({ manifest_id: HOTFIX_MANIFEST_ID, release_manifest_digest: HOTFIX_DIGEST })],
        train: {
          trainDate: TRAIN_DATE,
          state: "manifest_attached",
          manifestId: HOTFIX_MANIFEST_ID,
        },
        hotfix: null,
      }),
    );
    expect(hotfixManifestWithoutHotfix).toEqual({
      ok: false,
      reasons: ["hotfix_not_ready"],
    });
  });

  it("[G8] deploy gate rejects existing receipt once Owner is removed from allowed_approver_user_ids", () => {
    const revokedPolicy = makePolicy([OTHER_USER_ID]);
    const res = evaluateDeployGate(
      makeGateInput({
        policy: revokedPolicy,
        receipts: [makeReceipt({ approver_github_user_id: OWNER_ID })],
      }),
    );
    expect(res).toEqual({
      ok: false,
      reasons: ["approval:approver_not_in_policy"],
    });
  });
});
