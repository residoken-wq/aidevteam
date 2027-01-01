import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  computeReleaseManifestDigest,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  attachReleaseTrainManifest,
  createOrg,
  createReleaseManifest,
  openReleaseTrain,
} from "../../src/admin";
import { addToAllowlist, removeFromAllowlist } from "../../src/allowlist";
import { migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

/**
 * deploy/release.sh runs the gate from the NEW image before it migrates, so the gate must work on the schema
 * of the previous release. Production was at 0064 when deployment_records (0067) was added. Fake data only.
 */
const OWNER = 900000921;
const ORG = "org-pre-rec";
const PROJ = "proj-pre-rec";
const RUN = "90000092001";
const manifest: ReleaseManifestV1 = {
  manifest_version: 1,
  project_slug: PROJ,
  release_version: "0.17.0",
  kind: "release_train",
  target_sha: "a".repeat(40),
  images: [
    { name: "api", ref: `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}` },
    { name: "web", ref: `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}` },
  ],
  pipeline_runs: [{ workflow: "ci", run_id: RUN }],
  pull_requests: [901],
  migrations: [],
  rollback_plan: "Roll back image digests.",
  policy_version: "1.0.4",
};
const digest = computeReleaseManifestDigest(manifest);

describe("Deploy gate on a database migrated only to 0064 (GATE-FIX-1)", { timeout: 120_000 }, () => {
  const pool = testPool();
  const tmp = mkdtempSync(path.join(tmpdir(), "gate-pre-rec-"));
  const policyPath = path.join(tmp, "policy.yaml");
  let migDir: string | undefined;

  const gate = () =>
    spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, "../../dist/admin-cli.js"), "release", "gate", ORG, PROJ, digest,
        manifest.target_sha, RUN, manifest.images[0]!.ref, manifest.images[1]!.ref,
      ],
      {
        env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, APPROVAL_POLICY_FILE: policyPath },
        encoding: "utf8",
      },
    );

  beforeAll(async () => {
    const policy = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, Record<string, unknown>>;
    policy.owner_decision!.github_owner_user_id = OWNER;
    policy.owner_decision!.github_owner_username = "test-user-01";
    policy.approval_channel!.allowed_approver_user_ids = [OWNER];
    policy.release_train!.execution_windows_local = ["00:00", "14:00"];
    writeFileSync(policyPath, stringify(policy), "utf8");

    await resetSchema(pool);
    migDir = migrationsDirUpTo("0064");
    await migrateUp(pool, migDir);

    const orgId = await createOrg(pool, ORG, "Org Pre Rec");
    await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'P')", [orgId, PROJ]);
    await addToAllowlist(pool, OWNER, "fake-owner");
    const created = await createReleaseManifest(pool, ORG, PROJ, manifest, OWNER);
    const common = { orgSlug: ORG, projectSlug: PROJ, githubUserId: OWNER, policyFilePath: policyPath };
    const train = await openReleaseTrain(pool, { ...common, window: "00:00" });
    if (train.status !== "opened") throw new Error("expected train opened");
    await attachReleaseTrainManifest(pool, {
      ...common, trainDate: train.trainDate, trainWindow: "00:00", manifestDigest: digest,
    });
    await pool.query(
      `INSERT INTO release_approvals (org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id,
         source_comment_url, decided_at)
       SELECT org_id, project_id, id, 'production', 'approved', target_sha, digest, $2, $3, 900000921, 700921,
              'https://github.com/example-org/example-repo/pull/901#issuecomment-900000921', now()
         FROM release_manifests WHERE id = $1`,
      [created.id, RUN, OWNER],
    );
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    rmSync(tmp, { recursive: true, force: true });
    await pool.end();
  });

  it("passes without the deployment_records table, and again after the remaining migrations", async () => {
    expect(await tableNames(pool)).not.toContain("deployment_records");
    const before = gate();
    expect(before.stderr).toBe("");
    expect(before.stdout).toMatch(/^gate=pass receipt=[0-9a-f-]{36} /);
    expect(before.status).toBe(0);
    const audits = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'release.deploy_gate_checked' AND metadata @> '{\"ok\": true}'",
    );
    expect(audits.rowCount).toBe(1);

    await removeFromAllowlist(pool, OWNER);
    const removed = gate();
    expect(removed.stdout.trim()).toBe("gate=refused reasons=approval:approver_not_in_allowlist");
    expect(removed.status).toBe(1);
    await addToAllowlist(pool, OWNER, "fake-owner");

    await migrateUp(pool);
    expect(await tableNames(pool)).toContain("deployment_records");
    // The release failed after migrating and before its record: the retry still passes.
    expect(gate().stdout).toBe(before.stdout);
  });
});
