import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  RELEASE_POLICY_V1_0_3_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  advanceHotfix,
  createOrg,
  createReleaseManifest,
  listHotfixes,
  openHotfix,
  showHotfix,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const ALLOWLISTED_USER_ID = 900000061;
const REVIEWER_USER_ID = 900000062;
const NON_ALLOWLISTED_USER_ID = 900000069;
const REPO_ID = 700061;
const INCIDENT_ID = "INC-20990101-001";
const INCIDENT_ID_2 = "INC-20990101-002";
const INCIDENT_ID_3 = "INC-20990101-003";
const SHA_1 = "0123456789abcdef0123456789abcdef01234567";
const SHA_2 = "fedcba9876543210fedcba9876543210fedcba98";
const IMG_DIGEST = `sha256:${"a".repeat(64)}`;
const BACKUP_SHA256 = "c".repeat(64);
const CI_RUN_ID = "900064001";
const JUSTIFICATION = "SEV1 payment gateway outage affecting checkout across production.";

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-04-"));
  tmpDirs.push(dir);
  return dir;
}

function writeTempPolicy(
  filename: string,
  mutator?: (draft: Record<string, unknown>) => void,
): string {
  const dir = makeTempDir();
  const filePath = path.join(dir, filename);
  const draft = structuredClone(RELEASE_POLICY_V1_0_3_FIXTURE) as unknown as Record<string, unknown>;
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = ALLOWLISTED_USER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
    ALLOWLISTED_USER_ID,
  ];
  mutator?.(draft);
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function writeTempFile(filename: string, content: string): string {
  const dir = makeTempDir();
  const filePath = path.join(dir, filename);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-hf-a",
    release_version: "0.6.1",
    kind: "emergency_hotfix",
    incident_id: INCIDENT_ID,
    target_sha: SHA_1,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@${IMG_DIGEST}` }],
    pipeline_runs: [{ workflow: "ci", run_id: CI_RUN_ID }],
    pull_requests: [501],
    migrations: [],
    rollback_plan: "Roll back API image digest and restore pre-deploy DB dump.",
    policy_version: "1.0.3",
    ...overrides,
  };
}

function runHotfixCli(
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
  const res = spawnSync(process.execPath, [cliPath, "release", "hotfix", ...args], {
    env,
    encoding: "utf8",
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function pgCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("hotfixes migration up -> down -> up (P6-04)", { timeout: 120_000 }, () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
  });
  afterAll(() => pool?.end());

  it("supports up -> down -> up for 0034_hotfixes", async () => {
    const all = loadMigrations();
    const target = all.find((m) => m.name === "hotfixes");
    expect(target).toBeDefined();

    const versions = all.map((m) => m.version);
    const targetIdx = versions.indexOf(target!.version);
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);
    const stepsDown = versions.length - targetIdx;

    const tblUp = await pool.query<{ exists: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfixes')
         AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfix_events')
       ) AS exists`,
    );
    expect(tblUp.rows[0]!.exists).toBe(true);

    const rolledBack = await migrateDown(pool, stepsDown);
    expect(rolledBack[rolledBack.length - 1]).toBe(target!.version);

    const tblDown = await pool.query<{ exists: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfixes')
         OR EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfix_events')
       ) AS exists`,
    );
    expect(tblDown.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(versions.slice(targetIdx));

    const tblReUp = await pool.query<{ exists: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfixes')
         AND EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'hotfix_events')
       ) AS exists`,
    );
    expect(tblReUp.rows[0]!.exists).toBe(true);
  });
});

