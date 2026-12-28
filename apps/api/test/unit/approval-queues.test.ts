import {
  ApprovalQueuesResponseSchema,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  computeReleaseManifestDigest,
  type ParseReleasePolicyResult,
  type ReleaseManifestV1,
  type ReleasePolicyV1_0_3,
  type ReleasePolicyV1_0_4,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { describe, expect, it } from "vitest";
import { ApprovalQueuesService } from "../../src/approvals/approval-queues.service";
import type { PolicyService } from "../../src/policy/policy.service";
import { testConfig } from "../helpers";

function makeMockPool(responses: Array<{ rows: unknown[] }>): Pool {
  let idx = 0;
  return {
    query: async () => responses[idx++] ?? { rows: [] },
  } as unknown as Pool;
}

function makePolicyService(result: ParseReleasePolicyResult): PolicyService {
  return {
    getActivePolicy: () => result,
  } as unknown as PolicyService;
}

describe("ApprovalQueuesService (unit)", () => {
  const orgId = "a0000000-0000-4000-8000-000000000001";
  const projectId = "b0000000-0000-4000-8000-000000000001";
  const manifestId = "c0000000-0000-4000-8000-000000000001";
  const now = new Date("2026-12-06T07:00:00.000Z");

  const manifest: ReleaseManifestV1 = {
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
    policy_version: "1.0.3",
  };
  const digest = computeReleaseManifestDigest(manifest);

  it("returns policy_invalid for approval_windows when startup policy failed to load", async () => {
    const pool = makeMockPool([
      { rows: [] },
      { rows: [] },
      {
        rows: [
          {
            id: manifestId,
            project_id: projectId,
            project_slug: "proj-a",
            release_version: "0.1.0",
            kind: "release_train",
            digest,
            target_sha: manifest.target_sha,
            canonical_json: JSON.stringify(manifest),
          },
        ],
      },
      {
        rows: [
          {
            id: "d0000000-0000-4000-8000-000000000001",
            project_id: projectId,
            manifest_id: manifestId,
            environment: "production",
            decision: "approved",
            target_sha: manifest.target_sha,
            release_manifest_digest: digest,
            pipeline_run_id: "900000001",
            approver_github_user_id: String(
              RELEASE_POLICY_V1_0_3_FIXTURE.approval_channel.allowed_approver_user_ids[0],
            ),
            decided_at: new Date("2026-12-06T06:30:00.000Z"),
          },
        ],
      },
    ]);

    const svc = new ApprovalQueuesService(
      pool,
      testConfig(),
      makePolicyService({ ok: false, reason: "policy_missing", message: "missing" }),
    );

    const res = await svc.getQueuesForOrg(orgId, now);
    expect(ApprovalQueuesResponseSchema.safeParse(res).success).toBe(true);
    expect(res.display_only).toBe(true);
    expect(res.train_window.available).toBe(false);
    expect(res.approval_windows).toHaveLength(1);
    expect(res.approval_windows[0]).toMatchObject({
      manifest_id: manifestId,
      environment: "production",
      eligible: false,
      expires_at: null,
      reasons: ["policy_invalid"],
    });
  });

  it("returns ttl_not_configured and never eligible: true when policy ttl_minutes is null", async () => {
    const pool = makeMockPool([
      { rows: [] },
      { rows: [] },
      {
        rows: [
          {
            id: manifestId,
            project_id: projectId,
            project_slug: "proj-a",
            release_version: "0.1.0",
            kind: "release_train",
            digest,
            target_sha: manifest.target_sha,
            canonical_json: JSON.stringify(manifest),
          },
        ],
      },
      {
        rows: [
          {
            id: "d0000000-0000-4000-8000-000000000001",
            project_id: projectId,
            manifest_id: manifestId,
            environment: "production",
            decision: "approved",
            target_sha: manifest.target_sha,
            release_manifest_digest: digest,
            pipeline_run_id: "900000001",
            approver_github_user_id: String(
              RELEASE_POLICY_V1_0_3_FIXTURE.approval_channel.allowed_approver_user_ids[0],
            ),
            decided_at: new Date("2026-12-06T06:30:00.000Z"),
          },
        ],
      },
    ]);

    const nullTtlPolicy = structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as ReleasePolicyV1_0_3;
    nullTtlPolicy.approval_record.ttl_minutes = null;
    const svc = new ApprovalQueuesService(
      pool,
      testConfig(),
      makePolicyService({ ok: true, policy: nullTtlPolicy, version: "1.0.3" }),
    );

    const res = await svc.getQueuesForOrg(orgId, now);
    expect(ApprovalQueuesResponseSchema.safeParse(res).success).toBe(true);
    expect(res.project_train_overrides).toEqual([]);
    expect(res.approval_windows).toHaveLength(1);
    expect(res.approval_windows[0]!.eligible).toBe(false);
    expect(res.approval_windows[0]!.expires_at).toBeNull();
    expect(res.approval_windows[0]!.reasons).toEqual(["ttl_not_configured"]);
  });

  it("returns global train_window and org-scoped project_train_overrides under 1.0.4 without leaking other orgs or reason", async () => {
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
        project_slug: "proj-a-active",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "SECRET_REASON_ORG_A",
        approved_by: 228839459,
        expires_on: "2027-01-15",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-a-expired",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        reason: "SECRET_REASON_EXPIRED",
        approved_by: 228839459,
        expires_on: "2026-12-28",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-a-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "SECRET_REASON_FROZEN",
        approved_by: 228839459,
        expires_on: "2027-01-20",
      },
      {
        org_slug: "org-b",
        project_slug: "proj-b-only",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "SECRET_REASON_ORG_B",
        approved_by: 228839459,
        expires_on: "2027-01-20",
      },
    ];

    const atDec29 = new Date("2026-12-29T01:00:00.000Z");

    const poolA = makeMockPool([
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [{ slug: "org-a" }] },
    ]);
    const svcA = new ApprovalQueuesService(
      poolA,
      testConfig(),
      makePolicyService({ ok: true, policy: policy104, version: "1.0.4" }),
    );
    const resA = await svcA.getQueuesForOrg(orgId, atDec29);
    expect(ApprovalQueuesResponseSchema.safeParse(resA).success).toBe(true);
    expect(resA.train_window.available).toBe(true);
    expect(resA.train_window.windows?.map((w) => w.execution_time_local)).toEqual([
      "09:00",
      "17:00",
    ]);
    expect(resA.project_train_overrides).toEqual([
      {
        project_slug: "proj-a-active",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        expires_on: "2027-01-15",
        state: "active",
      },
      {
        project_slug: "proj-a-expired",
        max_batches_per_project_per_day: 1,
        windows: ["17:00"],
        expires_on: "2026-12-28",
        state: "expired",
      },
      {
        project_slug: "proj-a-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        expires_on: "2027-01-20",
        state: "frozen",
      },
    ]);
    const serializedA = JSON.stringify(resA);
    expect(serializedA).not.toContain("proj-b-only");
    expect(serializedA).not.toContain("SECRET_REASON");
    expect(serializedA).not.toContain("approved_by");

    const poolMissingOrg = makeMockPool([
      { rows: [] },
      { rows: [] },
      { rows: [] },
      { rows: [] },
    ]);
    const svcMissing = new ApprovalQueuesService(
      poolMissingOrg,
      testConfig(),
      makePolicyService({ ok: true, policy: policy104, version: "1.0.4" }),
    );
    const resMissing = await svcMissing.getQueuesForOrg(orgId, atDec29);
    expect(resMissing.project_train_overrides).toEqual([]);
  });
});
