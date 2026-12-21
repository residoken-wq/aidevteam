import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration 0047 run_patch_proposals (UXR-14)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "run_patch_proposals");
  if (!target) throw new Error("run_patch_proposals migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeAll(async () => {
    migDir = migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });
  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("applies migrations up -> down -> up cleanly", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);

    const applied = await migrateUp(pool, migDir);
    expect(applied).toEqual(versions);

    const cols = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'run_patch_proposals'
        ORDER BY column_name`,
    );
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      "created_at",
      "id",
      "notes",
      "org_id",
      "patch",
      "redacted",
      "run_id",
      "summary",
      "touched_paths",
    ]);

    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const checkTable = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'run_patch_proposals'
       ) AS exists`,
    );
    expect(checkTable.rows[0]!.exists).toBe(false);

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);

    const checkTableRe = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'run_patch_proposals'
       ) AS exists`,
    );
    expect(checkTableRe.rows[0]!.exists).toBe(true);
  });

  it("enforces append-only triggers blocking UPDATE, DELETE and TRUNCATE", async () => {
    await migrateUp(pool, migDir);

    const orgId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('test-org', 'Test Org') RETURNING id",
      )
    ).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-1', 'Project 1') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, description) VALUES ($1, $2, 1, 'T1', 'Desc') RETURNING id",
        [orgId, projectId],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w1', 'Worker 1', 'mock', '/tmp/w1') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      )
    ).rows[0]!.id;

    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO run_patch_proposals (org_id, run_id, summary, patch, touched_paths, notes, redacted)
       VALUES ($1, $2, 'Fix bug', '--- a/a.ts\n+++ b/a.ts\n', ARRAY['a.ts'], ARRAY['note'], false)
       RETURNING id`,
      [orgId, runId],
    );
    const proposalId = inserted.rows[0]!.id;

    await expect(
      pool.query("UPDATE run_patch_proposals SET summary = 'tampered' WHERE id = $1", [proposalId]),
    ).rejects.toThrow(/append-only: UPDATE is not allowed/);

    await expect(
      pool.query("DELETE FROM run_patch_proposals WHERE id = $1", [proposalId]),
    ).rejects.toThrow(/append-only: DELETE is not allowed/);

    await expect(pool.query("TRUNCATE TABLE run_patch_proposals")).rejects.toThrow(
      /append-only: TRUNCATE is not allowed/,
    );
  });
});
