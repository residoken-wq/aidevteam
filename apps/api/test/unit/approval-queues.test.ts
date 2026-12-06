import {
  ApprovalQueuesResponseSchema,
  RELEASE_POLICY_V1_0_2_FIXTURE,
  computeReleaseManifestDigest,
  type ParseReleasePolicyResult,
  type ReleaseManifestV1,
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
    policy_version: "1.0.2",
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
              RELEASE_POLICY_V1_0_2_FIXTURE.approval_channel.allowed_approver_user_ids[0],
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
              RELEASE_POLICY_V1_0_2_FIXTURE.approval_channel.allowed_approver_user_ids[0],
            ),
            decided_at: new Date("2026-12-06T06:30:00.000Z"),
          },
        ],
      },
    ]);

    const nullTtlPolicy = {
      ...RELEASE_POLICY_V1_0_2_FIXTURE,
      approval_record: {
        ...RELEASE_POLICY_V1_0_2_FIXTURE.approval_record,
        ttl_minutes: null,
      },
    };
    const svc = new ApprovalQueuesService(
      pool,
      testConfig(),
      makePolicyService({ ok: true, policy: nullTtlPolicy, version: "1.0.2" }),
    );

    const res = await svc.getQueuesForOrg(orgId, now);
    expect(ApprovalQueuesResponseSchema.safeParse(res).success).toBe(true);
    expect(res.approval_windows).toHaveLength(1);
    expect(res.approval_windows[0]!.eligible).toBe(false);
    expect(res.approval_windows[0]!.expires_at).toBeNull();
    expect(res.approval_windows[0]!.reasons).toEqual(["ttl_not_configured"]);
  });
});
