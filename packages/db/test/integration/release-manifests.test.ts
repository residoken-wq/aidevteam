import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createOrg,
  createReleaseManifest,
  createReleaseManifestFromFile,
  listReleaseManifests,
  showReleaseManifest,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const SHA_1 = "0123456789abcdef0123456789abcdef01234567";
const SHA_2 = "fedcba9876543210fedcba9876543210fedcba98";
const IMG_DIGEST_A = `sha256:${"a".repeat(64)}`;
const IMG_DIGEST_B = `sha256:${"b".repeat(64)}`;

const tmpDirs: string[] = [];
function writeTempJson(filename: string, content: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "p6-02-"));
  tmpDirs.push(dir);
  const filePath = path.join(dir, filename);
  writeFileSync(filePath, typeof content === "string" ? content : JSON.stringify(content, null, 2), "utf8");
  return filePath;
}

function makeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifest_version: 1,
    project_slug: "proj-a",
    release_version: "0.3.0",
    kind: "release_train",
    target_sha: SHA_1,
    images: [
      { name: "web", ref: `ghcr.io/example-org/web@${IMG_DIGEST_B}` },
      { name: "api", ref: `ghcr.io/example-org/api@${IMG_DIGEST_A}` },
    ],
    pipeline_runs: [
      { workflow: "ci", run_id: "1001" },
      { workflow: "build-image", run_id: "1002" },
    ],
    pull_requests: [12, 5],
    migrations: ["0031_release_manifests", "0001_init"],
    rollback_plan: "Roll back image digests to previous known-good release.",
    policy_version: "1.0.1",
    ...overrides,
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
describe("release_manifests migration up -> down -> up (P6-02)", { timeout: 120_000 }, () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
  });
  afterAll(() => pool?.end());

  it("supports up -> down -> up for 0031_release_manifests", async () => {
    const all = loadMigrations();
    const target = all.find((m) => m.name === "release_manifests");
    expect(target).toBeDefined();

    const versions = all.map((m) => m.version);
    const targetIdx = versions.indexOf(target!.version);
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);
    const stepsDown = versions.length - targetIdx;

    const tblUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_manifests') AS exists",
    );
    expect(tblUp.rows[0]!.exists).toBe(true);

    const rolledBack = await migrateDown(pool, stepsDown);
    expect(rolledBack[rolledBack.length - 1]).toBe(target!.version);

    const tblDown = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_manifests') AS exists",
    );
    expect(tblDown.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(versions.slice(targetIdx));

    const tblReUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_manifests') AS exists",
    );
    expect(tblReUp.rows[0]!.exists).toBe(true);
  });
});

