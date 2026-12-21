import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration run_retries (P4-08)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "run_retries");
  if (!target) throw new Error("run_retries migration not found");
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

  it("applies migrations up → down → up cleanly (finding migration by name)", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);

    // Initial migrate up
    const applied = await migrateUp(pool, migDir);
    expect(applied).toEqual(versions);

    // Verify columns exist
    const cols = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_name = 'agent_runs'
          AND column_name IN ('retry_of', 'retry_count', 'dead_lettered_at', 'dead_letter_reason')
        ORDER BY column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "dead_letter_reason", is_nullable: "YES" },
      { column_name: "dead_lettered_at", is_nullable: "YES" },
      { column_name: "retry_count", is_nullable: "NO" },
      { column_name: "retry_of", is_nullable: "YES" },
    ]);

    // Roll back migration run_retries
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    // Verify columns dropped
    const colsAfter = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'agent_runs'
          AND column_name IN ('retry_of', 'retry_count', 'dead_lettered_at', 'dead_letter_reason')`,
    );
    expect(colsAfter.rows.length).toBe(0);

    // Re-apply migrations
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);

    // Verify columns exist again
    const colsRe = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'agent_runs'
          AND column_name IN ('retry_of', 'retry_count', 'dead_lettered_at', 'dead_letter_reason')`,
    );
    expect(colsRe.rows.length).toBe(4);
  }, 120_000);

  it("enforces CHECK retry_count BETWEEN 0 AND 3", async () => {
    await migrateUp(pool, migDir);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-retries', 'Org Retries') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-retries', 'Proj Retries') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task Retries') RETURNING id",
      [orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-retries', 'Worker Retries', 'mock', '/tmp/w-retries') RETURNING id",
      [orgId],
    );
    const workerId = workerRes.rows[0]!.id;

    // retry_count = 0 (default) works
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_count) VALUES ($1, $2, $3, 0)",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // retry_count = 3 works
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_count) VALUES ($1, $2, $3, 3)",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // retry_count = -1 fails
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_count) VALUES ($1, $2, $3, -1)",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/retry_count_range/);

    // retry_count = 4 fails
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_count) VALUES ($1, $2, $3, 4)",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/retry_count_range/);
  });

  it("enforces dead_letter pair CHECK (dead_lettered_at IS NULL) = (dead_letter_reason IS NULL)", async () => {
    await migrateUp(pool, migDir);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-dlq', 'Org DLQ') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-dlq', 'Proj DLQ') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task DLQ') RETURNING id",
      [orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-dlq', 'Worker DLQ', 'mock', '/tmp/w-dlq') RETURNING id",
      [orgId],
    );
    const workerId = workerRes.rows[0]!.id;

    // Both NULL works
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, NULL, NULL)",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Both populated with valid reason 'max_retries' works
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, now(), 'max_retries')",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Both populated with valid reason 'circuit_open' works
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, now(), 'circuit_open')",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Only dead_lettered_at fails
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, now(), NULL)",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/dead_letter_pair_check/);

    // Only dead_letter_reason fails
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, NULL, 'max_retries')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/dead_letter_pair_check/);

    // Invalid reason fails reason check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, dead_lettered_at, dead_letter_reason) VALUES ($1, $2, $3, now(), 'other_reason')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/dead_letter_reason_check/);
  });

  it("enforces UNIQUE (retry_of)", async () => {
    await migrateUp(pool, migDir);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-unique-retry', 'Org Unique Retry') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-unique-retry', 'Proj Unique Retry') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task Unique Retry') RETURNING id",
      [orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-ur', 'Worker UR', 'mock', '/tmp/w-ur') RETURNING id",
      [orgId],
    );
    const workerId = workerRes.rows[0]!.id;

    // Run 1
    const run1 = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id) VALUES ($1, $2, $3) RETURNING id",
      [orgId, taskId, workerId],
    );
    const run1Id = run1.rows[0]!.id;
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [run1Id]);
    await pool.query("UPDATE agent_runs SET status = 'FAILED', finished_at = now(), error_code = 'timeout' WHERE id = $1", [run1Id]);

    // First retry for run1 succeeds
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_of, retry_count) VALUES ($1, $2, $3, $4, 1)",
      [orgId, taskId, workerId, run1Id],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Second retry for run1 fails unique constraint
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_of, retry_count) VALUES ($1, $2, $3, $4, 1)",
        [orgId, taskId, workerId, run1Id],
      ),
    ).rejects.toThrow(/retry_of_unique/);
  });

  it("enforces same-org foreign key on retry_of (cross-org retry_of rejected)", async () => {
    await migrateUp(pool, migDir);

    // Org A
    const orgARes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-a', 'Org A') RETURNING id",
    );
    const orgAId = orgARes.rows[0]!.id;
    const projARes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-a', 'Proj A') RETURNING id",
      [orgAId],
    );
    const projAId = projARes.rows[0]!.id;
    const taskARes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task A') RETURNING id",
      [orgAId, projAId],
    );
    const taskAId = taskARes.rows[0]!.id;
    const workerARes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-a', 'Worker A', 'mock', '/tmp/w-a') RETURNING id",
      [orgAId],
    );
    const workerAId = workerARes.rows[0]!.id;
    const runARes = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id) VALUES ($1, $2, $3) RETURNING id",
      [orgAId, taskAId, workerAId],
    );
    const runAId = runARes.rows[0]!.id;

    // Org B
    const orgBRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-b', 'Org B') RETURNING id",
    );
    const orgBId = orgBRes.rows[0]!.id;
    const projBRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-b', 'Proj B') RETURNING id",
      [orgBId],
    );
    const projBId = projBRes.rows[0]!.id;
    const taskBRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task B') RETURNING id",
      [orgBId, projBId],
    );
    const taskBId = taskBRes.rows[0]!.id;
    const workerBRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-b', 'Worker B', 'mock', '/tmp/w-b') RETURNING id",
      [orgBId],
    );
    const workerBId = workerBRes.rows[0]!.id;

    // Attempt to create run in Org B referencing Run A (from Org A) as retry_of -> must fail FK
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, retry_of, retry_count) VALUES ($1, $2, $3, $4, 1)",
        [orgBId, taskBId, workerBId, runAId],
      ),
    ).rejects.toThrow(/retry_of_same_org_fk/);
  });
});
