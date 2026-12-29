import { describe, expect, it } from "vitest";
import {
  ApprovalListQuerySchema,
  ApprovalQueuesResponseSchema,
  ApprovalSchema,
  buildApproveLink,
  buildApprovalQueueProjectTrainOverrides,
  buildApprovalQueueTrainWindow,
  derivePendingReleaseStatus,
  evaluateApprovalWindow,
  safeCommentUrl,
  safeManifestPrUrl,
  safePipelineRunUrl,
  safePullRequestUrl,
} from "./approval";
import type { ReleasePolicyV1_0_3, ReleasePolicyV1_0_4 } from "./release-policy";
import {
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
} from "./release-policy.fixture";
import { computeReleaseManifestDigest, type ReleaseManifestV1 } from "./release-manifest";

function makePolicy(ttlMinutes: number | null = 120): ReleasePolicyV1_0_4 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4;
  cloned.approval_record.ttl_minutes = ttlMinutes;
  return cloned;
}

describe("safeCommentUrl", () => {
  const validRepo = "owner/repo";
  const validUrl = "https://github.com/owner/repo/pull/123#issuecomment-456789";

  it("returns url when repo matches and url is well-formed", () => {
    expect(safeCommentUrl(validUrl, validRepo)).toBe(validUrl);
  });

  it("returns null when repo is null", () => {
    expect(safeCommentUrl(validUrl, null)).toBeNull();
  });

  it.each([
    ["javascript:alert(1)", "javascript protocol"],
    ["http://github.com/owner/repo/pull/123#issuecomment-456789", "http protocol"],
    ["https://gitlab.com/owner/repo/pull/123#issuecomment-456789", "different domain"],
    ["https://github.com.evil.com/owner/repo/pull/123#issuecomment-456789", "evil subdomain suffix"],
    ["https://github.com/other/repo/pull/123#issuecomment-456789", "different repo"],
    ["https://github.com/owner/repo/pull/123?query=1#issuecomment-456789", "query parameter present"],
    ["https://github.com:443/owner/repo/pull/123#issuecomment-456789", "port present"],
    ["https://user:pass@github.com/owner/repo/pull/123#issuecomment-456789", "userinfo present"],
    ["https://user@github.com/owner/repo/pull/123#issuecomment-456789", "username present"],
    ["https://github.com/owner/repo/pull/abc#issuecomment-456789", "non-numeric PR number"],
    ["https://github.com/owner/repo/pull/123#issuecomment-xyz", "non-numeric comment id"],
    ["https://github.com/owner/repo/pull/123", "missing comment fragment"],
    ["https://github.com/owner/repo/issues/123#issuecomment-456789", "issues instead of pull"],
    ["not a valid url", "invalid url string"],
  ])("returns null for %s (%s)", (url) => {
    expect(safeCommentUrl(url, validRepo)).toBeNull();
  });

  it("is case-sensitive with respect to the configured repo", () => {
    expect(safeCommentUrl("https://github.com/Owner/Repo/pull/1#issuecomment-1", "owner/repo")).toBeNull();
    expect(safeCommentUrl("https://github.com/Owner/Repo/pull/1#issuecomment-1", "Owner/Repo")).toBe(
      "https://github.com/Owner/Repo/pull/1#issuecomment-1",
    );
  });

  it("escapes special regex characters in the repo name", () => {
    const specialRepo = "org.team/repo-name.js";
    const specialUrl = "https://github.com/org.team/repo-name.js/pull/99#issuecomment-888";
    expect(safeCommentUrl(specialUrl, specialRepo)).toBe(specialUrl);
    // Should not treat '.' as wildcard matching 'x'
    const evilUrl = "https://github.com/orgxteam/repo-nameyjs/pull/99#issuecomment-888";
    expect(safeCommentUrl(evilUrl, specialRepo)).toBeNull();
  });
});

