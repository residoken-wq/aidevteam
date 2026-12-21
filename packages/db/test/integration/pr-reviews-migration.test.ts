import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-2 Migration pr_reviews (P5-06)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "pr_reviews");
  if (!target) throw new Error("pr_reviews migration not found");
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
          WHERE table_schema = 'public' AND table_name = 'pr_reviews'
       ) AS exists`,
    );
    expect(tblRes.rows[0]!.exists).toBe(true);

    // Down
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const tblAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'pr_reviews'
       ) AS exists`,
    );
    expect(tblAfterDown.rows[0]!.exists).toBe(false);

    // Re-up
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces CHECK constraints, FKs, partial unique index, and provider_usage pr_review purpose", async () => {
    await migrateUp(pool, migDir);

    const orgAId = randomUUID();
    const orgBId = randomUUID();
    const projectAId = randomUUID();
    const taskAId = randomUUID();
    const userId = randomUUID();

    await pool.query(
      "INSERT INTO orgs (id, slug, name) VALUES ($1, 'org-a', 'Org A'), ($2, 'org-b', 'Org B')",
      [orgAId, orgBId],
    );
    await pool.query(
      "INSERT INTO users (id, github_user_id, github_login) VALUES ($1, 900000101, 'test-user-101')",
      [userId],
    );
    await pool.query(
      "INSERT INTO projects (id, org_id, slug, name) VALUES ($1, $2, 'proj-a', 'Proj A')",
      [projectAId, orgAId],
    );
    await pool.query(
      "INSERT INTO tasks (id, org_id, project_id, number, title) VALUES ($1, $2, $3, 1, 'Task 1')",
      [taskAId, orgAId, projectAId],
    );
    await pool.query("INSERT INTO github_repositories (id, full_name) VALUES (8001, 'example-org/repo-pr')");
    await pool.query(
      `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
       VALUES (8001, 10, 6010, 'PR 10', 'open', 'ai/t1', $1, 'main', $2, now())`,
      [SHA_A, SHA_B],
    );

    // provider_usage accepts 'pr_review'
    const usageRes = await pool.query<{ id: string }>(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-opus-5-5', 'pr_review', 'reserved', 50000)
       RETURNING id`,
      [orgAId],
    );
    expect(usageRes.rows[0]?.id).toBeDefined();

    // CHECK: completed without verdict -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
         VALUES ($1, $2, $3, 8001, 10, 'completed', $4)`,
        [orgAId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // CHECK: queued with verdict -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, verdict, requested_by)
         VALUES ($1, $2, $3, 8001, 10, 'queued', 'PASS', $4)`,
        [orgAId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // CHECK: failed without inconclusive_reason -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
         VALUES ($1, $2, $3, 8001, 10, 'failed', $4)`,
        [orgAId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // FK: cross-org task_id -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
         VALUES ($1, $2, $3, 8001, 10, 'queued', $4)`,
        [orgBId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // FK: non-existent PR -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
         VALUES ($1, $2, $3, 8001, 999, 'queued', $4)`,
        [orgAId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // Valid queued insert succeeds
    const r1 = await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
       VALUES ($1, $2, $3, 8001, 10, 'queued', $4)
       RETURNING id`,
      [orgAId, projectAId, taskAId, userId],
    );
    const reviewId = r1.rows[0]!.id;

    // Partial unique index: second queued/running for same (repo_id, pr_number) -> rejected
    await expect(
      pool.query(
        `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
         VALUES ($1, $2, $3, 8001, 10, 'running', $4)`,
        [orgAId, projectAId, taskAId, userId],
      ),
    ).rejects.toThrow();

    // Complete first review -> now another queued review is allowed
    await pool.query(
      `UPDATE pr_reviews
          SET status = 'completed', verdict = 'PASS', head_sha = $2, base_sha = $3, completed_at = now()
        WHERE id = $1`,
      [reviewId, SHA_A, SHA_B],
    );

    const r2 = await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
       VALUES ($1, $2, $3, 8001, 10, 'queued', $4)
       RETURNING id`,
      [orgAId, projectAId, taskAId, userId],
    );
    expect(r2.rows[0]?.id).toBeDefined();
  });
});
