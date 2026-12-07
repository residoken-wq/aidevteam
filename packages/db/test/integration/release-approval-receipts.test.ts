import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { COMMENT_URL, DIGEST, SHA40, resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("0032_release_approval_receipts migration (P6-05)", { timeout: 120_000 }, () => {
  let pool: Pool;

  beforeEach(async () => {
    pool = testPool();
    await resetSchema(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("supports up -> down -> up when release_approvals is empty", async () => {
    const all = loadMigrations();
    const target = all.find((m) => m.name === "release_approval_receipts");
    expect(target).toBeDefined();

    const versions = all.map((m) => m.version);
    const targetIdx = versions.indexOf(target!.version);
    expect(targetIdx).toBeGreaterThan(0);

    await migrateUp(pool);

    const queueExistsUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_approval_verifications') AS exists",
    );
    expect(queueExistsUp.rows[0]!.exists).toBe(true);

    const colUp = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'release_approvals'
          AND column_name IN ('project_id', 'manifest_id', 'source_comment_id', 'source_repo_id')
        ORDER BY column_name`,
    );
    expect(colUp.rows.map((r) => r.column_name)).toEqual([
      "manifest_id",
      "project_id",
      "source_comment_id",
      "source_repo_id",
    ]);

    const stepsDown = versions.length - targetIdx;
    const reverted = await migrateDown(pool, stepsDown);
    expect(reverted[reverted.length - 1]).toBe(target!.version);

    const queueExistsDown = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_approval_verifications') AS exists",
    );
    expect(queueExistsDown.rows[0]!.exists).toBe(false);

    const colDown = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'release_approvals'
          AND column_name IN ('project_id', 'manifest_id', 'source_comment_id', 'source_repo_id')`,
    );
    expect(colDown.rowCount).toBe(0);

    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(versions.slice(targetIdx));

    const queueExistsReUp = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_approval_verifications') AS exists",
    );
    expect(queueExistsReUp.rows[0]!.exists).toBe(true);
  });

  it("fails closed without changing schema when release_approvals already contains a row", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "release_approval_receipts");
    expect(targetIdx).toBeGreaterThan(0);

    // Apply all migrations through 0031, then seed one pre-existing release_approvals row
    await migrateUp(pool);
    await migrateDown(pool, all.length - targetIdx);

    const orgId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('org-pre-0032', 'Pre 0032') RETURNING id",
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO release_approvals (
         org_id, environment, decision, target_sha, release_manifest_digest,
         pipeline_run_id, approver_github_user_id, source_comment_url, decided_at
       ) VALUES ($1, 'uat', 'approved', $2, $3, 'run-pre', 900000001, $4, now())`,
      [orgId, SHA40, DIGEST, COMMENT_URL],
    );

    await expect(migrateUp(pool)).rejects.toThrow(/release_approvals must be empty/);

    // Verify schema was rolled back cleanly: queue table absent, added columns absent, 0032 not recorded
    const queueExists = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'release_approval_verifications') AS exists",
    );
    expect(queueExists.rows[0]!.exists).toBe(false);

    const colCheck = await pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'release_approvals'
          AND column_name IN ('project_id', 'manifest_id', 'source_comment_id', 'source_repo_id')`,
    );
    expect(colCheck.rowCount).toBe(0);

    const migRow = await pool.query(
      "SELECT 1 FROM schema_migrations WHERE version = $1",
      [all[targetIdx]!.version],
    );
    expect(migRow.rowCount).toBe(0);
  });
});
