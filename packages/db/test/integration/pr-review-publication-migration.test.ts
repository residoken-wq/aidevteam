import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-2 Migration pr_review_publication (P5-07)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "pr_review_publication");
  if (!target) throw new Error("pr_review_publication migration not found");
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

  it("supports up -> down -> up cleanly", async () => {
    await migrateUp(pool, migDir);

    const colsUp = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'pr_reviews'
          AND column_name IN ('check_run_id', 'check_run_url', 'published_at', 'published_by')
        ORDER BY column_name`,
    );
    expect(colsUp.rows.map((r) => r.column_name)).toEqual([
      "check_run_id",
      "check_run_url",
      "published_at",
      "published_by",
    ]);

    // Down
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const colsDown = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'pr_reviews'
          AND column_name IN ('check_run_id', 'check_run_url', 'published_at', 'published_by')`,
    );
    expect(colsDown.rows).toHaveLength(0);

    // Re-up
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces publication group, positive check_run_id, completed-status, and unique check_run_id constraints", async () => {
    await migrateUp(pool, migDir);

    const orgId = randomUUID();
    const projectId = randomUUID();
    const taskId = randomUUID();
    const userId = randomUUID();

    await pool.query("INSERT INTO orgs (id, slug, name) VALUES ($1, 'org-pub', 'Org Pub')", [orgId]);
    await pool.query("INSERT INTO users (id, github_user_id, github_login) VALUES ($1, 900000109, 'test-user-109')", [
      userId,
    ]);
    await pool.query("INSERT INTO projects (id, org_id, slug, name) VALUES ($1, $2, 'proj-pub', 'Proj Pub')", [
      projectId,
      orgId,
    ]);
    await pool.query("INSERT INTO tasks (id, org_id, project_id, number, title) VALUES ($1, $2, $3, 1, 'Task 1')", [
      taskId,
      orgId,
      projectId,
    ]);
    await pool.query("INSERT INTO github_repositories (id, full_name) VALUES (8009, 'example-org/repo-pub')");
    await pool.query(
      `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
       VALUES (8009, 10, 6019, 'PR 10', 'open', 'ai/t1', $1, 'main', $2, now())`,
      [SHA_A, SHA_B],
    );

    const queuedRes = await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, requested_by)
       VALUES ($1, $2, $3, 8009, 10, 'queued', $4)
       RETURNING id`,
      [orgId, projectId, taskId, userId],
    );
    const queuedId = queuedRes.rows[0]!.id;

    // Cannot publish a non-completed review
    await expect(
      pool.query(
        `UPDATE pr_reviews
            SET check_run_id = 1001, published_at = now(), published_by = $2
          WHERE id = $1`,
        [queuedId, userId],
      ),
    ).rejects.toThrow();

    // Complete the review
    await pool.query(
      `UPDATE pr_reviews
          SET status = 'completed', verdict = 'PASS', head_sha = $2, base_sha = $3, completed_at = now()
        WHERE id = $1`,
      [queuedId, SHA_A, SHA_B],
    );

    // Partial publication columns rejected
    await expect(
      pool.query(`UPDATE pr_reviews SET check_run_id = 1001 WHERE id = $1`, [queuedId]),
    ).rejects.toThrow();

    // Non-positive check_run_id rejected
    await expect(
      pool.query(
        `UPDATE pr_reviews
            SET check_run_id = 0, published_at = now(), published_by = $2
          WHERE id = $1`,
        [queuedId, userId],
      ),
    ).rejects.toThrow();

    // Valid publication succeeds
    await pool.query(
      `UPDATE pr_reviews
          SET check_run_id = 1001,
              check_run_url = 'https://github.com/example-org/repo-pub/runs/1001',
              published_at = now(),
              published_by = $2
        WHERE id = $1`,
      [queuedId, userId],
    );

    // Second completed review cannot reuse the same check_run_id on the same repo
    const secondRes = await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (org_id, project_id, task_id, repo_id, pr_number, status, verdict, head_sha, base_sha, completed_at, requested_by)
       VALUES ($1, $2, $3, 8009, 10, 'completed', 'PASS', $4, $5, now(), $6)
       RETURNING id`,
      [orgId, projectId, taskId, SHA_A, SHA_B, userId],
    );
    await expect(
      pool.query(
        `UPDATE pr_reviews
            SET check_run_id = 1001, published_at = now(), published_by = $2
          WHERE id = $1`,
        [secondRes.rows[0]!.id, userId],
      ),
    ).rejects.toThrow();
  });
});
