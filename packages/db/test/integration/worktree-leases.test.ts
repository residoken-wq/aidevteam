import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-4 & AC-7 Migration worktree_leases & constraints", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  beforeEach(() => resetSchema(pool));
  afterAll(() => pool.end());

  it("applies migrations up → down → up cleanly (AC-7)", async () => {
    const all = loadMigrations().map((m) => m.version);
    expect(await migrateUp(pool)).toEqual(all);

    // Verify worktree_leases table exists
    const tableCheck = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'worktree_leases'",
    );
    expect(tableCheck.rows.length).toBe(1);

    // Roll back from the latest migration down to and including worktree_leases (looked up by name: parallel PRs
    // renumber migrations at merge time)
    const version = loadMigrations().find((m) => m.name === "worktree_leases")?.version ?? "";
    const idx = all.indexOf(version);
    expect(idx).toBeGreaterThanOrEqual(0);
    const rolledBack = await migrateDown(pool, all.length - idx);
    expect(rolledBack[rolledBack.length - 1]).toBe(version);

    // Verify worktree_leases table is gone
    const tableCheckAfter = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'worktree_leases'",
    );
    expect(tableCheckAfter.rows.length).toBe(0);

    // Re-apply worktree_leases and everything after it
    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(all.slice(idx));
  }, 120_000);

  async function setupFixtures() {
    await migrateUp(pool);

    const org1Res = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-1', 'Org 1') RETURNING id",
    );
    const org1Id = org1Res.rows[0]!.id;

    const org2Res = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-2', 'Org 2') RETURNING id",
    );
    const org2Id = org2Res.rows[0]!.id;

    const proj1Res = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-1', 'Project 1') RETURNING id",
      [org1Id],
    );
    const proj1Id = proj1Res.rows[0]!.id;

    const task1Res = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task 1') RETURNING id",
      [org1Id, proj1Id],
    );
    const task1Id = task1Res.rows[0]!.id;

    const worker1Res = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-1', 'Worker 1', 'mock', '/tmp/w1') RETURNING id",
      [org1Id],
    );
    const worker1Id = worker1Res.rows[0]!.id;

    const worker2Res = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-2', 'Worker 2', 'mock', '/tmp/w2') RETURNING id",
      [org2Id],
    );
    const worker2Id = worker2Res.rows[0]!.id;

    const run1Res = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [org1Id, task1Id, worker1Id],
    );
    const run1Id = run1Res.rows[0]!.id;

    return { org1Id, org2Id, proj1Id, task1Id, worker1Id, worker2Id, run1Id };
  }

  it("DB CHECK enforces branch name restrictions (AC-1, AC-4)", async () => {
    const { org1Id, worker1Id, run1Id } = await setupFixtures();

    // Valid branch name succeeds
    await pool.query(
      `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
       VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-1', 'ai/P4-05-worktree-manager')`,
      [org1Id, worker1Id, run1Id],
    );

    // Branch without ai/ prefix is rejected
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-2', 'feature-branch')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toThrow();

    // Forbidden branches (main, master, etc.) are rejected
    for (const forbidden of ["main", "master", "develop", "production", "release", "integration"]) {
      await expect(
        pool.query(
          `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
           VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-3', $4)`,
          [org1Id, worker1Id, run1Id, forbidden],
        ),
      ).rejects.toThrow();
    }

    // Branch with .. is rejected
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-4', 'ai/feature..test')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toThrow();

    // Branch ending with .lock or / is rejected
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-5', 'ai/branch.lock')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-6', 'ai/branch/')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toThrow();
  });

  it("DB partial unique indexes enforce single-use of path and (repo_key, branch) (AC-4)", async () => {
    const { org1Id, worker1Id, run1Id } = await setupFixtures();

    // Acquire first lease
    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
       VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-shared', 'ai/P4-05-feature')
       RETURNING id`,
      [org1Id, worker1Id, run1Id],
    );
    const leaseId = insertRes.rows[0]!.id;

    // Second lease with same path fails with 23505 unique violation
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam-other', '/tmp/wt-shared', 'ai/P4-05-other')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toMatchObject({ code: "23505" });

    // Second lease with same (repo_key, branch) fails with 23505 unique violation
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-other', 'ai/P4-05-feature')`,
        [org1Id, worker1Id, run1Id],
      ),
    ).rejects.toMatchObject({ code: "23505" });

    // Release the first lease
    await pool.query("UPDATE worktree_leases SET released_at = now() WHERE id = $1", [leaseId]);

    // Now acquiring same path with different branch succeeds
    await pool.query(
      `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
       VALUES ($1, $2, $3, 'aidevteam-other', '/tmp/wt-shared', 'ai/P4-05-other')`,
      [org1Id, worker1Id, run1Id],
    );

    // And acquiring same (repo_key, branch) with different path succeeds
    await pool.query(
      `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
       VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-other', 'ai/P4-05-feature')`,
      [org1Id, worker1Id, run1Id],
    );
  });

  it("DB enforces cross-org isolation on foreign keys", async () => {
    const { org1Id, org2Id, worker2Id, run1Id } = await setupFixtures();

    // Lease with run from different org is rejected
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-cross', 'ai/cross-test')`,
        [org2Id, worker2Id, run1Id], // org2 but run1 is in org1
      ),
    ).rejects.toThrow();

    // Lease with worker from different org is rejected
    await expect(
      pool.query(
        `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
         VALUES ($1, $2, $3, 'aidevteam', '/tmp/wt-cross', 'ai/cross-test')`,
        [org1Id, worker2Id, run1Id], // org1 and run1 in org1, but worker2 is in org2
      ),
    ).rejects.toThrow();
  });
});