// CLI + DB workflow tests can exceed 30s on local Windows/WSL2 PostgreSQL.
describe("hotfixes CLI, workflow, and DB constraints (P6-04)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projA2Id: string;
  let projBId: string;
  let hotfixManifestA: { id: string; digest: string };
  let trainManifestA: { id: string; digest: string };
  let policyPath: string;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgAId = await createOrg(pool, "org-hf-a", "Org Hotfix A");
    orgBId = await createOrg(pool, "org-hf-b", "Org Hotfix B");

    projAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-hf-a', 'Project HF A') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projA2Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-hf-a2', 'Project HF A2') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-hf-b', 'Project HF B') RETURNING id",
        [orgBId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, ALLOWLISTED_USER_ID, "fake-hotfix-operator");
    await addToAllowlist(pool, REVIEWER_USER_ID, "fake-hotfix-reviewer");

    hotfixManifestA = await createReleaseManifest(
      pool,
      "org-hf-a",
      "proj-hf-a",
      makeManifest(),
      ALLOWLISTED_USER_ID,
    );
    trainManifestA = await createReleaseManifest(
      pool,
      "org-hf-a",
      "proj-hf-a",
      makeManifest({
        kind: "release_train",
        incident_id: undefined,
        release_version: "0.6.0",
        target_sha: SHA_2,
      }),
      ALLOWLISTED_USER_ID,
    );

    await pool.query(
      "INSERT INTO github_repositories (id, full_name, private) VALUES ($1, 'example-org/proj-hf-a', true)",
      [REPO_ID],
    );
    await pool.query(
      "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)",
      [orgAId, projAId, REPO_ID],
    );

    expect(projA2Id).toBeTruthy();
    expect(projBId).toBeTruthy();
  });

  afterAll(() => pool?.end());

  it("1. exits 3 when policy fails to load, refuses SEV3, and walks open -> AWAITING_SEPARATE_OWNER_APPROVAL with events + audits", async () => {
    policyPath = writeTempPolicy("policy-valid.yaml");
    const justFile = writeTempFile("just.txt", JUSTIFICATION);

    // Policy missing -> exit 3
    const badPolicy = runHotfixCli(
      ["open", "org-hf-a", "proj-hf-a", INCIDENT_ID, "SEV1", justFile, String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: "/nonexistent/p6-04/policy.yaml" },
    );
    expect(badPolicy.status).toBe(3);

    // Non-allowlisted user rejected
    await expect(
      openHotfix(pool, {
        orgSlug: "org-hf-a",
        projectSlug: "proj-hf-a",
        incidentId: INCIDENT_ID,
        severity: "SEV1",
        justificationText: JUSTIFICATION,
        githubUserId: NON_ALLOWLISTED_USER_ID,
        policyFilePath: policyPath,
      }),
    ).rejects.toThrow(/allowlist/);

    // SEV3 refused and audited
    const sev3Res = runHotfixCli(
      ["open", "org-hf-a", "proj-hf-a", INCIDENT_ID, "SEV3", justFile, String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(sev3Res.status).toBe(1);
    expect(sev3Res.stdout).toContain("severity_not_applicable");

    // Open SEV1 via CLI
    const opened = runHotfixCli(
      ["open", "org-hf-a", "proj-hf-a", INCIDENT_ID, "SEV1", justFile, String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(opened.status).toBe(0);
    expect(opened.stdout.trim()).toMatch(
      new RegExp(
        `^opened hotfix=[0-9a-f-]+ incident=${INCIDENT_ID} severity=SEV1 state=INCIDENT_CONFIRMED\\nnotification=queued$`,
      ),
    );

    // Advance -> HOTFIX_BRANCH
    const branchFile = writeTempFile(
      "branch.json",
      JSON.stringify({ branch_name: `hotfix/${INCIDENT_ID}-fix-gateway` }),
    );
    const stepBranch = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "HOTFIX_BRANCH",
        branchFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepBranch.status).toBe(0);
    expect(stepBranch.stdout.trim()).toContain("from=INCIDENT_CONFIRMED to=HOTFIX_BRANCH");

    // Advance -> TARGETED_TESTS
    const testsFile = writeTempFile(
      "tests.json",
      JSON.stringify({ ci_run_id: CI_RUN_ID, ci_conclusion: "success" }),
    );
    const stepTests = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "TARGETED_TESTS",
        testsFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepTests.status).toBe(0);

    // Advance -> SECURITY_QA_REVIEW
    const reviewFile = writeTempFile(
      "review.json",
      JSON.stringify({ reviewer_github_user_id: REVIEWER_USER_ID, review_note: "Targeted fix LGTM" }),
    );
    const stepReview = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "SECURITY_QA_REVIEW",
        reviewFile,
        String(REVIEWER_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepReview.status).toBe(0);

    // Attaching release_train manifest refused
    const attachTrain = runHotfixCli(
      [
        "attach-manifest",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        trainManifestA.digest,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(attachTrain.status).toBe(1);
    expect(attachTrain.stdout).toContain("manifest_kind_not_hotfix");

    // Attach valid emergency_hotfix manifest
    const attachOk = runHotfixCli(
      [
        "attach-manifest",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        hotfixManifestA.digest,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(attachOk.status).toBe(0);
    expect(attachOk.stdout).toContain(`manifest=${hotfixManifestA.digest}`);

    // Advance -> AWAITING_SEPARATE_OWNER_APPROVAL
    const awaitFile = writeTempFile("await.json", JSON.stringify({ rollback_plan_confirmed: true }));
    const stepAwait = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "AWAITING_SEPARATE_OWNER_APPROVAL",
        awaitFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepAwait.status).toBe(0);

    // Verify 5 events (open + 4 transitions) and matching audit rows
    const shown = await showHotfix(pool, "org-hf-a", "proj-hf-a", INCIDENT_ID);
    expect(shown.state).toBe("AWAITING_SEPARATE_OWNER_APPROVAL");
    expect(shown.branchName).toBe(`hotfix/${INCIDENT_ID}-fix-gateway`);
    expect(shown.manifestDigest).toBe(hotfixManifestA.digest);
    expect(shown.events.map((e) => `${e.fromState ?? "null"}->${e.toState}`)).toEqual([
      "null->INCIDENT_CONFIRMED",
      "INCIDENT_CONFIRMED->HOTFIX_BRANCH",
      "HOTFIX_BRANCH->TARGETED_TESTS",
      "TARGETED_TESTS->SECURITY_QA_REVIEW",
      "SECURITY_QA_REVIEW->AWAITING_SEPARATE_OWNER_APPROVAL",
    ]);

    const audits = await pool.query<{ action: string; count: string }>(
      `SELECT action, count(*)::text AS count
         FROM audit_events
        WHERE org_id = $1
          AND action IN (
            'release.hotfix_opened',
            'release.hotfix_advanced',
            'release.hotfix_manifest_attached',
            'release.hotfix_refused'
          )
        GROUP BY action`,
      [orgAId],
    );
    const counts = Object.fromEntries(audits.rows.map((r) => [r.action, Number(r.count)]));
    expect(counts["release.hotfix_opened"]).toBe(1);
    expect(counts["release.hotfix_advanced"]).toBe(4);
    expect(counts["release.hotfix_manifest_attached"]).toBe(1);
    expect(counts["release.hotfix_refused"]).toBeGreaterThanOrEqual(2);
  });

  it("2. rejects oversized/unknown-key evidence and requires exact hotfix digest production approval before PRODUCTION_DEPLOY", async () => {
    policyPath = writeTempPolicy("policy-deploy.yaml");

    // Oversized (> 16 KiB) evidence rejected
    const bigFile = writeTempFile("big.json", JSON.stringify({ backup_file: "x".repeat(17 * 1024) }));
    const bigRes = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "PRODUCTION_DEPLOY",
        bigFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(bigRes.status).toBe(2);

    // Unknown evidence key rejected
    const unknownKeyRes = await advanceHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a",
      incidentId: INCIDENT_ID,
      toState: "PRODUCTION_DEPLOY",
      evidence: {
        backup_file: "backup.dump",
        backup_sha256: BACKUP_SHA256,
        owner_approval_valid: true,
      },
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(unknownKeyRes).toEqual({ status: "refused", reasons: ["unknown_evidence_key"] });

    // Production receipt for release_train manifest (different digest) does NOT satisfy PRODUCTION_DEPLOY
    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision,
         target_sha, release_manifest_digest, pipeline_run_id,
         approver_github_user_id, source_comment_id, source_comment_url, source_repo_id, decided_at
       ) VALUES ($1, $2, $3, 'production', 'approved', $4, $5, $6, $7, $8, $9, $10, now())`,
      [
        orgAId,
        projAId,
        trainManifestA.id,
        SHA_1,
        trainManifestA.digest,
        CI_RUN_ID,
        ALLOWLISTED_USER_ID,
        880001,
        "https://github.com/example-org/proj-hf-a/pull/1#issuecomment-880001",
        REPO_ID,
      ],
    );

    const wrongReceiptDeploy = await advanceHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a",
      incidentId: INCIDENT_ID,
      toState: "PRODUCTION_DEPLOY",
      evidence: {
        backup_file: "backup-20990101.dump",
        backup_sha256: BACKUP_SHA256,
      },
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(wrongReceiptDeploy.status).toBe("refused");
    if (wrongReceiptDeploy.status === "refused") {
      expect(wrongReceiptDeploy.reasons).toContain("manifest_changed");
    }

    // Separate production receipt matching exact hotfix manifest digest -> PRODUCTION_DEPLOY succeeds
    await pool.query(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision,
         target_sha, release_manifest_digest, pipeline_run_id,
         approver_github_user_id, source_comment_id, source_comment_url, source_repo_id, decided_at
       ) VALUES ($1, $2, $3, 'production', 'approved', $4, $5, $6, $7, $8, $9, $10, now())`,
      [
        orgAId,
        projAId,
        hotfixManifestA.id,
        SHA_1,
        hotfixManifestA.digest,
        CI_RUN_ID,
        ALLOWLISTED_USER_ID,
        880002,
        "https://github.com/example-org/proj-hf-a/pull/2#issuecomment-880002",
        REPO_ID,
      ],
    );

    const deployOk = await advanceHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a",
      incidentId: INCIDENT_ID,
      toState: "PRODUCTION_DEPLOY",
      evidence: {
        backup_file: "backup-20990101.dump",
        backup_sha256: BACKUP_SHA256,
      },
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(deployOk.status).toBe("advanced");

    // Advance -> HEALTHCHECK -> INCIDENT_POSTMORTEM via CLI
    const hcFile = writeTempFile(
      "healthcheck.json",
      JSON.stringify({ healthcheck_note: "Smoke and /healthz 200 OK", healthcheck_passed: true }),
    );
    const stepHc = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "HEALTHCHECK",
        hcFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepHc.status).toBe(0);

    const pmFile = writeTempFile(
      "postmortem.json",
      JSON.stringify({
        postmortem_note: "Root cause fixed and regression tests scheduled.",
        incident_report_ref: `docs/incidents/${INCIDENT_ID}.md`,
      }),
    );
    const stepPm = runHotfixCli(
      [
        "advance",
        "org-hf-a",
        "proj-hf-a",
        INCIDENT_ID,
        "INCIDENT_POSTMORTEM",
        pmFile,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policyPath },
    );
    expect(stepPm.status).toBe(0);

    const showCli = runHotfixCli(["show", "org-hf-a", "proj-hf-a", INCIDENT_ID]);
    expect(showCli.status).toBe(0);
    expect(showCli.stdout).toContain(`incident=${INCIDENT_ID} severity=SEV1 state=INCIDENT_POSTMORTEM`);
    expect(showCli.stdout).toContain("events=8");

    const listCli = runHotfixCli(["list", "org-hf-a", "proj-hf-a"]);
    expect(listCli.status).toBe(0);
    expect(listCli.stdout).toContain(`incident=${INCIDENT_ID}`);
  });

  it("3. enforces DB triggers: blocks skipping states, release_train manifest, immutable identity, DELETE on hotfixes, UPDATE/DELETE on hotfix_events", async () => {
    policyPath = writeTempPolicy("policy-triggers.yaml");
    const shown = await showHotfix(pool, "org-hf-a", "proj-hf-a", INCIDENT_ID);

    // Cannot regress from INCIDENT_POSTMORTEM in SQL
    let skipErr: unknown;
    try {
      await pool.query("UPDATE hotfixes SET state = 'HEALTHCHECK' WHERE id = $1", [shown.id]);
    } catch (err) {
      skipErr = err;
    }
    expect(skipErr).toBeDefined();
    expect(pgCode(skipErr)).toBe("23514");

    // Cannot cancel from INCIDENT_POSTMORTEM in SQL
    let cancelErr: unknown;
    try {
      await pool.query("UPDATE hotfixes SET state = 'CANCELLED' WHERE id = $1", [shown.id]);
    } catch (err) {
      cancelErr = err;
    }
    expect(cancelErr).toBeDefined();
    expect(pgCode(cancelErr)).toBe("23514");

    // Cannot attach a release_train manifest via direct SQL on a newly opened hotfix
    const openSecond = await openHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a",
      incidentId: INCIDENT_ID_2,
      severity: "SEV2",
      justificationText: JUSTIFICATION,
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(openSecond.status).toBe("opened");
    if (openSecond.status === "opened") {
      let trainManifestErr: unknown;
      try {
        await pool.query("UPDATE hotfixes SET manifest_id = $1 WHERE id = $2", [
          trainManifestA.id,
          openSecond.id,
        ]);
      } catch (err) {
        trainManifestErr = err;
      }
      expect(trainManifestErr).toBeDefined();
      expect(pgCode(trainManifestErr)).toBe("23514");

      let skipStepErr: unknown;
      try {
        await pool.query("UPDATE hotfixes SET state = 'TARGETED_TESTS', branch_name = $1 WHERE id = $2", [
          `hotfix/${INCIDENT_ID_2}-x`,
          openSecond.id,
        ]);
      } catch (err) {
        skipStepErr = err;
      }
      expect(skipStepErr).toBeDefined();
      expect(pgCode(skipStepErr)).toBe("23514");

      const cancelBeforeDeploy = await advanceHotfix(pool, {
        orgSlug: "org-hf-a",
        projectSlug: "proj-hf-a",
        incidentId: INCIDENT_ID_2,
        toState: "CANCELLED",
        evidence: { cancel_reason: "False positive alert after triage" },
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: policyPath,
      });
      expect(cancelBeforeDeploy.status).toBe("advanced");
    }

    // Cannot mutate incident_id in SQL
    let idErr: unknown;
    try {
      await pool.query("UPDATE hotfixes SET incident_id = $1 WHERE id = $2", [INCIDENT_ID_2, shown.id]);
    } catch (err) {
      idErr = err;
    }
    expect(idErr).toBeDefined();
    expect(pgCode(idErr)).toBe("23514");

    // Cannot DELETE hotfixes
    let delHotfixErr: unknown;
    try {
      await pool.query("DELETE FROM hotfixes WHERE id = $1", [shown.id]);
    } catch (err) {
      delHotfixErr = err;
    }
    expect(delHotfixErr).toBeDefined();
    expect(pgCode(delHotfixErr)).toBe("42501");

    // Cannot UPDATE or DELETE hotfix_events
    const firstEventId = shown.events[0]!.id;
    let updEventErr: unknown;
    try {
      await pool.query("UPDATE hotfix_events SET to_state = 'CANCELLED' WHERE id = $1", [firstEventId]);
    } catch (err) {
      updEventErr = err;
    }
    expect(updEventErr).toBeDefined();
    expect(pgCode(updEventErr)).toBe("42501");

    let delEventErr: unknown;
    try {
      await pool.query("DELETE FROM hotfix_events WHERE id = $1", [firstEventId]);
    } catch (err) {
      delEventErr = err;
    }
    expect(delEventErr).toBeDefined();
    expect(pgCode(delEventErr)).toBe("42501");
  });

  it("4. enforces per-project incident uniqueness and cross-org isolation", async () => {
    policyPath = writeTempPolicy("policy-iso.yaml");

    // Duplicate incident_id in same project refused & blocked in SQL
    const dupSameProj = await openHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a",
      incidentId: INCIDENT_ID,
      severity: "SEV2",
      justificationText: JUSTIFICATION,
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(dupSameProj).toEqual({ status: "refused", reasons: ["duplicate_incident_id"] });

    let dupSqlErr: unknown;
    try {
      await pool.query(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id)
         VALUES ($1, $2, $3, 'SEV2', $4, 'INCIDENT_CONFIRMED', $5)`,
        [orgAId, projAId, INCIDENT_ID, JUSTIFICATION, ALLOWLISTED_USER_ID],
      );
    } catch (err) {
      dupSqlErr = err;
    }
    expect(dupSqlErr).toBeDefined();
    expect(pgCode(dupSqlErr)).toBe("23505");

    // Same incident_id in another project (same org or other org) is allowed
    const sameIdOtherProj = await openHotfix(pool, {
      orgSlug: "org-hf-a",
      projectSlug: "proj-hf-a2",
      incidentId: INCIDENT_ID,
      severity: "SEV2",
      justificationText: JUSTIFICATION,
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(sameIdOtherProj.status).toBe("opened");

    const sameIdOtherOrg = await openHotfix(pool, {
      orgSlug: "org-hf-b",
      projectSlug: "proj-hf-b",
      incidentId: INCIDENT_ID_3,
      severity: "SEV1",
      justificationText: JUSTIFICATION,
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policyPath,
    });
    expect(sameIdOtherOrg.status).toBe("opened");

    // Org A cannot see Org B's hotfix and vice-versa
    const listOrgA = await listHotfixes(pool, "org-hf-a", "proj-hf-a");
    expect(listOrgA.map((x) => x.incidentId)).toEqual([INCIDENT_ID_2, INCIDENT_ID]);

    const listOrgB = await listHotfixes(pool, "org-hf-b", "proj-hf-b");
    expect(listOrgB.map((x) => x.incidentId)).toEqual([INCIDENT_ID_3]);

    await expect(showHotfix(pool, "org-hf-b", "proj-hf-b", INCIDENT_ID)).rejects.toThrow(
      /hotfix not found/,
    );
    await expect(showHotfix(pool, "org-hf-a", "proj-hf-a", INCIDENT_ID_3)).rejects.toThrow(
      /hotfix not found/,
    );
  });
});
