import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  computeReleaseManifestDigest,
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { checkReleaseEligibility, createOrg, createReleaseManifest } from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const APPROVER_ID = 900000041;
const OTHER_APPROVER_ID = 900000042;
const REPO_ID = 700041;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234568";
const PIPELINE_RUN_ID = "47461651176";
const OTHER_PIPELINE_RUN_ID = "47461651177";
const IMG_DIGEST = `sha256:${"a".repeat(64)}`;

const tmpDirs: string[] = [];
function writeTempPolicy(filename: string, mutator?: (draft: Record<string, unknown>) => void): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-09-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, filename);
  const draft = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = APPROVER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [APPROVER_ID];
  mutator?.(draft);
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function makeManifest(projectSlug = "proj-elig"): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: projectSlug,
    release_version: "0.5.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@${IMG_DIGEST}` }],
    pipeline_runs: [{ workflow: "ci", run_id: PIPELINE_RUN_ID }],
    pull_requests: [201],
    migrations: [],
    rollback_plan: "Roll back image digest.",
    policy_version: "1.0.4",
  };
}

function runEligibilityCli(
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL,
  };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) {
      delete env[k];
    } else {
      env[k] = v;
    }
  }
  const res = spawnSync(process.execPath, [cliPath, "release", "eligibility", ...args], {
    env,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

// CLI + DB suite can exceed 30s on local Windows/WSL2 PostgreSQL under concurrent load.
describe("release approval eligibility CLI & DB integration (P6-09)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projBId: string;
  let manifestAId: string;
  let manifestADigest: string;
  let receiptAId: string;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgAId = await createOrg(pool, "org-elig-a", "Org Elig A");
    orgBId = await createOrg(pool, "org-elig-b", "Org Elig B");

    projAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-elig', 'Project Elig') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-elig', 'Project Elig') RETURNING id",
        [orgBId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, APPROVER_ID, "fake-owner");

    const manifest = makeManifest("proj-elig");
    manifestADigest = computeReleaseManifestDigest(manifest);
    const createdA = await createReleaseManifest(pool, "org-elig-a", "proj-elig", manifest, APPROVER_ID);
    manifestAId = createdA.id;
    await createReleaseManifest(pool, "org-elig-b", "proj-elig", manifest, APPROVER_ID);

    // Insert immutable approval receipt in Org A (approved 5 minutes ago)
    const commentId = 800000001;
    const commentUrl = `https://github.com/example-org/example-repo/pull/201#issuecomment-${commentId}`;
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES ($1, $2, $3, 'production', 'approved', $4, $5, $6, $7, $8, $9, $10, now() - interval '5 minutes')
       RETURNING id`,
      [
        orgAId,
        projAId,
        manifestAId,
        TARGET_SHA,
        manifestADigest,
        PIPELINE_RUN_ID,
        APPROVER_ID,
        commentId,
        REPO_ID,
        commentUrl,
      ],
    );
    receiptAId = inserted.rows[0]!.id;
    expect(projBId).toBeTruthy();
  });

  afterAll(() => pool?.end());

  it("1. CLI eligible: exits 0, prints single line, and writes release.eligibility_checked audit", async () => {
    const policyPath = writeTempPolicy("policy-valid.yaml");
    const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
    const stdout = execFileSync(
      process.execPath,
      [
        cliPath,
        "release",
        "eligibility",
        "org-elig-a",
        "proj-elig",
        "production",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
      ],
      {
        env: {
          ...process.env,
          DATABASE_URL: process.env.TEST_DATABASE_URL,
          APPROVAL_POLICY_FILE: policyPath,
        },
        encoding: "utf8",
      },
    );

    const lines = stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(
        `^eligible=true receipt=${receiptAId} approver=${APPROVER_ID} expires_at=\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
      ),
    );

    const audits = await pool.query<{
      org_id: string;
      target_type: string;
      target_id: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT org_id, target_type, target_id, metadata
         FROM audit_events
        WHERE action = 'release.eligibility_checked' AND org_id = $1
        ORDER BY id DESC
        LIMIT 1`,
      [orgAId],
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0]).toMatchObject({
      org_id: orgAId,
      target_type: "release_manifest",
      target_id: manifestAId,
      metadata: {
        source: "cli",
        environment: "production",
        digest: manifestADigest,
        target_sha: TARGET_SHA,
        pipeline_run_id: PIPELINE_RUN_ID,
        eligible: true,
        reasons: [],
      },
    });
  });

  it("2. CLI not eligible: exits 1, prints reasons, and writes audit", async () => {
    const policyPath = writeTempPolicy("policy-valid.yaml");
    const res = runEligibilityCli(
      [
        "org-elig-a",
        "proj-elig",
        "production",
        manifestADigest,
        OTHER_SHA,
        OTHER_PIPELINE_RUN_ID,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(1);
    const lines = res.stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe("eligible=false reasons=pipeline_run_changed,target_sha_changed");

    const audits = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE action = 'release.eligibility_checked' AND org_id = $1
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    expect(audits.rows[0]!.metadata).toMatchObject({
      environment: "production",
      digest: manifestADigest,
      target_sha: OTHER_SHA,
      pipeline_run_id: OTHER_PIPELINE_RUN_ID,
      eligible: false,
      reasons: ["pipeline_run_changed", "target_sha_changed"],
    });
  });

  it("3. Other org cannot see Org A receipts and returns no_approval", async () => {
    const policyPath = writeTempPolicy("policy-valid.yaml");
    const res = runEligibilityCli(
      [
        "org-elig-b",
        "proj-elig",
        "production",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("eligible=false reasons=no_approval");

    const audits = await pool.query<{ org_id: string; metadata: Record<string, unknown> }>(
      `SELECT org_id, metadata FROM audit_events
        WHERE action = 'release.eligibility_checked' AND org_id = $1
        ORDER BY id DESC LIMIT 1`,
      [orgBId],
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0]!.metadata).toMatchObject({
      eligible: false,
      reasons: ["no_approval"],
    });
  });

  it("4. Missing policy file returns exit 3 with eligible=false reasons=policy_missing", () => {
    const res = runEligibilityCli(
      [
        "org-elig-a",
        "proj-elig",
        "production",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
      ],
      { APPROVAL_POLICY_FILE: "/nonexistent/p6-09/approval-policy.yaml" },
    );

    expect(res.status).toBe(3);
    expect(res.stdout.trim()).toBe("eligible=false reasons=policy_missing");
  });

  it("5. Unsupported policy version (1.0.1, archived 1.0.2, archived 1.0.3) returns exit 3 with policy_version_unsupported", () => {
    for (const ver of ["1.0.1", "1.0.2", "1.0.3"] as const) {
      const oldPolicyPath = writeTempPolicy(`policy-${ver}.yaml`, (draft) => {
        if (ver === "1.0.2") {
          Object.assign(draft, structuredClone(RELEASE_POLICY_V1_0_2_FIXTURE));
          (draft.owner_decision as Record<string, unknown>).github_owner_user_id = APPROVER_ID;
          (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
          (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
            APPROVER_ID,
          ];
        } else if (ver === "1.0.3") {
          Object.assign(draft, structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE));
          (draft.owner_decision as Record<string, unknown>).github_owner_user_id = APPROVER_ID;
          (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
          (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
            APPROVER_ID,
          ];
        } else {
          draft.policy_version = ver;
        }
      });
      const res = runEligibilityCli(
        [
          "org-elig-a",
          "proj-elig",
          "production",
          manifestADigest,
          TARGET_SHA,
          PIPELINE_RUN_ID,
        ],
        { APPROVAL_POLICY_FILE: oldPolicyPath },
      );

      expect(res.status).toBe(3);
      expect(res.stdout.trim()).toBe("eligible=false reasons=policy_version_unsupported");
    }
  });

  it("6. Invalid CLI arguments return exit 2", () => {
    const policyPath = writeTempPolicy("policy-valid.yaml");
    const badEnv = runEligibilityCli(
      ["org-elig-a", "proj-elig", "staging", manifestADigest, TARGET_SHA, PIPELINE_RUN_ID],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(badEnv.status).toBe(2);

    const badCount = runEligibilityCli(["org-elig-a", "proj-elig"], {
      APPROVAL_POLICY_FILE: policyPath,
    });
    expect(badCount.status).toBe(2);
  });

  it("7. Receipt from approver outside policy allowed_approver_user_ids is rejected with approver_not_in_policy", async () => {
    const policyPath = writeTempPolicy("policy-different-approver.yaml", (draft) => {
      (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
        OTHER_APPROVER_ID,
      ];
    });
    const outcome = await checkReleaseEligibility(pool, {
      orgSlug: "org-elig-a",
      projectSlug: "proj-elig",
      environment: "production",
      manifestDigest: manifestADigest,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      policyFilePath: policyPath,
    });

    expect(outcome).toEqual({
      status: "checked",
      result: {
        eligible: false,
        reasons: ["approver_not_in_policy"],
      },
    });
  });
});
