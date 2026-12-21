import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-2 Migration task_pull_requests (P5-05)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "task_pull_requests");
  if (!target) throw new Error("task_pull_requests migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeEach(async () => {
    migDir = migDir ?? migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });
  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("supports up -> down -> up and creates/drops head_repo_id and task_pull_requests", async () => {
    await migrateUp(pool, migDir);

    // Verify table and column exist
    const colRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'github_pull_requests' AND column_name = 'head_repo_id'
       ) AS exists`,
    );
    expect(colRes.rows[0]!.exists).toBe(true);

    const tblRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'task_pull_requests'
       ) AS exists`,
    );
    expect(tblRes.rows[0]!.exists).toBe(true);

    // Down
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const colAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'github_pull_requests' AND column_name = 'head_repo_id'
       ) AS exists`,
    );
    expect(colAfterDown.rows[0]!.exists).toBe(false);

    const tblAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'task_pull_requests'
       ) AS exists`,
    );
    expect(tblAfterDown.rows[0]!.exists).toBe(false);

    // Re-up
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces PK, CHECK matched_by, index, and FK cascades", async () => {
    await migrateUp(pool, migDir);

    const orgId = randomUUID();
    const projectId = randomUUID();
    const task1Id = randomUUID();
    const task2Id = randomUUID();
    await pool.query("INSERT INTO orgs (id, slug, name) VALUES ($1, 'org-m', 'Org M')", [orgId]);
    await pool.query("INSERT INTO projects (id, org_id, slug, name) VALUES ($1, $2, 'proj-m', 'Proj M')", [
      projectId,
      orgId,
    ]);
    await pool.query(
      "INSERT INTO tasks (id, org_id, project_id, number, title) VALUES ($1, $2, $3, 1, 'T1'), ($4, $2, $3, 2, 'T2')",
      [task1Id, orgId, projectId, task2Id],
    );
    await pool.query("INSERT INTO github_repositories (id, full_name) VALUES (1001, 'example-org/repo-m')");
    await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, 1001)", [
      orgId,
      projectId,
    ]);
    await pool.query(
      `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, head_repo_id, base_ref, base_sha, gh_updated_at)
       VALUES (1001, 10, 5010, 'PR 10', 'open', 'ai/t1', $1, 1001, 'main', $2, now()),
              (1001, 11, 5011, 'PR 11', 'open', 'ai/t2', $1, NULL, 'main', $2, now())`,
      [SHA_A, SHA_B],
    );

    // Invalid matched_by rejected
    await expect(
      pool.query(
        `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
         VALUES ($1, $2, $3, 1001, 10, 'manual')`,
        [orgId, projectId, task1Id],
      ),
    ).rejects.toThrow();

    // Valid insert succeeds
    await pool.query(
      `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
       VALUES ($1, $2, $3, 1001, 10, 'branch')`,
      [orgId, projectId, task1Id],
    );

    // PK prevents linking same PR to a second task in same org
    await expect(
      pool.query(
        `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
         VALUES ($1, $2, $3, 1001, 10, 'title')`,
        [orgId, projectId, task2Id],
      ),
    ).rejects.toThrow();

    // Index exists
    const idx = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'task_pull_requests' AND indexname = 'task_pull_requests_org_task_idx'",
    );
    expect(idx.rows).toHaveLength(1);

    // Deleting task cascades
    await pool.query("DELETE FROM tasks WHERE id = $1", [task1Id]);
    const afterTaskDel = await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 1001 AND pr_number = 10");
    expect(afterTaskDel.rows).toHaveLength(0);

    // Insert link for task 2 and verify project_repositories delete cascades
    await pool.query(
      `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
       VALUES ($1, $2, $3, 1001, 11, 'title')`,
      [orgId, projectId, task2Id],
    );
    await pool.query("DELETE FROM project_repositories WHERE project_id = $1 AND repo_id = 1001", [projectId]);
    const afterRepoUnlink = await pool.query("SELECT 1 FROM task_pull_requests WHERE repo_id = 1001 AND pr_number = 11");
    expect(afterRepoUnlink.rows).toHaveLength(0);
  });
});
