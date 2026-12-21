import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-2 Migration fix_loop (P5-08)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "fix_loop");
  if (!target) throw new Error("fix_loop migration not found");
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

  it("supports up -> down -> up finding migration by name", async () => {
    await migrateUp(pool, migDir);

    const tblRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'fix_loop_escalations'
       ) AS exists`,
    );
    expect(tblRes.rows[0]!.exists).toBe(true);

    const colRes = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'agent_runs' AND column_name = 'fix_review_id'
       ) AS exists`,
    );
    expect(colRes.rows[0]!.exists).toBe(true);

    // Down
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const tblAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'fix_loop_escalations'
       ) AS exists`,
    );
    expect(tblAfterDown.rows[0]!.exists).toBe(false);

    const colAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'agent_runs' AND column_name = 'fix_review_id'
       ) AS exists`,
    );
    expect(colAfterDown.rows[0]!.exists).toBe(false);

    // Re-up
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces same-org FK, partial unique index on active/succeeded fix runs, and unique escalation per review", async () => {
    await migrateUp(pool, migDir);

    const orgAId = randomUUID();
    const orgBId = randomUUID();
    const projectAId = randomUUID();
    const projectBId = randomUUID();
    const taskAId = randomUUID();
    const taskBId = randomUUID();
    const workerAId = randomUUID();
    const workerBId = randomUUID();
    const userId = randomUUID();

    await pool.query(
      "INSERT INTO orgs (id, slug, name) VALUES ($1, 'org-a', 'Org A'), ($2, 'org-b', 'Org B')",
      [orgAId, orgBId],
    );
    await pool.query(
      "INSERT INTO users (id, github_user_id, github_login) VALUES ($1, 900000102, 'test-user-102')",
      [userId],
    );
    await pool.query(
      "INSERT INTO projects (id, org_id, slug, name) VALUES ($1, $2, 'proj-a', 'Proj A'), ($3, $4, 'proj-b', 'Proj B')",
      [projectAId, orgAId, projectBId, orgBId],
    );
    await pool.query(
      "INSERT INTO tasks (id, org_id, project_id, number, title) VALUES ($1, $2, $3, 1, 'Task A'), ($4, $5, $6, 1, 'Task B')",
      [taskAId, orgAId, projectAId, taskBId, orgBId, projectBId],
    );
    await pool.query(
      "INSERT INTO workers (id, org_id, slug, name, type, workspace_path) VALUES ($1, $2, 'w-a', 'W A', 'mock', '/srv/workers/a'), ($3, $4, 'w-b', 'W B', 'mock', '/srv/workers/b')",
      [workerAId, orgAId, workerBId, orgBId],
    );
    await pool.query("INSERT INTO github_repositories (id, full_name) VALUES (8002, 'example-org/repo-fix')");
    await pool.query(
      `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
       VALUES (8002, 10, 6010, 'PR 10', 'open', 'ai/t1', $1, 'main', $2, now())`,
      [SHA_A, SHA_B],
    );

    const revARes = await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, verdict, head_sha, base_sha, requested_by)
       VALUES ($1, $2, $3, 8002, 10, 'completed', 'CHANGES_REQUIRED', $4, $5, $6)
       RETURNING id`,
      [orgAId, projectAId, taskAId, SHA_A, SHA_B, userId],
    );
    const reviewAId = revARes.rows[0]!.id;

    // Cross-org FK on agent_runs.fix_review_id -> rejected
    await expect(
      pool.query(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, fix_review_id)
         VALUES ($1, $2, $3, 'QUEUED', $4)`,
        [orgBId, taskBId, workerBId, reviewAId],
      ),
    ).rejects.toThrow();

    // Insert 1st fix run in QUEUED -> allowed
    const run1Res = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, fix_review_id)
       VALUES ($1, $2, $3, 'QUEUED', 1, $4)
       RETURNING id`,
      [orgAId, taskAId, workerAId, reviewAId],
    );
    const run1Id = run1Res.rows[0]!.id;

    // Second QUEUED fix run for same review -> rejected by partial unique index
    await expect(
      pool.query(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, fix_review_id)
         VALUES ($1, $2, $3, 'QUEUED', 2, $4)`,
        [orgAId, taskAId, workerAId, reviewAId],
      ),
    ).rejects.toThrow();

    // Move run1 to RUNNING -> still blocks second QUEUED fix run
    await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [run1Id]);
    await expect(
      pool.query(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, fix_review_id)
         VALUES ($1, $2, $3, 'QUEUED', 2, $4)`,
        [orgAId, taskAId, workerAId, reviewAId],
      ),
    ).rejects.toThrow();

    // Move run1 to FAILED -> allows retry (2nd QUEUED fix run for same review)
    await pool.query("UPDATE agent_runs SET status = 'FAILED' WHERE id = $1", [run1Id]);
    const run2Res = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, fix_review_id)
       VALUES ($1, $2, $3, 'QUEUED', 2, $4)
       RETURNING id`,
      [orgAId, taskAId, workerAId, reviewAId],
    );
    const run2Id = run2Res.rows[0]!.id;

    // Move run2 to RUNNING -> SUCCEEDED -> blocks new QUEUED fix run
    await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [run2Id]);
    await pool.query("UPDATE agent_runs SET status = 'SUCCEEDED' WHERE id = $1", [run2Id]);
    await expect(
      pool.query(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, fix_review_id)
         VALUES ($1, $2, $3, 'QUEUED', 3, $4)`,
        [orgAId, taskAId, workerAId, reviewAId],
      ),
    ).rejects.toThrow();

    // Escalation reason CHECK
    await expect(
      pool.query(
        `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
         VALUES ($1, $2, 8002, 10, $3, 'invalid_reason')`,
        [orgAId, taskAId, reviewAId],
      ),
    ).rejects.toThrow();

    // Escalation same-org FK check
    await expect(
      pool.query(
        `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
         VALUES ($1, $2, 8002, 10, $3, 'max_attempts')`,
        [orgBId, taskBId, reviewAId],
      ),
    ).rejects.toThrow();

    // Escalation insert & uniqueness per (task_id, repo_id, pr_number, review_id)
    await pool.query(
      `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
       VALUES ($1, $2, 8002, 10, $3, 'max_attempts')`,
      [orgAId, taskAId, reviewAId],
    );
    await expect(
      pool.query(
        `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
         VALUES ($1, $2, 8002, 10, $3, 'max_attempts')`,
        [orgAId, taskAId, reviewAId],
      ),
    ).rejects.toThrow();
  });
});