describe("ApprovalSchema", () => {
  const validApproval = {
    id: "a0000000-0000-4000-8000-000000000001",
    environment: "uat",
    decision: "approved",
    targetSha: "0123456789abcdef0123456789abcdef01234567",
    releaseManifestDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    pipelineRunId: "run-12345",
    approverGithubUserId: 900000099,
    decidedAt: "2026-11-27T10:00:00.000Z",
    recordedAt: "2026-11-27T10:00:01.000Z",
    sourceCommentUrl: "https://github.com/owner/repo/pull/1#issuecomment-123",
  };

  it("accepts valid approval record", () => {
    expect(ApprovalSchema.safeParse(validApproval).success).toBe(true);
    expect(ApprovalSchema.safeParse({ ...validApproval, sourceCommentUrl: null }).success).toBe(true);
    expect(ApprovalSchema.safeParse({ ...validApproval, environment: "production", decision: "rejected" }).success).toBe(true);
  });

  it("rejects unknown fields (strict)", () => {
    expect(ApprovalSchema.safeParse({ ...validApproval, orgId: "extra" }).success).toBe(false);
  });

  it("rejects invalid environment or decision", () => {
    expect(ApprovalSchema.safeParse({ ...validApproval, environment: "staging" }).success).toBe(false);
    expect(ApprovalSchema.safeParse({ ...validApproval, decision: "pending" }).success).toBe(false);
  });
});

