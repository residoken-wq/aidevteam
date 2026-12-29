import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  computeReleaseManifestDigest,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  advanceHotfix,
  attachHotfixManifest,
  attachReleaseTrainManifest,
  createOrg,
  createReleaseManifest,
  openHotfix,
  openReleaseTrain,
} from "../../src/admin";
import { addToAllowlist, removeFromAllowlist } from "../../src/allowlist";
import { migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const OWNER_ID = 900000911;
const OTHER_USER_ID = 900000912;
const REVIEWER_ID = 900000913;
const REPO_ID = 700911;
const TARGET_SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const PIPELINE_RUN_ID = "90000091001";
const OTHER_RUN_ID = "90000091002";
const API_REF = `ghcr.io/example-org/aidevteam-api@sha256:${"a".repeat(64)}`;
const WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"b".repeat(64)}`;
const OTHER_WEB_REF = `ghcr.io/example-org/aidevteam-web@sha256:${"c".repeat(64)}`;

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-12-db-"));
  tmpDirs.push(dir);
  return dir;
}

function writeTempPolicy(
  filename: string,
  mutator?: (draft: Record<string, unknown>) => void,
): string {
  const dir = makeTmpDir();
  const filePath = path.join(dir, filename);
  const draft = structuredClone(RELEASE_POLICY_V1_0_4_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = OWNER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [OWNER_ID];
  (draft.release_train as Record<string, unknown>).execution_windows_local = ["00:00", "14:00"];
  mutator?.(draft);
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function writeTempFile(filename: string, content: string): string {
  const dir = makeTmpDir();
  const filePath = path.join(dir, filename);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

function runAdminCli(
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
  const res = spawnSync(process.execPath, [cliPath, ...args], {
    env,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-p612",
    release_version: "0.9.0",
    kind: "release_train",
    target_sha: TARGET_SHA,
    images: [
      { name: "api", ref: API_REF },
      { name: "web", ref: WEB_REF },
    ],
    pipeline_runs: [{ workflow: "ci", run_id: PIPELINE_RUN_ID }],
    pull_requests: [801],
    migrations: [],
    rollback_plan: "Roll back image digests.",
    policy_version: "1.0.4",
    ...overrides,
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

// CLI + DB policy gate suite can exceed 45s on local Windows/WSL2 PostgreSQL under concurrent load.
describe("Policy Gates DB & CLI Integration (P6-12)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgId: string;
  let projApprovedId: string;
  let projUnapprovedId: string;
  let trainManifestId: string;
  let trainManifestDigest: string;
  let trainDate: string;
  let unapprovedTrainDigest: string;
  let unapprovedHotfixDigest: string;
  let approvedHotfixDigest: string;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgId = await createOrg(pool, "org-p612", "Org P6-12");
    projApprovedId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-p612', 'Proj P6-12') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    projUnapprovedId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-p612-noapp', 'Proj P6-12 NoApp') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, OWNER_ID, "fake-owner-p612");
    await addToAllowlist(pool, REVIEWER_ID, "fake-reviewer-p612");
    await addToAllowlist(pool, OTHER_USER_ID, "fake-nonowner-p612");

    const policyPath = writeTempPolicy("setup.yaml");

    // 1. Approved release train in proj-p612
    const trainManifest = makeManifest();
    trainManifestDigest = computeReleaseManifestDigest(trainManifest);
    trainManifestId = (
      await createReleaseManifest(pool, "org-p612", "proj-p612", trainManifest, OWNER_ID)
    ).id;

    const trainOpen = await openReleaseTrain(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      githubUserId: OWNER_ID,
      window: "00:00",
      policyFilePath: policyPath,
    });
    if (trainOpen.status !== "opened") throw new Error("expected train opened");
    trainDate = trainOpen.trainDate;

    await attachReleaseTrainManifest(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      trainDate,
      trainWindow: "00:00",
      manifestDigest: trainManifestDigest,
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });

    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES ($1, $2, $3, 'production', 'approved', $4, $5, $6, $7, $8, $9, $10, now() - interval '5 minutes')`,
      [
        orgId,
        projApprovedId,
        trainManifestId,
        TARGET_SHA,
        trainManifestDigest,
        PIPELINE_RUN_ID,
        OWNER_ID,
        900000901,
        REPO_ID,
        "https://github.com/example-org/example-repo/pull/801#issuecomment-900000901",
      ],
    );

    // 2. Unapproved train and unapproved hotfix in proj-p612-noapp
    const unappTrain = makeManifest({ project_slug: "proj-p612-noapp", release_version: "0.9.1" });
    unapprovedTrainDigest = computeReleaseManifestDigest(unappTrain);
    await createReleaseManifest(pool, "org-p612", "proj-p612-noapp", unappTrain, OWNER_ID);
    const unappOpen = await openReleaseTrain(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      githubUserId: OWNER_ID,
      window: "00:00",
      policyFilePath: policyPath,
    });
    if (unappOpen.status !== "opened") throw new Error("expected unapproved train opened");
    await attachReleaseTrainManifest(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      trainDate: unappOpen.trainDate,
      trainWindow: "00:00",
      manifestDigest: unapprovedTrainDigest,
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });

    const incNoApp = "INC-20261206-901";
    const unappHf = makeManifest({
      project_slug: "proj-p612-noapp",
      release_version: "0.9.2",
      kind: "emergency_hotfix",
      incident_id: incNoApp,
    });
    unapprovedHotfixDigest = computeReleaseManifestDigest(unappHf);
    await createReleaseManifest(pool, "org-p612", "proj-p612-noapp", unappHf, OWNER_ID);
    await openHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      severity: "SEV1",
      justificationText: "SEV1 outage in unapproved hotfix test project.",
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      toState: "HOTFIX_BRANCH",
      evidence: { branch_name: `hotfix/${incNoApp}-fix` },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      toState: "TARGETED_TESTS",
      evidence: { ci_run_id: PIPELINE_RUN_ID, ci_conclusion: "success" },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      toState: "SECURITY_QA_REVIEW",
      evidence: { reviewer_github_user_id: REVIEWER_ID, review_note: "LGTM" },
      githubUserId: REVIEWER_ID,
      policyFilePath: policyPath,
    });
    await attachHotfixManifest(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      manifestDigest: unapprovedHotfixDigest,
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612-noapp",
      incidentId: incNoApp,
      toState: "AWAITING_SEPARATE_OWNER_APPROVAL",
      evidence: { manifest_digest: unapprovedHotfixDigest, rollback_plan_confirmed: true },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });

    // 3. Hotfix manifest in proj-p612 (only train receipt exists, no hotfix receipt)
    const incAppProj = "INC-20261206-902";
    const appProjHf = makeManifest({
      project_slug: "proj-p612",
      release_version: "0.9.3",
      kind: "emergency_hotfix",
      incident_id: incAppProj,
    });
    approvedHotfixDigest = computeReleaseManifestDigest(appProjHf);
    await createReleaseManifest(pool, "org-p612", "proj-p612", appProjHf, OWNER_ID);
    await openHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      severity: "SEV2",
      justificationText: "SEV2 outage for testing hotfix approval isolation.",
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      toState: "HOTFIX_BRANCH",
      evidence: { branch_name: `hotfix/${incAppProj}-fix` },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      toState: "TARGETED_TESTS",
      evidence: { ci_run_id: PIPELINE_RUN_ID, ci_conclusion: "success" },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      toState: "SECURITY_QA_REVIEW",
      evidence: { reviewer_github_user_id: REVIEWER_ID, review_note: "LGTM" },
      githubUserId: REVIEWER_ID,
      policyFilePath: policyPath,
    });
    await attachHotfixManifest(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      manifestDigest: approvedHotfixDigest,
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });
    await advanceHotfix(pool, {
      orgSlug: "org-p612",
      projectSlug: "proj-p612",
      incidentId: incAppProj,
      toState: "AWAITING_SEPARATE_OWNER_APPROVAL",
      evidence: { manifest_digest: approvedHotfixDigest, rollback_plan_confirmed: true },
      githubUserId: OWNER_ID,
      policyFilePath: policyPath,
    });

    expect(projUnapprovedId).toBeTruthy();
  });

  afterAll(() => pool?.end());

  it("[G1] CLI release gate exits 1 with pipeline_run_not_in_manifest when pipelineRunId is not in manifest", () => {
    const policyPath = writeTempPolicy("g1.yaml");
    const res = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        OTHER_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(1);
    expect(res.stdout).toContain("pipeline_run_not_in_manifest");
  });

  it("[G3] CLI release gate exits 1 with approval:approver_not_in_policy when receipt approver is not in allowed_approver_user_ids", () => {
    const policyPath = writeTempPolicy("g3-other-approver.yaml", (draft) => {
      (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
        OTHER_USER_ID,
      ];
    });
    const res = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );

    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("gate=refused reasons=approval:approver_not_in_policy");
  });

  it("[G4] CLI release gate exits 1 on target_sha mismatch, image mismatch, and pipeline_run mismatch independently", () => {
    const policyPath = writeTempPolicy("g4.yaml");

    const shaRes = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        OTHER_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(shaRes.status).toBe(1);
    expect(shaRes.stdout.trim()).toBe(
      "gate=refused reasons=approval:target_sha_changed,target_sha_mismatch",
    );

    const imgRes = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        OTHER_WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(imgRes.status).toBe(1);
    expect(imgRes.stdout.trim()).toBe("gate=refused reasons=image_mismatch");

    const runRes = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        OTHER_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(runRes.status).toBe(1);
    expect(runRes.stdout.trim()).toBe(
      "gate=refused reasons=approval:pipeline_run_changed,pipeline_run_not_in_manifest",
    );
  });

  it("[G5] CLI release gate blocks production with approval:no_approval for both release_train and emergency_hotfix, and blocks train receipt reuse on hotfix", () => {
    const policyPath = writeTempPolicy("g5.yaml");

    const trainNoApp = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612-noapp",
        unapprovedTrainDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(trainNoApp.status).toBe(1);
    expect(trainNoApp.stdout.trim()).toBe("gate=refused reasons=approval:no_approval");

    const hfNoApp = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612-noapp",
        unapprovedHotfixDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(hfNoApp.status).toBe(1);
    expect(hfNoApp.stdout.trim()).toBe("gate=refused reasons=approval:no_approval");

    const hfWithOnlyTrainReceiptInProj = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        approvedHotfixDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(hfWithOnlyTrainReceiptInProj.status).toBe(1);
    expect(hfWithOnlyTrainReceiptInProj.stdout.trim()).toBe(
      "gate=refused reasons=approval:no_approval",
    );
  });

  it("[G6] CLI hotfix open rejects SEV3 and SEV4, train attach rejects emergency_hotfix manifest, and second train same day does not create a second row", async () => {
    const policyPath = writeTempPolicy("g6.yaml");
    const justFile = writeTempFile(
      "just-g6.txt",
      "Non-urgent UI tweak that must wait for daily release train.",
    );

    for (const sev of ["SEV3", "SEV4"]) {
      const res = runAdminCli(
        [
          "release",
          "hotfix",
          "open",
          "org-p612",
          "proj-p612",
          "INC-20261206-909",
          sev,
          justFile,
          String(OWNER_ID),
        ],
        { APPROVAL_POLICY_FILE: policyPath },
      );
      expect(res.status).toBe(1);
      expect(res.stdout).toContain("severity_not_applicable");
    }

    const attachHfToTrain = runAdminCli([
      "release",
      "train",
      "attach",
      "org-p612",
      "proj-p612",
      trainDate,
      approvedHotfixDigest,
      String(OWNER_ID),
    ]);
    expect(attachHfToTrain.status).not.toBe(0);

    const secondTrainOpen = runAdminCli(
      ["release", "train", "open", "org-p612", "proj-p612", String(OWNER_ID), "--window", "00:00"],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(secondTrainOpen.status).toBe(1);
    expect(secondTrainOpen.stdout.trim()).toBe("refused reason=train_window_already_exists");

    const trainRows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM release_trains WHERE project_id = $1 AND train_date = $2::date",
      [projApprovedId, trainDate],
    );
    expect(Number(trainRows.rows[0]!.count)).toBe(1);
  });

  it("[G7] running CLI release gate twice with identical manifest/receipt passes both times (read-only gate; no replay lock)", async () => {
    const policyPath = writeTempPolicy("g7.yaml");
    const args = [
      "release",
      "gate",
      "org-p612",
      "proj-p612",
      trainManifestDigest,
      TARGET_SHA,
      PIPELINE_RUN_ID,
      API_REF,
      WEB_REF,
    ];

    const first = runAdminCli(args, { APPROVAL_POLICY_FILE: policyPath });
    const second = runAdminCli(args, { APPROVAL_POLICY_FILE: policyPath });

    // Observed behavior: checkReleaseGate is read-only and does not consume the receipt,
    // so both invocations exit 0. Recorded as a gap in POLICY_TEST_EVIDENCE.md.
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(first.stdout.trim()).toMatch(/^gate=pass receipt=/);
    expect(second.stdout.trim()).toMatch(/^gate=pass receipt=/);

    const auditCount = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_events WHERE action = 'release.deploy_gate_checked' AND target_id = $1",
      [trainManifestId],
    );
    expect(Number(auditCount.rows[0]!.count)).toBeGreaterThanOrEqual(2);
  });

  // Gap: admin release gate is read-only and does not track consumed receipts/deployments.
  it.skip("[G7] second deploy gate invocation for an already-deployed manifest/receipt is blocked — GAP: checkReleaseGate does not consume receipts", () => {});

  it("[G8] removing Owner from policy allowed_approver_user_ids blocks gate; allowlist remove revokes sessions but does not block gate while still in policy", async () => {
    // 1. Removed from policy allowed_approver_user_ids -> blocked with approval:approver_not_in_policy
    const revokedPolicyPath = writeTempPolicy("g8-revoked-policy.yaml", (draft) => {
      (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
        OTHER_USER_ID,
      ];
    });
    const blockedRes = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: revokedPolicyPath },
    );
    expect(blockedRes.status).toBe(1);
    expect(blockedRes.stdout.trim()).toBe("gate=refused reasons=approval:approver_not_in_policy");

    // 2. allowlist remove revokes login sessions, but checkReleaseGate only checks policy YAML
    const userRow = await pool.query<{ id: string }>(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, 'test-owner-p612') RETURNING id",
      [OWNER_ID],
    );
    await pool.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
      [userRow.rows[0]!.id, Buffer.alloc(32, 7)],
    );

    const removed = await removeFromAllowlist(pool, OWNER_ID);
    expect(removed).toBe(true);

    const activeSessions = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [userRow.rows[0]!.id],
    );
    expect(Number(activeSessions.rows[0]!.count)).toBe(0);

    const validPolicyPath = writeTempPolicy("g8-still-in-policy.yaml");
    const afterAllowlistRemove = runAdminCli(
      [
        "release",
        "gate",
        "org-p612",
        "proj-p612",
        trainManifestDigest,
        TARGET_SHA,
        PIPELINE_RUN_ID,
        API_REF,
        WEB_REF,
      ],
      { APPROVAL_POLICY_FILE: validPolicyPath },
    );
    // Observed behavior: gate still exits 0 when approver remains in policy YAML.
    // Recorded as a gap in POLICY_TEST_EVIDENCE.md.
    expect(afterAllowlistRemove.status).toBe(0);
  });

  // Gap: checkReleaseGate checks policy allowed_approver_user_ids but does not verify user_allowlist.
  it.skip("[G8] allowlist remove blocks deploy gate for receipts from the removed Owner — GAP: checkReleaseGate does not query user_allowlist", () => {});
});