// CLI + DB suite can exceed 30s on local Windows/WSL2 PostgreSQL under concurrent load.
describe("release manifests admin CLI and immutability (P6-02)", { timeout: 120_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projBId: string;
  const allowlistedUserId = 900000031;
  const nonAllowlistedUserId = 900000099;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);

    orgAId = await createOrg(pool, "org-manifest-a", "Org Manifest A");
    orgBId = await createOrg(pool, "org-manifest-b", "Org Manifest B");

    projAId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-a', 'Project A') RETURNING id",
        [orgAId],
      )
    ).rows[0]!.id;
    projBId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-b', 'Project B') RETURNING id",
        [orgBId],
      )
    ).rows[0]!.id;

    await addToAllowlist(pool, allowlistedUserId, "fake-release-admin");
  });

  afterAll(() => pool?.end());

  it("creates once, audits, and is idempotent on repeat", async () => {
    const file1 = writeTempJson("manifest-1.json", makeManifest());
    const first = await createReleaseManifestFromFile(pool, "org-manifest-a", "proj-a", file1, allowlistedUserId);
    expect(first.status).toBe("created");
    expect(first.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first.targetSha).toBe(SHA_1);

    const rowsAfterFirst = await pool.query(
      "SELECT id, org_id, project_id, digest FROM release_manifests WHERE project_id = $1",
      [projAId],
    );
    expect(rowsAfterFirst.rowCount).toBe(1);

    const auditsAfterFirst = await pool.query<{
      action: string;
      org_id: string;
      target_type: string;
      target_id: string;
      actor_github_user_id: string;
      metadata: Record<string, string>;
    }>(
      "SELECT action, org_id, target_type, target_id, actor_github_user_id::text, metadata FROM audit_events WHERE action = 'admin.release_manifest_created'",
    );
    expect(auditsAfterFirst.rowCount).toBe(1);
    expect(auditsAfterFirst.rows[0]).toMatchObject({
      action: "admin.release_manifest_created",
      org_id: orgAId,
      target_type: "release_manifest",
      target_id: first.id,
      actor_github_user_id: String(allowlistedUserId),
      metadata: {
        source: "cli",
        digest: first.digest,
        target_sha: SHA_1,
        release_version: "0.3.0",
        kind: "release_train",
      },
    });

    // Repeat with logically equivalent manifest in different array/key order -> exists, still 1 row & 1 audit
    const reorderedFile = writeTempJson("manifest-1-reordered.json", {
      policy_version: "1.0.1",
      rollback_plan: "Roll back image digests to previous known-good release.",
      migrations: ["0001_init", "0031_release_manifests"],
      pull_requests: [5, 12],
      pipeline_runs: [
        { run_id: "1002", workflow: "build-image" },
        { run_id: "1001", workflow: "ci" },
      ],
      images: [
        { ref: `ghcr.io/example-org/api@${IMG_DIGEST_A}`, name: "api" },
        { ref: `ghcr.io/example-org/web@${IMG_DIGEST_B}`, name: "web" },
      ],
      target_sha: SHA_1,
      kind: "release_train",
      release_version: "0.3.0",
      project_slug: "proj-a",
      manifest_version: 1,
    });
    const second = await createReleaseManifestFromFile(
      pool,
      "org-manifest-a",
      "proj-a",
      reorderedFile,
      allowlistedUserId,
    );
    expect(second.status).toBe("exists");
    expect(second.digest).toBe(first.digest);

    const rowsAfterSecond = await pool.query(
      "SELECT count(*)::int AS n FROM release_manifests WHERE project_id = $1",
      [projAId],
    );
    expect(rowsAfterSecond.rows[0]!.n).toBe(1);

    const auditsAfterSecond = await pool.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'admin.release_manifest_created'",
    );
    expect(auditsAfterSecond.rows[0]!.n).toBe(1);
  });

  it("blocks UPDATE, DELETE, and TRUNCATE on release_manifests with insufficient_privilege", async () => {
    const rows = await pool.query<{ id: string }>("SELECT id FROM release_manifests LIMIT 1");
    const id = rows.rows[0]!.id;

    let updateErr: unknown;
    try {
      await pool.query("UPDATE release_manifests SET release_version = '9.9.9' WHERE id = $1", [id]);
    } catch (err) {
      updateErr = err;
    }
    expect(updateErr).toBeDefined();
    expect(pgCode(updateErr)).toBe("42501");
    expect(String(updateErr)).toMatch(/append-only/);

    let deleteErr: unknown;
    try {
      await pool.query("DELETE FROM release_manifests WHERE id = $1", [id]);
    } catch (err) {
      deleteErr = err;
    }
    expect(deleteErr).toBeDefined();
    expect(pgCode(deleteErr)).toBe("42501");
    expect(String(deleteErr)).toMatch(/append-only/);

    let truncateErr: unknown;
    try {
      await pool.query("TRUNCATE release_manifests CASCADE");
    } catch (err) {
      truncateErr = err;
    }
    expect(truncateErr).toBeDefined();
    expect(pgCode(truncateErr)).toBe("42501");
    expect(String(truncateErr)).toMatch(/append-only/);
  });

  it("verifies canonical_json in show and reports verified=false if row was tampered", async () => {
    const hotfix = await createReleaseManifest(
      pool,
      "org-manifest-a",
      "proj-a",
      makeManifest({
        release_version: "0.3.1",
        kind: "emergency_hotfix",
        incident_id: "INC-9001",
        target_sha: SHA_2,
      }),
      allowlistedUserId,
    );
    expect(hotfix.status).toBe("created");

    const okShown = await showReleaseManifest(pool, "org-manifest-a", "proj-a", hotfix.digest);
    expect(okShown.verified).toBe(true);
    expect(okShown.canonicalJson).toContain('"incident_id":"INC-9001"');

    // Simulate out-of-band tampering in test by temporarily disabling trigger
    await pool.query("ALTER TABLE release_manifests DISABLE TRIGGER release_manifests_no_update_delete");
    try {
      const tamperedJson = okShown.canonicalJson.replace("INC-9001", "INC-9999");
      await pool.query("UPDATE release_manifests SET canonical_json = $1 WHERE id = $2", [
        tamperedJson,
        hotfix.id,
      ]);
    } finally {
      await pool.query("ALTER TABLE release_manifests ENABLE TRIGGER release_manifests_no_update_delete");
    }

    const tamperedShown = await showReleaseManifest(pool, "org-manifest-a", "proj-a", hotfix.digest);
    expect(tamperedShown.verified).toBe(false);
    expect(tamperedShown.canonicalJson).toContain("INC-9999");
  });

  it("rejects cross-org project, mismatched project_slug, non-allowlisted user, and oversized files", async () => {
    // Project belongs to org B, called under org A
    await expect(
      createReleaseManifest(
        pool,
        "org-manifest-a",
        "proj-b",
        makeManifest({ project_slug: "proj-b" }),
        allowlistedUserId,
      ),
    ).rejects.toThrow(/project not found in org/);

    // Composite FK rejects cross-org insert directly in DB too
    await expect(
      pool.query(
        `INSERT INTO release_manifests (
           org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
         ) VALUES ($1, $2, $3, $4, '0.3.0', 'release_train', '{}', $5)`,
        [orgAId, projBId, `sha256:${"c".repeat(64)}`, SHA_1, allowlistedUserId],
      ),
    ).rejects.toThrow(/release_manifests_project_same_org_fk/);

    // project_slug inside manifest does not match CLI argument
    await expect(
      createReleaseManifest(
        pool,
        "org-manifest-a",
        "proj-a",
        makeManifest({ project_slug: "proj-other" }),
        allowlistedUserId,
      ),
    ).rejects.toThrow(/project_slug/);

    // User not on allowlist
    await expect(
      createReleaseManifest(
        pool,
        "org-manifest-a",
        "proj-a",
        makeManifest({ release_version: "0.3.2" }),
        nonAllowlistedUserId,
      ),
    ).rejects.toThrow(/allowlist/);

    // Oversized file > 256 KiB
    const oversizedFile = writeTempJson("oversized.json", " ".repeat(256 * 1024 + 10));
    await expect(
      createReleaseManifestFromFile(pool, "org-manifest-a", "proj-a", oversizedFile, allowlistedUserId),
    ).rejects.toThrow(/256 KiB/);

    // Ensure none of the rejected attempts inserted rows into proj-b
    const projBRows = await pool.query("SELECT 1 FROM release_manifests WHERE project_id = $1", [projBId]);
    expect(projBRows.rowCount).toBe(0);
  });

  it("runs admin-cli.js release manifest create|show|list with expected output", async () => {
    const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
    const manifestFile = writeTempJson(
      "cli-manifest.json",
      makeManifest({
        project_slug: "proj-b",
        release_version: "0.4.0",
        target_sha: SHA_2,
      }),
    );

    const env = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL };

    const outCreate1 = execFileSync(
      process.execPath,
      [cliPath, "release", "manifest", "create", "org-manifest-b", "proj-b", manifestFile, String(allowlistedUserId)],
      { env, encoding: "utf8" },
    );
    const lines1 = outCreate1.trim().split(/\r?\n/);
    expect(lines1).toHaveLength(1);
    expect(lines1[0]).toMatch(new RegExp(`^digest=sha256:[0-9a-f]{64} target_sha=${SHA_2} created$`));

    const digest = /^digest=(sha256:[0-9a-f]{64}) /.exec(lines1[0]!)![1]!;

    const outCreate2 = execFileSync(
      process.execPath,
      [cliPath, "release", "manifest", "create", "org-manifest-b", "proj-b", manifestFile, String(allowlistedUserId)],
      { env, encoding: "utf8" },
    );
    expect(outCreate2.trim()).toBe(`digest=${digest} target_sha=${SHA_2} exists`);

    const outShow = execFileSync(
      process.execPath,
      [cliPath, "release", "manifest", "show", "org-manifest-b", "proj-b", digest],
      { env, encoding: "utf8" },
    );
    const showLines = outShow.trim().split(/\r?\n/);
    expect(showLines).toHaveLength(2);
    expect(showLines[0]!.startsWith("{")).toBe(true);
    expect(showLines[1]).toBe("verified=true");

    // Create a second manifest in proj-b to verify newest-first ordering in list
    const manifestFile2 = writeTempJson(
      "cli-manifest-2.json",
      makeManifest({
        project_slug: "proj-b",
        release_version: "0.4.1",
        target_sha: SHA_1,
      }),
    );
    const outCreateSecond = execFileSync(
      process.execPath,
      [cliPath, "release", "manifest", "create", "org-manifest-b", "proj-b", manifestFile2, String(allowlistedUserId)],
      { env, encoding: "utf8" },
    );
    const digest2 = /^digest=(sha256:[0-9a-f]{64}) /.exec(outCreateSecond.trim())![1]!;

    const listed = await listReleaseManifests(pool, "org-manifest-b", "proj-b");
    expect(listed.map((x) => x.digest)).toEqual([digest2, digest]);

    const outList = execFileSync(
      process.execPath,
      [cliPath, "release", "manifest", "list", "org-manifest-b", "proj-b"],
      { env, encoding: "utf8" },
    );
    const listLines = outList.trim().split(/\r?\n/);
    expect(listLines).toHaveLength(2);
    expect(listLines[0]).toContain(`digest=${digest2}`);
    expect(listLines[0]).toContain("version=0.4.1");
    expect(listLines[1]).toContain(`digest=${digest}`);
    expect(listLines[1]).toContain("version=0.4.0");
  });
});
