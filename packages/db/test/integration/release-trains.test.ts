import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import {
  attachReleaseTrainManifest,
  createOrg,
  createReleaseManifest,
  listReleaseTrains,
  openReleaseTrain,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const ALLOWLISTED_USER_ID = 900000051;
const NON_ALLOWLISTED_USER_ID = 900000059;
const SHA_1 = "0123456789abcdef0123456789abcdef01234567";
const SHA_2 = "fedcba9876543210fedcba9876543210fedcba98";
const IMG_DIGEST = `sha256:${"a".repeat(64)}`;

const tmpDirs: string[] = [];

function writeTempPolicy(
  filename: string,
  mutator?: (draft: Record<string, unknown>) => void,
  base: Record<string, unknown> = RELEASE_POLICY_V1_0_4_FIXTURE as unknown as Record<string, unknown>,
): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-03-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, filename);
  const draft = structuredClone(base);
  (draft.owner_decision as Record<string, unknown>).github_owner_user_id = ALLOWLISTED_USER_ID;
  (draft.owner_decision as Record<string, unknown>).github_owner_username = "test-user-01";
  (draft.approval_channel as Record<string, unknown>).allowed_approver_user_ids = [
    ALLOWLISTED_USER_ID,
  ];
  mutator?.(draft);
  writeFileSync(filePath, stringify(draft), "utf8");
  return filePath;
}

function makeManifest(overrides: Partial<ReleaseManifestV1> = {}): ReleaseManifestV1 {
  return {
    manifest_version: 1,
    project_slug: "proj-train-a",
    release_version: "0.6.0",
    kind: "release_train",
    target_sha: SHA_1,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@${IMG_DIGEST}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "1001" }],
    pull_requests: [301],
    migrations: [],
    rollback_plan: "Roll back image digest.",
    policy_version: "1.0.4",
    ...overrides,
  };
}

function runTrainCli(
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
  const res = spawnSync(process.execPath, [cliPath, "release", "train", ...args], {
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
describe("release_trains migration up -> down -> up (P6-03)", { timeout: 120_000 }, () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
  });
  afterAll(() => pool?.end());

  it("supports up -> down -> up for 0033_release_trains", async () => {
    const all = loadMigrations();
    const target = all.find((m) => m.name === "release_trains");
    expect(target).toBeDefined();

    const versions = all.map((m) => m.version);
    const targetIdx = versions.indexOf(target!.version);
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);
    const stepsDown = versions.length - targetIdx;

    const tblUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_trains') AS exists",
    );
    expect(tblUp.rows[0]!.exists).toBe(true);

    const rolledBack = await migrateDown(pool, stepsDown);
    expect(rolledBack[rolledBack.length - 1]).toBe(target!.version);

    const tblDown = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_trains') AS exists",
    );
    expect(tblDown.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(versions.slice(targetIdx));

    const tblReUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_trains') AS exists",
    );
    expect(tblReUp.rows[0]!.exists).toBe(true);
  });
});