describe("ApprovalListQuerySchema", () => {
  it("defaults limit to 50 and offset to 0", () => {
    const q = ApprovalListQuerySchema.parse({});
    expect(q.limit).toBe(50);
    expect(q.offset).toBe(0);
    expect(q.environment).toBeUndefined();
  });

  it("parses valid query parameters with coercion", () => {
    const q = ApprovalListQuerySchema.parse({ environment: "uat", limit: "25", offset: "10" });
    expect(q.environment).toBe("uat");
    expect(q.limit).toBe(25);
    expect(q.offset).toBe(10);
  });

  it("rejects limit out of range", () => {
    expect(ApprovalListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(ApprovalListQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(ApprovalListQuerySchema.safeParse({ offset: "-1" }).success).toBe(false);
  });
});

describe("derivePendingReleaseStatus (OPS-05)", () => {
  it("1. returns waiting_production when release_train has no receipts (production approval comes first, policy 1.0.2 §4)", () => {
    expect(derivePendingReleaseStatus("release_train", [])).toBe("waiting_production");
  });

  it("2. returns waiting_uat when release_train has only production approved (UAT after deploy)", () => {
    expect(
      derivePendingReleaseStatus("release_train", [{ environment: "production", decision: "approved" }]),
    ).toBe("waiting_uat");
  });

  it("2b. a UAT receipt without production approval does not advance the release", () => {
    expect(
      derivePendingReleaseStatus("release_train", [{ environment: "uat", decision: "approved" }]),
    ).toBe("waiting_production");
  });

  it("3. returns approved when release_train has uat + production approved", () => {
    expect(
      derivePendingReleaseStatus("release_train", [
        { environment: "uat", decision: "approved" },
        { environment: "production", decision: "approved" },
      ]),
    ).toBe("approved");
  });

  it("4. returns rejected when any receipt is rejected", () => {
    expect(
      derivePendingReleaseStatus("release_train", [
        { environment: "uat", decision: "approved" },
        { environment: "production", decision: "rejected" },
      ]),
    ).toBe("rejected");
    expect(
      derivePendingReleaseStatus("release_train", [{ environment: "uat", decision: "rejected" }]),
    ).toBe("rejected");
    expect(
      derivePendingReleaseStatus("emergency_hotfix", [
        { environment: "production", decision: "rejected" },
      ]),
    ).toBe("rejected");
  });

  it("5. derives status for manifest kind=emergency_hotfix (skips uat, requires production)", () => {
    expect(derivePendingReleaseStatus("emergency_hotfix", [])).toBe("waiting_production");
    expect(
      derivePendingReleaseStatus("emergency_hotfix", [{ environment: "uat", decision: "approved" }]),
    ).toBe("waiting_production");
    expect(
      derivePendingReleaseStatus("emergency_hotfix", [
        { environment: "production", decision: "approved" },
      ]),
    ).toBe("approved");
  });
});

describe("buildApproveLink & URL helpers (OPS-05)", () => {
  const digest = `sha256:${"a".repeat(64)}`;

  it("builds /approve-uat or /approve-production command and null url when APPROVAL_REPO is null", () => {
    expect(
      buildApproveLink({ status: "waiting_uat", digest, approvalRepo: null }),
    ).toEqual({
      url: null,
      command: `/approve-uat ${digest}`,
    });
    expect(
      buildApproveLink({ status: "waiting_production", digest, approvalRepo: null }),
    ).toEqual({
      url: null,
      command: `/approve-production ${digest}`,
    });
  });

  it("builds GitHub pulls search url when APPROVAL_REPO is configured", () => {
    expect(
      buildApproveLink({ status: "waiting_production", digest, approvalRepo: "owner/repo" }),
    ).toEqual({
      url: `https://github.com/owner/repo/pulls?q=${encodeURIComponent(digest)}`,
      command: `/approve-production ${digest}`,
    });
  });

  it("returns null when approved, rejected, or invalid", () => {
    expect(buildApproveLink({ status: "approved", digest, approvalRepo: "owner/repo" })).toBeNull();
    expect(buildApproveLink({ status: "rejected", digest, approvalRepo: "owner/repo" })).toBeNull();
    expect(
      buildApproveLink({ status: "waiting_uat", digest, approvalRepo: "owner/repo", invalid: true }),
    ).toBeNull();
  });

  it("validates safePullRequestUrl strictly against repo", () => {
    expect(safePullRequestUrl("https://github.com/owner/repo/pull/42", "owner/repo")).toBe(
      "https://github.com/owner/repo/pull/42",
    );
    expect(safePullRequestUrl("https://github.com/owner/repo/pull/42?x=1", "owner/repo")).toBeNull();
    expect(safePullRequestUrl("https://github.com/owner/repo/pull/42#frag", "owner/repo")).toBeNull();
    expect(safePullRequestUrl("https://github.com/other/repo/pull/42", "owner/repo")).toBeNull();
    expect(safePullRequestUrl("javascript:alert(1)", "owner/repo")).toBeNull();
    expect(safePullRequestUrl(null, "owner/repo")).toBeNull();
  });

  it("builds safePipelineRunUrl only with valid repo and numeric runId", () => {
    expect(safePipelineRunUrl("123456", "owner/repo")).toBe(
      "https://github.com/owner/repo/actions/runs/123456",
    );
    expect(safePipelineRunUrl("123456", null)).toBeNull();
    expect(safePipelineRunUrl("bad-id", "owner/repo")).toBeNull();
  });

  it("builds safeManifestPrUrl only with valid repo and digest", () => {
    expect(safeManifestPrUrl(digest, "owner/repo")).toBe(
      `https://github.com/owner/repo/pulls?q=${encodeURIComponent(digest)}`,
    );
    expect(safeManifestPrUrl(digest, null)).toBeNull();
    expect(safeManifestPrUrl(null, "owner/repo")).toBeNull();
    expect(safeManifestPrUrl("not-a-digest", "owner/repo")).toBeNull();
    expect(safeManifestPrUrl(digest, "https://evil.com/repo")).toBeNull();
  });
});

describe("ApprovalQueuesResponseSchema & evaluateApprovalWindow (P6-06b)", () => {
  const manifestObj: ReleaseManifestV1 = {
    manifest_version: 1,
    project_slug: "proj-a",
    release_version: "0.1.0",
    kind: "release_train",
    target_sha: "0123456789abcdef0123456789abcdef01234567",
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"a".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "900000001" }],
    pull_requests: [1],
    migrations: [],
    rollback_plan: "Roll back to previous image.",
    policy_version: "1.0.4",
  };
  const manifestDigest = computeReleaseManifestDigest(manifestObj);
  const canonicalJson = JSON.stringify(manifestObj);
  const now = new Date("2026-12-06T07:00:00.000Z");

  const validResponse = {
    display_only: true as const,
    note: "Chỉ để xem. Deploy vẫn phải qua gate lúc deploy (admin release gate).",
    train_window: {
      available: true,
      train_date: "2026-12-06",
      timezone: "Asia/Ho_Chi_Minh",
      execution_time_local: "14:00",
      cutoff_at: "2026-12-06T07:00:00.000Z",
      is_before_cutoff: false,
      reason: null,
    },
    project_train_overrides: [],
    trains: [
      {
        project_slug: "proj-a",
        train_date: "2026-12-06",
        train_window: "14:00",
        state: "manifest_attached" as const,
        manifest_digest: manifestDigest,
        manifest_pr_url: null,
      },
    ],
    hotfixes: [
      {
        project_slug: "proj-a",
        incident_id: "INC-20261206-001",
        severity: "SEV1" as const,
        state: "INCIDENT_CONFIRMED" as const,
        manifest_digest: null,
        manifest_pr_url: null,
        opened_at: "2026-12-06T06:00:00.000Z",
        latest_event: {
          to_state: "INCIDENT_CONFIRMED" as const,
          recorded_at: "2026-12-06T06:00:00.000Z",
        },
        has_justification: true,
        has_evidence: true,
      },
    ],
    approval_windows: [
      {
        manifest_id: "a0000000-0000-4000-8000-000000000001",
        project_slug: "proj-a",
        release_version: "0.1.0",
        kind: "release_train" as const,
        digest: manifestDigest,
        target_sha: manifestObj.target_sha,
        environment: "production" as const,
        eligible: true,
        expires_at: "2026-12-06T08:30:00.000Z",
        reasons: [],
      },
    ],
  };

  it("validates a well-formed ApprovalQueuesResponse", () => {
    expect(ApprovalQueuesResponseSchema.safeParse(validResponse).success).toBe(true);
  });

  it("rejects unknown fields (strict) at root and in nested items", () => {
    expect(ApprovalQueuesResponseSchema.safeParse({ ...validResponse, extra: 1 }).success).toBe(false);
    expect(
      ApprovalQueuesResponseSchema.safeParse({
        ...validResponse,
        trains: [{ ...validResponse.trains[0], extra: "x" }],
      }).success,
    ).toBe(false);
    expect(
      ApprovalQueuesResponseSchema.safeParse({
        ...validResponse,
        hotfixes: [{ ...validResponse.hotfixes[0], severity_justification: "leak" }],
      }).success,
    ).toBe(false);
    expect(
      ApprovalQueuesResponseSchema.safeParse({
        ...validResponse,
        approval_windows: [{ ...validResponse.approval_windows[0], extra: true }],
      }).success,
    ).toBe(false);
    expect(
      ApprovalQueuesResponseSchema.safeParse({
        ...validResponse,
        display_only: false,
      }).success,
    ).toBe(false);
  });

  it("never returns eligible: true when ttl_minutes is null", () => {
    const policyWithNullTtl = makePolicy(null);
    const approverId = policyWithNullTtl.approval_channel.allowed_approver_user_ids[0]!;
    const result = evaluateApprovalWindow({
      policyResult: { ok: true, policy: policyWithNullTtl, version: "1.0.4" },
      manifestId: "a0000000-0000-4000-8000-000000000001",
      projectId: "b0000000-0000-4000-8000-000000000001",
      projectSlug: "proj-a",
      releaseVersion: "0.1.0",
      kind: "release_train",
      digest: manifestDigest,
      targetSha: manifestObj.target_sha,
      canonicalJson,
      environment: "production",
      receipts: [
        {
          id: "c0000000-0000-4000-8000-000000000001",
          project_id: "b0000000-0000-4000-8000-000000000001",
          manifest_id: "a0000000-0000-4000-8000-000000000001",
          environment: "production",
          decision: "approved",
          target_sha: manifestObj.target_sha,
          release_manifest_digest: manifestDigest,
          pipeline_run_id: "900000001",
          approver_github_user_id: approverId,
          decided_at: "2026-12-06T06:30:00.000Z",
        },
      ],
      now,
    });
    expect(result.eligible).toBe(false);
    expect(result.expires_at).toBeNull();
    expect(result.reasons).toContain("ttl_not_configured");
  });

  it("returns policy_invalid when policy is not loaded", () => {
    const result = evaluateApprovalWindow({
      policyResult: { ok: false, reason: "policy_missing", message: "missing" },
      manifestId: "a0000000-0000-4000-8000-000000000001",
      projectId: "b0000000-0000-4000-8000-000000000001",
      projectSlug: "proj-a",
      releaseVersion: "0.1.0",
      kind: "release_train",
      digest: manifestDigest,
      targetSha: manifestObj.target_sha,
      canonicalJson,
      environment: "production",
      receipts: [],
      now,
    });
    expect(result.eligible).toBe(false);
    expect(result.expires_at).toBeNull();
    expect(result.reasons).toEqual(["policy_invalid"]);
  });

  it("returns eligible: true with expires_at when valid and within TTL, and approval_expired when expired", () => {
    const policy = makePolicy(120);
    const approverId = policy.approval_channel.allowed_approver_user_ids[0]!;
    const receipt = {
      id: "c0000000-0000-4000-8000-000000000001",
      project_id: "b0000000-0000-4000-8000-000000000001",
      manifest_id: "a0000000-0000-4000-8000-000000000001",
      environment: "production",
      decision: "approved",
      target_sha: manifestObj.target_sha,
      release_manifest_digest: manifestDigest,
      pipeline_run_id: "900000001",
      approver_github_user_id: approverId,
      decided_at: "2026-12-06T06:30:00.000Z",
    };

    const validWin = evaluateApprovalWindow({
      policyResult: { ok: true, policy, version: "1.0.4" },
      manifestId: "a0000000-0000-4000-8000-000000000001",
      projectId: "b0000000-0000-4000-8000-000000000001",
      projectSlug: "proj-a",
      releaseVersion: "0.1.0",
      kind: "release_train",
      digest: manifestDigest,
      targetSha: manifestObj.target_sha,
      canonicalJson,
      environment: "production",
      receipts: [receipt],
      now,
    });
    expect(validWin.eligible).toBe(true);
    expect(validWin.expires_at).toBe("2026-12-06T08:30:00.000Z");
    expect(validWin.reasons).toEqual([]);

    const expiredWin = evaluateApprovalWindow({
      policyResult: { ok: true, policy, version: "1.0.4" },
      manifestId: "a0000000-0000-4000-8000-000000000001",
      projectId: "b0000000-0000-4000-8000-000000000001",
      projectSlug: "proj-a",
      releaseVersion: "0.1.0",
      kind: "release_train",
      digest: manifestDigest,
      targetSha: manifestObj.target_sha,
      canonicalJson,
      environment: "production",
      receipts: [receipt],
      now: new Date("2026-12-06T09:00:00.000Z"),
    });
    expect(expiredWin.eligible).toBe(false);
    expect(expiredWin.expires_at).toBeNull();
    expect(expiredWin.reasons).toContain("approval_expired");
  });

  it("buildApprovalQueueTrainWindow uses planReleaseTrainWindows for 1.0.4 and fails closed when policy unavailable", () => {
    const okWin = buildApprovalQueueTrainWindow(
      { ok: true, policy: makePolicy(120), version: "1.0.4" },
      new Date("2026-12-06T06:00:00.000Z"),
    );
    expect(okWin).toEqual({
      available: true,
      train_date: "2026-12-06",
      timezone: "Asia/Ho_Chi_Minh",
      execution_time_local: "17:00",
      cutoff_at: "2026-12-06T10:00:00.000Z",
      is_before_cutoff: true,
      reason: null,
      windows: [
        {
          execution_time_local: "09:00",
          cutoff_at: "2026-12-06T02:00:00.000Z",
          is_before_cutoff: false,
        },
        {
          execution_time_local: "17:00",
          cutoff_at: "2026-12-06T10:00:00.000Z",
          is_before_cutoff: true,
        },
      ],
    });

    const badWin = buildApprovalQueueTrainWindow(
      { ok: false, reason: "policy_missing", message: "missing" },
      now,
    );
    expect(badWin.available).toBe(false);
    expect(badWin.reason).toBe("policy_missing");
  });

  it("buildApprovalQueueTrainWindow computes global windows under 1.0.4 even with overrides", () => {
    const policy104 = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4 & {
      release_train: {
        project_overrides: Array<{
          org_slug: string;
          project_slug: string;
          max_batches_per_project_per_day: number;
          windows: string[];
          reason: string;
          approved_by: number;
          expires_on: string;
        }>;
      };
    };
    policy104.release_train.project_overrides = [
      {
        org_slug: "org-a",
        project_slug: "proj-once",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Single batch pilot",
        approved_by: 228839459,
        expires_on: "2026-12-28",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "Frozen",
        approved_by: 228839459,
        expires_on: "2027-01-15",
      },
    ];

    const atDec29 = new Date("2026-12-29T01:00:00.000Z"); // 08:00 +07; proj-once expired, proj-frozen frozen
    const win104 = buildApprovalQueueTrainWindow(
      { ok: true, policy: policy104, version: "1.0.4" },
      atDec29,
    );
    expect(win104).toEqual({
      available: true,
      train_date: "2026-12-29",
      timezone: "Asia/Ho_Chi_Minh",
      execution_time_local: "09:00",
      cutoff_at: "2026-12-29T02:00:00.000Z",
      is_before_cutoff: true,
      reason: null,
      windows: [
        {
          execution_time_local: "09:00",
          cutoff_at: "2026-12-29T02:00:00.000Z",
          is_before_cutoff: true,
        },
        {
          execution_time_local: "17:00",
          cutoff_at: "2026-12-29T10:00:00.000Z",
          is_before_cutoff: true,
        },
      ],
    });
  });

  it("buildApprovalQueueProjectTrainOverrides scopes by org, derives states, omits reason/approved_by, and returns [] under legacy 1.0.3 and default 1.0.4", () => {
    expect(
      buildApprovalQueueProjectTrainOverrides({
        policyResult: {
          ok: true,
          policy: structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as ReleasePolicyV1_0_3,
          version: "1.0.3",
        },
        orgSlug: "org-a",
        now,
      }),
    ).toEqual([]);
    expect(
      buildApprovalQueueProjectTrainOverrides({
        policyResult: { ok: true, policy: makePolicy(120), version: "1.0.4" },
        orgSlug: "org-a",
        now,
      }),
    ).toEqual([]);

    const policy104 = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as ReleasePolicyV1_0_4 & {
      release_train: {
        project_overrides: Array<{
          org_slug: string;
          project_slug: string;
          max_batches_per_project_per_day: number;
          windows: string[];
          reason: string;
          approved_by: number;
          expires_on: string;
        }>;
      };
    };
    policy104.release_train.project_overrides = [
      {
        org_slug: "org-a",
        project_slug: "proj-active",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Internal pilot reason text",
        approved_by: 228839459,
        expires_on: "2027-01-15",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-expired",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        reason: "Expired reason text",
        approved_by: 228839459,
        expires_on: "2026-12-28",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "Freeze reason text",
        approved_by: 228839459,
        expires_on: "2027-01-20",
      },
      {
        org_slug: "org-b",
        project_slug: "proj-secret-b",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Org B only",
        approved_by: 228839459,
        expires_on: "2027-01-20",
      },
    ];

    const atDec29 = new Date("2026-12-29T01:00:00.000Z");
    const orgAOverrides = buildApprovalQueueProjectTrainOverrides({
      policyResult: { ok: true, policy: policy104, version: "1.0.4" },
      orgSlug: "org-a",
      now: atDec29,
    });
    expect(orgAOverrides).toEqual([
      {
        project_slug: "proj-active",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        expires_on: "2027-01-15",
        state: "active",
      },
      {
        project_slug: "proj-expired",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        expires_on: "2026-12-28",
        state: "expired",
      },
      {
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        expires_on: "2027-01-20",
        state: "frozen",
      },
    ]);
    expect(JSON.stringify(orgAOverrides)).not.toContain("proj-secret-b");
    expect(JSON.stringify(orgAOverrides)).not.toContain("reason");
    expect(JSON.stringify(orgAOverrides)).not.toContain("approved_by");

    expect(
      buildApprovalQueueProjectTrainOverrides({
        policyResult: { ok: true, policy: policy104, version: "1.0.4" },
        orgSlug: null,
        now: atDec29,
      }),
    ).toEqual([]);

    // Horizon > 90 days fails closed for both global train window and overrides list
    const tooFarPolicy = structuredClone(policy104);
    tooFarPolicy.release_train.project_overrides[0]!.expires_on = "2027-06-01";
    const tooFarWin = buildApprovalQueueTrainWindow(
      { ok: true, policy: tooFarPolicy, version: "1.0.4" },
      atDec29,
    );
    expect(tooFarWin).toEqual({
      available: false,
      train_date: null,
      timezone: null,
      execution_time_local: null,
      cutoff_at: null,
      is_before_cutoff: null,
      reason: "policy_invalid",
    });
    expect(
      buildApprovalQueueProjectTrainOverrides({
        policyResult: { ok: true, policy: tooFarPolicy, version: "1.0.4" },
        orgSlug: "org-a",
        now: atDec29,
      }),
    ).toEqual([]);
  });
});
