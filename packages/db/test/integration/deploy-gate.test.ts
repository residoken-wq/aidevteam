import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  computeReleaseManifestDigest,
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  advanceHotfix,
  attachHotfixManifest,
  attachReleaseTrainManifest,
  checkReleaseGate,
  createOrg,
  createReleaseManifest,
  openHotfix,
  openReleaseTrain,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const APPROVER_ID = 900000081;
const REVIEWER_ID = 900000082;
const REPO_ID = 700081;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "0123456789abcdef0123456789abcdef01234568";
const PIPELINE_RUN_ID = "47461651801";
const OTHER_PIPELINE_RUN_ID = "47461651802";
const API_REF = `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`;
const OTHER_WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"c".repeat(64)}`;

const tmpDirs: string[] = [];

function writeTempPolicy(
  filename: string,
  mutator?: (draft: Record<string, unknown>) => void,
  base: Record<string, unknown> = RELEASE_POLICY_V1_0_3_FIXTURE as unknown as Record<string, unknown>,
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-08-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, filename);
  const draft = structuredClone(base);
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = APPROVER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [APPROVER_ID];
  if (draft.policy_version === "1.0.3") {
    // Use 00:00 so CLI wall-clock checks never fail regardless of local time of day.
    (draft.release_train as Record<string, unknown>).execution_windows_local = ["00:00", "14:00"];
  }
  mutator?.(draft);
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-gate",
    release_version: "0.7.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [
      { name: "api", ref: API_REF },
      { name: "web", ref: WEB_REF },
    ],
    pipeline_runs: [{ workflow: "ci", run_id: PIPELINE_RUN_ID }],
    pull_requests: [601],
    migrations: [],
    rollback_plan: "Roll back image digests.",
    policy_version: "1.0.3",
    ...overrides,
  };
}

function runGateCli(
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
  const res = spawnSync(process.execPath, [cliPath, "release", "gate", ...args], {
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

// CLI + DB setup across 39+ migrations can exceed 30s on local Windows/WSL2 PostgreSQL.
describe("deploy gate CLI & DB integration (P6-08)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projBId: string;
  let manifestAId: string;
  let manifestADigest: string;
  let receiptAId: string;
  let hotfixManifestId: string;
  let hotfixManifestDigest: string;
  let hotfixReceiptId: string;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgAId = await createOrg(pool, "org-gate-a", "Org Gate A");
    orgBId = await createOrg(pool, "org-gate-b", "Org Gate B");

    projAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gate', 'Project Gate') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gate', 'Project Gate') RETURNING id",
        [orgBId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, APPROVER_ID, "fake-owner");
    await addToAllowlist(pool, REVIEWER_ID, "fake-reviewer");

    const policyPath = writeTempPolicy("setup-policy.yaml");

    // 1. Release train manifest in Org A + open & attach train + production approval receipt
    const trainManifest = makeManifest();
    manifestADigest = computeReleaseManifestDigest(trainManifest);
    const createdA = await createReleaseManifest(
      pool,
      "org-gate-a",
      "proj-gate",
      trainManifest,
      APPROVER_ID,
    );
    manifestAId = createdA.id;

    const trainRes = await openReleaseTrain(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      githubUserId: APPROVER_ID,
      window: "00:00",
      policyFilePath: policyPath,
    });
    expect(trainRes.status).toBe("opened");
    if (trainRes.status !== "opened") throw new Error("expected train opened");

    await attachReleaseTrainManifest(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      trainDate: trainRes.trainDate,
      trainWindow: "00:00",
      manifestDigest: manifestADigest,
      githubUserId: APPROVER_ID,
    });

    const commentId1 = 900000801;
    const insertedTrainReceipt = await pool.query<{ id: string }>(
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
        commentId1,
        REPO_ID,
        `https://github.com/example-org/example-repo/pull/601#issuecomment-${commentId1}`,
      ],
    );
    receiptAId = insertedTrainReceipt.rows[0]!.id;

    // 2. Emergency hotfix manifest in Org A + advance to AWAITING_SEPARATE_OWNER_APPROVAL + receipt
    const incidentId = "INC-20261206-001";
    const hfManifest = makeManifest({
      release_version: "0.7.1",
      kind: "emergency_hotfix",
      incident_id: incidentId,
    });
    hotfixManifestDigest = computeReleaseManifestDigest(hfManifest);
    const createdHf = await createReleaseManifest(
      pool,
      "org-gate-a",
      "proj-gate",
      hfManifest,
      APPROVER_ID,
    );
    hotfixManifestId = createdHf.id;

    await openHotfix(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      severity: "SEV1",
      justificationText: "SEV1 production database lockout requiring emergency hotfix.",
      githubUserId: APPROVER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      toState: "HOTFIX_BRANCH",
      evidence: { branch_name: `hotfix/${incidentId}-db-fix` },
      githubUserId: APPROVER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      toState: "TARGETED_TESTS",
      evidence: { ci_run_id: PIPELINE_RUN_ID, ci_conclusion: "success" },
      githubUserId: APPROVER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      toState: "SECURITY_QA_REVIEW",
      evidence: { reviewer_github_user_id: REVIEWER_ID, review_note: "Reviewed fix" },
      githubUserId: REVIEWER_ID,
      policyFilePath: policyPath,
    });
    await attachHotfixManifest(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      manifestDigest: hotfixManifestDigest,
      githubUserId: APPROVER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-gate-a",
      projectSlug: "proj-gate",
      incidentId,
      toState: "AWAITING_SEPARATE_OWNER_APPROVAL",
      evidence: { manifest_digest: hotfixManifestDigest, rollback_plan_confirmed: true },
      githubUserId: APPROVER_ID,
      policyFilePath: policyPath,
    });

    const commentId2 = 900000802;
    const insertedHfReceipt = await pool.query<{ id: string }>(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES ($1, $2, $3, 'production', 'approved', $4, $5, $6, $7, $8, $9, $10, now() - interval '5 minutes')
       RETURNING id`,
      [
        orgAId,
        projAId,
        hotfixManifestId,
        TARGET_SHA,
        hotfixManifestDigest,
        PIPELINE_RUN_ID,
        APPROVER_ID,
        commentId2,
        REPO_ID,
        `https://github.com/example-org/example-repo/pull/602#issuecomment-${commentId2}`,
      ],
    );
    hotfixReceiptId = insertedHfReceipt.rows[0]!.id;

    expect(projBId).toBeTruthy();
  });

  afterAll(() => pool?.end());

  it("1. CLI pass (release_train): exits 0, prints single line, writes release.deploy_gate_checked audit", async () => {
    const policyPath = writeTempPolicy("policy-valid.yaml");
    const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
    const stdout = execFileSync(
      process.execPath,
      [
        cliPath,
        "release",
        "gate",
        "org-gate-a",
        "proj-gate",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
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
        `^gate=pass receipt=${receiptAId} expires_at=\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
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
        WHERE action = 'release.deploy_gate_checked' AND org_id = $1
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
        digest: manifestADigest,
        target_sha: TARGET_SHA,
        pipeline_run_id: PIPELINE_RUN_ID,
        images: { api: API_REF, web: WEB_REF },
        ok: true,
        receipt_id: receiptAId,
        reasons: [],
      },
    });
  });

  it("1b. CLI pass (emergency_hotfix): exits 0 with hotfix receipt", () => {
    const policyPath = writeTempPolicy("policy-valid-hf.yaml");
    const res = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        hotfixManifestDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toMatch(
      new RegExp(
        `^gate=pass receipt=${hotfixReceiptId} expires_at=\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
      ),
    );
  });

  it("2. CLI refused: exits 1, prints reasons, and writes audit when SHA/image/run mismatch", async () => {
    const policyPath = writeTempPolicy("policy-valid-refused.yaml");
    const res = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        manifestADigest,
        OTHER_SHA,
        OTHER_PIPELINE_RUN_ID,
        API_REF,
        OTHER_WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(1);
    const lines = res.stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      "gate=refused reasons=approval:pipeline_run_changed,approval:target_sha_changed,image_mismatch,pipeline_run_not_in_manifest,target_sha_mismatch",
    );

    const audits = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE action = 'release.deploy_gate_checked' AND org_id = $1
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    expect(audits.rows[0]!.metadata).toMatchObject({
      digest: manifestADigest,
      target_sha: OTHER_SHA,
      pipeline_run_id: OTHER_PIPELINE_RUN_ID,
      images: { api: API_REF, web: OTHER_WEB_REF },
      ok: false,
      receipt_id: null,
      reasons: [
        "approval:pipeline_run_changed",
        "approval:target_sha_changed",
        "image_mismatch",
        "pipeline_run_not_in_manifest",
        "target_sha_mismatch",
      ],
    });
  });

  it("3. Manifest not found and cross-org manifest isolation both exit 2", () => {
    const policyPath = writeTempPolicy("policy-valid-missing.yaml");

    const unknownDigest = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        `sha256:${"f".repeat(64)}`,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(unknownDigest.status).toBe(2);

    // Org B cannot see Org A's manifest
    const otherOrg = runGateCli(
      [
        "org-gate-b",
        "proj-gate",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(otherOrg.status).toBe(2);
  });

  it("4. Missing or unsupported policy exits 3 with gate=refused reasons=...", () => {
    const missing = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: "/nonexistent/p6-08/approval-policy.yaml" },
    );
    expect(missing.status).toBe(3);
    expect(missing.stdout.trim()).toBe("gate=refused reasons=policy_missing");

    const oldPolicy = writeTempPolicy(
      "policy-1.0.2.yaml",
      undefined,
      RELEASE_POLICY_V1_0_2_FIXTURE as unknown as Record<string, unknown>,
    );
    const unsupported = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: oldPolicy },
    );
    expect(unsupported.status).toBe(3);
    expect(unsupported.stdout.trim()).toBe("gate=refused reasons=policy_version_unsupported");
  });

  it("5. Invalid CLI arguments exit 2", () => {
    const policyPath = writeTempPolicy("policy-valid-args.yaml");

    const badCount = runGateCli(["org-gate-a", "proj-gate"], {
      APPROVAL_POLICY_FILE: policyPath,
    });
    expect(badCount.status).toBe(2);

    const taggedImage = runGateCli(
      [
        "org-gate-a",
        "proj-gate",
        manifestADigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        "ghcr.io/example-org/aidevteam-api:latest",
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(taggedImage.status).toBe(2);
  });

  it("6. checkReleaseGate refuses when Org B has manifest copy but no Org B approval/train", async () => {
    const policyPath = writeTempPolicy("policy-org-b.yaml");
    await createReleaseManifest(pool, "org-gate-b", "proj-gate", makeManifest(), APPROVER_ID);

    const outcome = await checkReleaseGate(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate",
      manifestDigest: manifestADigest,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      apiImage: API_REF,
      webImage: WEB_REF,
      policyFilePath: policyPath,
    });

    expect(outcome).toEqual({
      status: "checked",
      result: {
        ok: false,
        reasons: ["approval:no_approval", "train_missing"],
      },
    });
  });

  it("7. v1.0.3 gate blocks deploy earlier than window - 15 minutes and allows within tolerance", async () => {
    const policy103Path = writeTempPolicy(
      "policy-103-tol.yaml",
      (draft) => {
        (draft.release_train as Record<string, unknown>).execution_windows_local = ["09:00", "14:00"];
        (draft.release_train as Record<string, unknown>).early_deploy_tolerance_minutes = 15;
      },
      RELEASE_POLICY_V1_0_3_FIXTURE as unknown as Record<string, unknown>,
    );

    await pool.query(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gate-tol', 'Project Gate Tol')",
      [orgBId],
    );
    const tolManifest = makeManifest({ project_slug: "proj-gate-tol", release_version: "0.7.2" });
    const tolDigest = computeReleaseManifestDigest(tolManifest);
    const createdTol = await createReleaseManifest(
      pool,
      "org-gate-b",
      "proj-gate-tol",
      tolManifest,
      APPROVER_ID,
    );

    const fixedDateNow = new Date("2026-12-09T01:00:00.000Z"); // 08:00 +07 on 2026-12-09
    // Open 14:00 as unattached first to also verify (manifest_id = $4) DESC NULLS LAST picks 09:00 attached row
    const train1400 = await openReleaseTrain(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate-tol",
      githubUserId: APPROVER_ID,
      window: "14:00",
      policyFilePath: policy103Path,
      now: fixedDateNow,
    });
    expect(train1400.status).toBe("opened");

    const train0900 = await openReleaseTrain(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate-tol",
      githubUserId: APPROVER_ID,
      window: "09:00",
      policyFilePath: policy103Path,
      now: fixedDateNow,
    });
    expect(train0900.status).toBe("opened");
    if (train0900.status !== "opened") throw new Error("expected train opened");

    await attachReleaseTrainManifest(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate-tol",
      trainDate: train0900.trainDate,
      trainWindow: "09:00",
      manifestDigest: tolDigest,
      githubUserId: APPROVER_ID,
    });

    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) SELECT $1, id, $2, 'production', 'approved', $3, $4, $5, $6, $7, $8, $9, $10::timestamptz
         FROM projects WHERE org_id = $1 AND slug = 'proj-gate-tol'`,
      [
        orgBId,
        createdTol.id,
        TARGET_SHA,
        tolDigest,
        PIPELINE_RUN_ID,
        APPROVER_ID,
        900000809,
        REPO_ID,
        "https://github.com/example-org/example-repo/pull/609#issuecomment-900000809",
        "2026-12-09T01:00:00.000Z",
      ],
    );

    const tooEarly = await checkReleaseGate(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate-tol",
      manifestDigest: tolDigest,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      apiImage: API_REF,
      webImage: WEB_REF,
      policyFilePath: policy103Path,
      now: new Date("2026-12-09T01:44:59.999Z"), // 08:44:59.999 +07 (< 09:00 - 15m)
    });
    expect(tooEarly).toEqual({
      status: "checked",
      result: {
        ok: false,
        reasons: ["deploy_before_train_window"],
      },
    });

    const withinTolerance = await checkReleaseGate(pool, {
      orgSlug: "org-gate-b",
      projectSlug: "proj-gate-tol",
      manifestDigest: tolDigest,
      targetSha: TARGET_SHA,
      pipelineRunId: PIPELINE_RUN_ID,
      apiImage: API_REF,
      webImage: WEB_REF,
      policyFilePath: policy103Path,
      now: new Date("2026-12-09T01:45:00.000Z"), // 08:45:00 +07 (== 09:00 - 15m)
    });
    expect(withinTolerance.status).toBe("checked");
    if (withinTolerance.status === "checked") {
      expect(withinTolerance.result.ok).toBe(true);
    }
  });
});