// CLI + DB suite can exceed 30s on local Windows/WSL2 PostgreSQL under concurrent load.
describe("release trains CLI & DB constraints (P6-03)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projA2Id: string;
  let projBId: string;
  let trainManifestA: { id: string; digest: string };
  let hotfixManifestA: { id: string; digest: string };
  let trainManifestA2: { id: string; digest: string };
  let trainManifestB: { id: string; digest: string };

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgAId = await createOrg(pool, "org-train-a", "Org Train A");
    orgBId = await createOrg(pool, "org-train-b", "Org Train B");

    projAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-train-a', 'Project Train A') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projA2Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-train-a2', 'Project Train A2') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-train-b', 'Project Train B') RETURNING id",
        [orgBId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, ALLOWLISTED_USER_ID, "fake-release-operator");

    trainManifestA = await createReleaseManifest(
      pool,
      "org-train-a",
      "proj-train-a",
      makeManifest({ project_slug: "proj-train-a", kind: "release_train" }),
      ALLOWLISTED_USER_ID,
    );
    hotfixManifestA = await createReleaseManifest(
      pool,
      "org-train-a",
      "proj-train-a",
      makeManifest({
        project_slug: "proj-train-a",
        release_version: "0.6.1",
        kind: "emergency_hotfix",
        incident_id: "INC-603",
        target_sha: SHA_2,
      }),
      ALLOWLISTED_USER_ID,
    );
    trainManifestA2 = await createReleaseManifest(
      pool,
      "org-train-a",
      "proj-train-a2",
      makeManifest({ project_slug: "proj-train-a2", release_version: "0.7.0" }),
      ALLOWLISTED_USER_ID,
    );
    trainManifestB = await createReleaseManifest(
      pool,
      "org-train-b",
      "proj-train-b",
      makeManifest({ project_slug: "proj-train-b", release_version: "0.8.0" }),
      ALLOWLISTED_USER_ID,
    );
    expect(projA2Id).toBeTruthy();
    expect(projBId).toBeTruthy();
  });

  afterAll(() => pool?.end());

  it("1. refuses open when execution_windows_local is empty (policy_invalid) and inserts no train row", async () => {
    const emptyWindowsPolicyPath = writeTempPolicy("policy-empty-windows.yaml", (draft) => {
      (draft.release_train as Record<string, unknown>).execution_windows_local = [];
    });

    const res = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: emptyWindowsPolicyPath },
    );

    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("refused reason=policy_invalid");

    const rows = await pool.query("SELECT 1 FROM release_trains WHERE project_id = $1", [projAId]);
    expect(rows.rowCount).toBe(0);
  });

  it("2. refuses open when release_train.enabled is false (with audit) or policy file is missing", async () => {
    const disabledPolicyPath = writeTempPolicy("policy-disabled.yaml", (draft) => {
      (draft.release_train as Record<string, unknown>).enabled = false;
    });

    const disabledRes = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID), "--window", "17:00"],
      { APPROVAL_POLICY_FILE: disabledPolicyPath },
    );
    expect(disabledRes.status).toBe(1);
    expect(disabledRes.stdout.trim()).toBe("refused reason=train_disabled");

    const audits = await pool.query<{
      action: string;
      org_id: string;
      target_type: string;
      target_id: string;
      actor_github_user_id: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT action, org_id, target_type, target_id, actor_github_user_id::text, metadata
         FROM audit_events
        WHERE action = 'release.train_open_refused' AND org_id = $1
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0]).toMatchObject({
      action: "release.train_open_refused",
      org_id: orgAId,
      target_type: "project",
      target_id: projAId,
      actor_github_user_id: String(ALLOWLISTED_USER_ID),
      metadata: {
        source: "cli",
        project_slug: "proj-train-a",
        reason: "train_disabled",
      },
    });

    const missingRes = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: "/nonexistent/p6-03/approval-policy.yaml" },
    );
    expect(missingRes.status).toBe(1);
    expect(missingRes.stdout.trim()).toBe("refused reason=policy_missing");

    const rows = await pool.query("SELECT 1 FROM release_trains WHERE project_id = $1", [projAId]);
    expect(rows.rowCount).toBe(0);
  });

  it("3. requires --window on 1.0.4, opens once with --window, audits, and refuses duplicate same window without inserting a second row", async () => {
    const validPolicyPath = writeTempPolicy("policy-valid.yaml");

    const missingWindow = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID)],
      { APPROVAL_POLICY_FILE: validPolicyPath },
    );
    expect(missingWindow.status).toBe(1);
    expect(missingWindow.stdout.trim()).toBe("refused reason=train_window_required");

    const first = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID), "--window", "17:00"],
      { APPROVAL_POLICY_FILE: validPolicyPath },
    );
    expect(first.status).toBe(0);
    const firstLine = first.stdout.trim();
    expect(firstLine).toMatch(/^opened train=[0-9a-f-]+ date=\d{4}-\d{2}-\d{2} window=17:00 state=open$/);

    const trainId = /^opened train=([0-9a-f-]+) /.exec(firstLine)![1]!;

    const second = runTrainCli(
      ["open", "org-train-a", "proj-train-a", String(ALLOWLISTED_USER_ID), "--window", "17:00"],
      { APPROVAL_POLICY_FILE: validPolicyPath },
    );
    expect(second.status).toBe(1);
    expect(second.stdout.trim()).toBe("refused reason=train_window_already_exists");

    const rows = await pool.query("SELECT id FROM release_trains WHERE project_id = $1", [projAId]);
    expect(rows.rowCount).toBe(1);

    const openedAudits = await pool.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'release.train_opened' AND target_id = $1",
      [trainId],
    );
    expect(openedAudits.rows[0]!.n).toBe(1);
  });

  it("4. blocks direct SQL second insert for the same (project_id, train_date, train_window) with unique_violation", async () => {
    const existing = await pool.query<{ train_date: string; train_window: string }>(
      "SELECT train_date::text, train_window FROM release_trains WHERE project_id = $1 LIMIT 1",
      [projAId],
    );
    const { train_date: trainDate, train_window: trainWindow } = existing.rows[0]!;

    let dupErr: unknown;
    try {
      await pool.query(
        `INSERT INTO release_trains (org_id, project_id, train_date, train_window, state, opened_by_github_user_id)
         VALUES ($1, $2, $3::date, $4, 'open', $5)`,
        [orgAId, projAId, trainDate, trainWindow, ALLOWLISTED_USER_ID],
      );
    } catch (err) {
      dupErr = err;
    }
    expect(dupErr).toBeDefined();
    expect(pgCode(dupErr)).toBe("23505");
    expect(String(dupErr)).toMatch(/release_trains_project_date_window_unique/);
  });

  it("5. rejects attach for emergency_hotfix manifest and manifests from another project/org", async () => {
    const validPolicyPath = writeTempPolicy("policy-attach-neg.yaml");
    const existing = await pool.query<{ train_date: string }>(
      "SELECT train_date::text FROM release_trains WHERE project_id = $1 LIMIT 1",
      [projAId],
    );
    const trainDate = existing.rows[0]!.train_date;

    // emergency_hotfix rejected via helper & CLI
    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-train-a",
        trainDate,
        manifestDigest: hotfixManifestA.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: validPolicyPath,
      }),
    ).rejects.toThrow(/release_train/);

    // emergency_hotfix also rejected directly at DB trigger level
    let hotfixSqlErr: unknown;
    try {
      await pool.query(
        `UPDATE release_trains
            SET state = 'manifest_attached', manifest_id = $1
          WHERE project_id = $2 AND train_date = $3::date`,
        [hotfixManifestA.id, projAId, trainDate],
      );
    } catch (err) {
      hotfixSqlErr = err;
    }
    expect(hotfixSqlErr).toBeDefined();
    expect(pgCode(hotfixSqlErr)).toBe("23514");

    // Another project in same org rejected via CLI/helper
    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-train-a",
        trainDate,
        manifestDigest: trainManifestA2.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: validPolicyPath,
      }),
    ).rejects.toThrow(/manifest not found in project/);

    // Another org's manifest rejected via CLI/helper and DB composite FK
    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-train-a",
        trainDate,
        manifestDigest: trainManifestB.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: validPolicyPath,
      }),
    ).rejects.toThrow(/manifest not found in project/);

    let crossProjSqlErr: unknown;
    try {
      await pool.query(
        `UPDATE release_trains
            SET state = 'manifest_attached', manifest_id = $1
          WHERE project_id = $2 AND train_date = $3::date`,
        [trainManifestB.id, projAId, trainDate],
      );
    } catch (err) {
      crossProjSqlErr = err;
    }
    expect(crossProjSqlErr).toBeDefined();
    expect(pgCode(crossProjSqlErr)).toBe("23503");
    expect(String(crossProjSqlErr)).toMatch(/release_trains_manifest_same_project_fk/);
  });

  it("6. attaches valid release_train manifest via CLI, audits, and blocks backward transition and DELETE in SQL", async () => {
    const validPolicyPath = writeTempPolicy("policy-attach-ok.yaml");
    const existing = await pool.query<{ id: string; train_date: string }>(
      "SELECT id, train_date::text FROM release_trains WHERE project_id = $1 LIMIT 1",
      [projAId],
    );
    const { id: trainId, train_date: trainDate } = existing.rows[0]!;

    const attachRes = runTrainCli(
      [
        "attach",
        "org-train-a",
        "proj-train-a",
        trainDate,
        trainManifestA.digest,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: validPolicyPath },
    );
    expect(attachRes.status).toBe(0);
    expect(attachRes.stdout.trim()).toBe(
      `attached train=${trainId} date=${trainDate} window=17:00 state=manifest_attached manifest=${trainManifestA.digest}`,
    );

    const attachAudit = await pool.query<{
      org_id: string;
      target_type: string;
      target_id: string;
      actor_github_user_id: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT org_id, target_type, target_id, actor_github_user_id::text, metadata
         FROM audit_events
        WHERE action = 'release.train_manifest_attached' AND target_id = $1`,
      [trainId],
    );
    expect(attachAudit.rowCount).toBe(1);
    expect(attachAudit.rows[0]).toMatchObject({
      org_id: orgAId,
      target_type: "release_train",
      target_id: trainId,
      actor_github_user_id: String(ALLOWLISTED_USER_ID),
      metadata: {
        source: "cli",
        project_slug: "proj-train-a",
        train_date: trainDate,
        manifest_id: trainManifestA.id,
        manifest_digest: trainManifestA.digest,
      },
    });

    // Re-attaching to non-open train fails
    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-train-a",
        trainDate,
        manifestDigest: trainManifestA.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: validPolicyPath,
      }),
    ).rejects.toThrow(/not open/);

    // Backward transition manifest_attached -> open blocked by trigger
    let backwardErr: unknown;
    try {
      await pool.query(
        "UPDATE release_trains SET state = 'open', manifest_id = NULL WHERE id = $1",
        [trainId],
      );
    } catch (err) {
      backwardErr = err;
    }
    expect(backwardErr).toBeDefined();
    expect(pgCode(backwardErr)).toBe("23514");
    expect(String(backwardErr)).toMatch(/transition manifest_attached -> open is not allowed/);

    // DELETE blocked by forbid_mutation trigger
    let deleteErr: unknown;
    try {
      await pool.query("DELETE FROM release_trains WHERE id = $1", [trainId]);
    } catch (err) {
      deleteErr = err;
    }
    expect(deleteErr).toBeDefined();
    expect(pgCode(deleteErr)).toBe("42501");
    expect(String(deleteErr)).toMatch(/append-only/);
  });

  it("7. rejects non-allowlisted user and lists trains newest-first", async () => {
    const validPolicyPath = writeTempPolicy("policy-valid.yaml");

    await expect(
      openReleaseTrain(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-train-a2",
        githubUserId: NON_ALLOWLISTED_USER_ID,
        window: "17:00",
        policyFilePath: validPolicyPath,
        now: new Date("2026-12-04T06:00:00.000Z"),
      }),
    ).rejects.toThrow(/allowlist/);

    // Open two days for proj-train-a2 and verify newest-first ordering
    const older = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-train-a2",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "17:00",
      policyFilePath: validPolicyPath,
      now: new Date("2026-12-04T06:00:00.000Z"),
    });
    const newer = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-train-a2",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "17:00",
      policyFilePath: validPolicyPath,
      now: new Date("2026-12-05T06:00:00.000Z"),
    });
    expect(older.status).toBe("opened");
    expect(newer.status).toBe("opened");

    const listed = await listReleaseTrains(pool, "org-train-a", "proj-train-a2");
    expect(listed.map((x) => x.trainDate)).toEqual(["2026-12-05", "2026-12-04"]);

    const listRes = runTrainCli(["list", "org-train-a", "proj-train-a2"]);
    expect(listRes.status).toBe(0);
    const lines = listRes.stdout.trim().split(/\r?\n/);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("date=2026-12-05 state=open manifest=none window=17:00");
    expect(lines[1]).toContain("date=2026-12-04 state=open manifest=none window=17:00");
  });

  it("8. enforces 1.0.4 multi-window rules (09:00 & 17:00) via CLI, rejects missing/unknown/duplicate/3rd window, and rejects archived 1.0.2 and 1.0.3", async () => {
    const policy102Path = writeTempPolicy(
      "policy-102-archived.yaml",
      undefined,
      RELEASE_POLICY_V1_0_2_FIXTURE as unknown as Record<string, unknown>,
    );
    const policy103Path = writeTempPolicy(
      "policy-103-archived.yaml",
      undefined,
      RELEASE_POLICY_V1_0_3_FIXTURE as unknown as Record<string, unknown>,
    );
    const policy104Path = writeTempPolicy(
      "policy-104-win.yaml",
      undefined,
      RELEASE_POLICY_V1_0_4_FIXTURE as unknown as Record<string, unknown>,
    );

    // 1.0.2 and 1.0.3 are archived (not effective): the CLI must refuse both, fail closed (CLAUDE.md §1).
    const cli102 = runTrainCli(
      ["open", "org-train-b", "proj-train-b", String(ALLOWLISTED_USER_ID), "--window", "14:00"],
      { APPROVAL_POLICY_FILE: policy102Path },
    );
    expect(cli102.status).toBe(1);
    expect(cli102.stdout.trim()).toBe("refused reason=policy_version_unsupported");

    const cli103 = runTrainCli(
      ["open", "org-train-b", "proj-train-b", String(ALLOWLISTED_USER_ID), "--window", "09:00"],
      { APPROVAL_POLICY_FILE: policy103Path },
    );
    expect(cli103.status).toBe(1);
    expect(cli103.stdout.trim()).toBe("refused reason=policy_version_unsupported");

    const open104 = (
      policyFilePath: string,
      window?: string,
    ): { status: number | null; stdout: string } => {
      const args = ["open", "org-train-b", "proj-train-b", String(ALLOWLISTED_USER_ID)];
      if (window !== undefined) {
        args.push("--window", window);
      }
      return runTrainCli(args, { APPROVAL_POLICY_FILE: policyFilePath });
    };

    // 1.0.4 requires --window when > 1 global window configured
    const missingWin104 = open104(policy104Path);
    expect(missingWin104.status).toBe(1);
    expect(missingWin104.stdout.trim()).toBe("refused reason=train_window_required");

    // 1.0.4 rejects window not in policy
    const unknownWin104 = open104(policy104Path, "11:00");
    expect(unknownWin104.status).toBe(1);
    expect(unknownWin104.stdout.trim()).toBe("refused reason=train_window_not_in_policy");

    // 1.0.4 opens two trains on the same date with different windows (09:00 and 17:00)
    const open0900 = open104(policy104Path, "09:00");
    expect(open0900.status).toBe(0);
    expect(open0900.stdout.trim()).toMatch(
      /^opened train=[0-9a-f-]+ date=\d{4}-\d{2}-\d{2} window=09:00 state=open$/,
    );

    const open1400 = open104(policy104Path, "17:00");
    expect(open1400.status).toBe(0);
    expect(open1400.stdout.trim()).toMatch(
      /^opened train=[0-9a-f-]+ date=\d{4}-\d{2}-\d{2} window=17:00 state=open$/,
    );

    const train0900Id = /opened train=([0-9a-f-]+) /.exec(open0900.stdout)![1]!;
    const trainDateB = /date=(\d{4}-\d{2}-\d{2}) /.exec(open0900.stdout)![1]!;

    // Audit includes train_window
    const openAudit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'release.train_opened' AND target_id = $1",
      [train0900Id],
    );
    expect(openAudit.rows[0]!.metadata).toMatchObject({
      train_date: trainDateB,
      train_window: "09:00",
    });

    // 1.0.4 refuses opening the same window again
    const dup0900 = open104(policy104Path, "09:00");
    expect(dup0900.status).toBe(1);
    expect(dup0900.stdout.trim()).toBe("refused reason=train_window_already_exists");

    // DB unique constraint blocks direct SQL insert for same (project_id, train_date, train_window)
    let dbDupErr: unknown;
    try {
      await pool.query(
        `INSERT INTO release_trains (org_id, project_id, train_date, train_window, state, opened_by_github_user_id)
         VALUES ($1, $2, $3::date, '09:00', 'open', $4)`,
        [orgBId, projBId, trainDateB, ALLOWLISTED_USER_ID],
      );
    } catch (err) {
      dbDupErr = err;
    }
    expect(pgCode(dbDupErr)).toBe("23505");
    expect(String(dbDupErr)).toMatch(/release_trains_project_date_window_unique/);

    // 1.0.4 refuses a 3rd batch on the same day even if policy window list is changed to another time
    const thirdWindowPolicy = writeTempPolicy(
      "policy-104-third.yaml",
      (draft) => {
        (draft.release_train as Record<string, unknown>).execution_windows_local = ["09:00", "18:00"];
      },
      RELEASE_POLICY_V1_0_4_FIXTURE as unknown as Record<string, unknown>,
    );
    const thirdBatch = open104(thirdWindowPolicy, "18:00");
    expect(thirdBatch.status).toBe(1);
    expect(thirdBatch.stdout.trim()).toBe("refused reason=train_daily_limit_exceeded");

    // Ambiguous attach without --window fails when 2 trains exist on the same date; --window succeeds
    const ambigAttach = runTrainCli(
      [
        "attach",
        "org-train-b",
        "proj-train-b",
        trainDateB,
        trainManifestB.digest,
        String(ALLOWLISTED_USER_ID),
      ],
      { APPROVAL_POLICY_FILE: policy104Path },
    );
    expect(ambigAttach.status).toBe(1);

    const attach1400 = runTrainCli(
      [
        "attach",
        "org-train-b",
        "proj-train-b",
        trainDateB,
        trainManifestB.digest,
        String(ALLOWLISTED_USER_ID),
        "--window",
        "17:00",
      ],
      { APPROVAL_POLICY_FILE: policy104Path },
    );
    expect(attach1400.status).toBe(0);
    expect(attach1400.stdout.trim()).toContain("window=17:00 state=manifest_attached");

    // DB trigger keeps train_window immutable
    let immutableErr: unknown;
    try {
      await pool.query("UPDATE release_trains SET train_window = '15:00' WHERE id = $1", [
        train0900Id,
      ]);
    } catch (err) {
      immutableErr = err;
    }
    expect(pgCode(immutableErr)).toBe("23514");
  });

  it("9. enforces v1.0.4 per-project train overrides (frozen, expired, excluded window, daily limit 1, Q5 --window, attach checks, unoverridden unchanged)", async () => {
    const dbDates = await pool.query<{ yesterday: string; today: string; plus10: string }>(
      `SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date - 1, 'YYYY-MM-DD') AS yesterday,
              to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS today,
              to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 10, 'YYYY-MM-DD') AS plus10`,
    );
    const { yesterday, today, plus10 } = dbDates.rows[0]!;

    // Create dedicated projects in org-train-a and org-train-b (same slug to verify org scoping)
    const projFrozen = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-104-frozen', 'Frozen 104') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    const projExpired = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-104-expired', 'Expired 104') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    const projLimited = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-104-once', 'Once 104') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-104-once', 'Once 104 Org B')",
      [orgBId],
    );

    const manifestLimited104 = await createReleaseManifest(
      pool,
      "org-train-a",
      "proj-104-once",
      makeManifest({
        project_slug: "proj-104-once",
        release_version: "1.0.4",
        policy_version: "1.0.4",
      }),
      ALLOWLISTED_USER_ID,
    );
    const manifestExpired104 = await createReleaseManifest(
      pool,
      "org-train-a",
      "proj-104-expired",
      makeManifest({
        project_slug: "proj-104-expired",
        release_version: "1.0.4",
        policy_version: "1.0.4",
      }),
      ALLOWLISTED_USER_ID,
    );

    const policy104Path = writeTempPolicy(
      "policy-104-overrides.yaml",
      (draft) => {
        (draft.release_train as Record<string, unknown>).project_overrides = [
          {
            org_slug: "org-train-a",
            project_slug: "proj-104-frozen",
            max_batches_per_project_per_day: 0,
            windows: [],
            reason: "Frozen for audit",
            approved_by: ALLOWLISTED_USER_ID,
            expires_on: plus10,
          },
          {
            org_slug: "org-train-a",
            project_slug: "proj-104-expired",
            max_batches_per_project_per_day: 1,
            windows: ["09:00"],
            reason: "Expired pilot",
            approved_by: ALLOWLISTED_USER_ID,
            expires_on: yesterday,
          },
          {
            org_slug: "org-train-a",
            project_slug: "proj-104-once",
            max_batches_per_project_per_day: 1,
            windows: ["09:00"],
            reason: "Once daily",
            approved_by: ALLOWLISTED_USER_ID,
            expires_on: today,
          },
        ];
      },
      RELEASE_POLICY_V1_0_4_FIXTURE as unknown as Record<string, unknown>,
    );

    // 1. Frozen project refused & audited
    const frozenRes = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-frozen",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "09:00",
      policyFilePath: policy104Path,
    });
    expect(frozenRes).toEqual({ status: "refused", reason: "project_train_frozen" });

    // 2. Expired override refused & audited
    const expiredRes = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-expired",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "09:00",
      policyFilePath: policy104Path,
    });
    expect(expiredRes).toEqual({ status: "refused", reason: "project_override_expired" });

    // 3. Q5: --window remains mandatory even when override has 1 window
    const noWinRes = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      policyFilePath: policy104Path,
    });
    expect(noWinRes).toEqual({ status: "refused", reason: "train_window_required" });

    // 4. Window in global policy but excluded by project override -> train_window_excluded_by_project_override
    const excludedWinRes = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "17:00",
      policyFilePath: policy104Path,
    });
    expect(excludedWinRes).toEqual({
      status: "refused",
      reason: "train_window_excluded_by_project_override",
    });

    // 5. Allowed window opens cleanly
    const openedOnce = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "09:00",
      policyFilePath: policy104Path,
    });
    expect(openedOnce.status).toBe("opened");
    if (openedOnce.status !== "opened") throw new Error("expected opened");

    // 6. Daily limit 1 enforced even if override later shifts allowed window to 17:00
    const shiftedPolicy104Path = writeTempPolicy(
      "policy-104-shifted.yaml",
      (draft) => {
        (draft.release_train as Record<string, unknown>).project_overrides = [
          {
            org_slug: "org-train-a",
            project_slug: "proj-104-once",
            max_batches_per_project_per_day: 1,
            windows: ["17:00"],
            reason: "Shifted window still max 1",
            approved_by: ALLOWLISTED_USER_ID,
            expires_on: plus10,
          },
          {
            org_slug: "org-train-a",
            project_slug: "proj-104-expired",
            max_batches_per_project_per_day: 1,
            windows: ["09:00"],
            reason: "Active at open time",
            approved_by: ALLOWLISTED_USER_ID,
            expires_on: plus10,
          },
        ];
      },
      RELEASE_POLICY_V1_0_4_FIXTURE as unknown as Record<string, unknown>,
    );

    const dailyLimitRes = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "17:00",
      policyFilePath: shiftedPolicy104Path,
    });
    expect(dailyLimitRes).toEqual({ status: "refused", reason: "train_daily_limit_exceeded" });

    // 7. Attach refused & audited if override tightened to exclude already-open 09:00 window
    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-104-once",
        trainDate: openedOnce.trainDate,
        trainWindow: "09:00",
        manifestDigest: manifestLimited104.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: shiftedPolicy104Path,
      }),
    ).rejects.toThrow(/train_window_excluded_by_project_override/);

    // 8. Attach refused & audited when override expired after open
    const openedExp = await openReleaseTrain(pool, {
      orgSlug: "org-train-a",
      projectSlug: "proj-104-expired",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "09:00",
      policyFilePath: shiftedPolicy104Path,
    });
    expect(openedExp.status).toBe("opened");
    if (openedExp.status !== "opened") throw new Error("expected opened");

    await expect(
      attachReleaseTrainManifest(pool, {
        orgSlug: "org-train-a",
        projectSlug: "proj-104-expired",
        trainDate: openedExp.trainDate,
        trainWindow: "09:00",
        manifestDigest: manifestExpired104.digest,
        githubUserId: ALLOWLISTED_USER_ID,
        policyFilePath: policy104Path,
      }),
    ).rejects.toThrow(/project_override_expired/);

    // Verify refusal audits recorded IDs and reason codes only
    const refusalAudits = await pool.query<{ action: string; target_id: string; reason: string }>(
      `SELECT action, target_id, metadata->>'reason' AS reason
         FROM audit_events
        WHERE org_id = $1
          AND action IN ('release.train_open_refused', 'release.train_manifest_attach_refused')
          AND target_id IN ($2, $3, $4, $5)
        ORDER BY id ASC`,
      [orgAId, projFrozen, projExpired, projLimited, openedExp.id],
    );
    expect(refusalAudits.rows.map((r) => r.reason)).toEqual(
      expect.arrayContaining([
        "project_train_frozen",
        "project_override_expired",
        "train_window_required",
        "train_window_excluded_by_project_override",
        "train_daily_limit_exceeded",
      ]),
    );

    // 9. Project in org-train-b with SAME project_slug ('proj-104-once') has NO override -> both 09:00 & 17:00 allowed
    const orgB0900 = await openReleaseTrain(pool, {
      orgSlug: "org-train-b",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "09:00",
      policyFilePath: policy104Path,
    });
    const orgB1700 = await openReleaseTrain(pool, {
      orgSlug: "org-train-b",
      projectSlug: "proj-104-once",
      githubUserId: ALLOWLISTED_USER_ID,
      window: "17:00",
      policyFilePath: policy104Path,
    });
    expect(orgB0900.status).toBe("opened");
    expect(orgB1700.status).toBe("opened");
  });
});

describe("0042_release_train_windows migration up/down/up & multi-row down guard (P6-03B)", { timeout: 120_000 }, () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
  });
  afterAll(() => pool?.end());

  it("supports up -> down -> up and blocks down without deleting rows when 2 windows exist on same date", async () => {
    const all = loadMigrations();
    const target = all.find((m) => m.version === "0042");
    expect(target).toBeDefined();

    await migrateUp(pool);

    const orgId = await createOrg(pool, "org-mig-42", "Org Mig 42");
    const projId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-mig-42', 'Proj Mig 42') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    // Insert 2 windows for the same (project_id, train_date)
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, train_window, state, opened_by_github_user_id)
       VALUES ($1, $2, '2026-12-08', '09:00', 'open', $3),
              ($1, $2, '2026-12-08', '14:00', 'open', $3)`,
      [orgId, projId, ALLOWLISTED_USER_ID],
    );

    const idx42 = all.findIndex((m) => m.version === "0042");
    const stepsDown = all.length - idx42;

    // Down migration must fail clearly and NOT delete any rows
    await expect(migrateDown(pool, stepsDown)).rejects.toThrow(
      /multiple windows for the same \(project_id, train_date\)/,
    );
    const countAfterBlockedDown = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM release_trains WHERE project_id = $1",
      [projId],
    );
    expect(countAfterBlockedDown.rows[0]!.n).toBe(2);

    // Clean schema with <= 1 row/date allows down -> up cleanly
    await resetSchema(pool);
    await migrateUp(pool);
    const org2 = await createOrg(pool, "org-mig-42b", "Org Mig 42b");
    const proj2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-mig-42b', 'Proj Mig 42b') RETURNING id",
        [org2],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO release_trains (org_id, project_id, train_date, train_window, state, opened_by_github_user_id)
       VALUES ($1, $2, '2026-12-08', '14:00', 'open', $3)`,
      [org2, proj2, ALLOWLISTED_USER_ID],
    );

    const downVersions = await migrateDown(pool, stepsDown);
    expect(downVersions[downVersions.length - 1]).toBe("0042");
    const colDown = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'release_trains' AND column_name = 'train_window') AS exists",
    );
    expect(colDown.rows[0]!.exists).toBe(false);

    const reUp = await migrateUp(pool);
    expect(reUp).toEqual(all.slice(idx42).map((m) => m.version));
    const backfilled = await pool.query<{ train_window: string }>(
      "SELECT train_window FROM release_trains WHERE project_id = $1",
      [proj2],
    );
    expect(backfilled.rows[0]!.train_window).toBe("14:00");
  });
});
