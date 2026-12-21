import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration 0018 & agent_runs queue enhancements", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const targetVersion = "0018";
  let migDir: string;

  beforeEach(async () => {
    migDir = migDir ?? migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });
  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("applies migrations up → down → up cleanly", async () => {
    const all = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(all);

    // Verify 0018 columns exist
    const cols = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_name = 'agent_runs'
          AND column_name IN ('available_at', 'claim_token', 'idempotency_key')
        ORDER BY column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "available_at", is_nullable: "NO" },
      { column_name: "claim_token", is_nullable: "YES" },
      { column_name: "idempotency_key", is_nullable: "YES" },
    ]);

    // Verify index agent_runs_claim_idx exists and old index is dropped
    const idxCheck = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname IN ('agent_runs_claim_idx', 'agent_runs_status_queued_at_idx', 'agent_runs_org_idempotency_key_idx')`,
    );
    const indexNames = idxCheck.rows.map((r) => r.indexname);
    expect(indexNames).toContain("agent_runs_claim_idx");
    expect(indexNames).toContain("agent_runs_org_idempotency_key_idx");
    expect(indexNames).not.toContain("agent_runs_status_queued_at_idx");

    // Roll back migration 0018
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe("0018");

    // Verify columns are dropped
    const colsAfter = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_runs' AND column_name IN ('available_at', 'claim_token', 'idempotency_key')`,
    );
    expect(colsAfter.rows.length).toBe(0);

    // Verify old index is restored
    const idxCheckAfter = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname IN ('agent_runs_claim_idx', 'agent_runs_status_queued_at_idx', 'agent_runs_org_idempotency_key_idx')`,
    );
    const indexNamesAfter = idxCheckAfter.rows.map((r) => r.indexname);
    expect(indexNamesAfter).toContain("agent_runs_status_queued_at_idx");
    expect(indexNamesAfter).not.toContain("agent_runs_claim_idx");
    expect(indexNamesAfter).not.toContain("agent_runs_org_idempotency_key_idx");

    // Re-apply 0018
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0018"]);
  }, 120_000);

  it("DB CHECK enforces idempotency_key format ^[A-Za-z0-9_-]{8,100}$", async () => {
    await migrateUp(pool, migDir);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-chk-queue', 'Org Check Queue') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-queue', 'Proj Queue') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task Queue') RETURNING id",
      [orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-queue', 'Worker Queue', 'mock', '/tmp/w-queue') RETURNING id",
      [orgId],
    );
    const workerId = workerRes.rows[0]!.id;

    // NULL idempotency_key is allowed
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, NULL)",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Valid 8-char key
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, 'abcdefgh')",
      [orgId, taskId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Valid 100-char key with _ and -
    const valid100 = "a_b-c" + "x".repeat(95);
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, $4)",
      [orgId, taskId, workerId, valid100],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [taskId]);

    // Invalid: 7 characters (too short)
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, 'short12')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow();

    // Invalid: 101 characters (too long)
    const invalid101 = "a".repeat(101);
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, $4)",
        [orgId, taskId, workerId, invalid101],
      ),
    ).rejects.toThrow();

    // Invalid: space
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, 'key with space')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow();

    // Invalid: special char (@, !)
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, 'key@invalid!')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow();
  });

  it("partial unique index (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL", async () => {
    await migrateUp(pool, migDir);

    // Org 1
    const org1 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-uniq-1', 'Org 1') RETURNING id")).rows[0]!.id;
    const proj1 = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-1', 'P1') RETURNING id", [org1])).rows[0]!.id;
    const task1 = (await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'T1') RETURNING id", [org1, proj1])).rows[0]!.id;
    const worker1 = (await pool.query<{ id: string }>("INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-1', 'W1', 'mock', '/tmp/w-1') RETURNING id", [org1])).rows[0]!.id;

    // Org 2
    const org2 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-uniq-2', 'Org 2') RETURNING id")).rows[0]!.id;
    const proj2 = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-2', 'P2') RETURNING id", [org2])).rows[0]!.id;
    const task2 = (await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'T2') RETURNING id", [org2, proj2])).rows[0]!.id;
    const worker2 = (await pool.query<{ id: string }>("INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-2', 'W2', 'mock', '/tmp/w-2') RETURNING id", [org2])).rows[0]!.id;

    const key = "shared-key-1234";

    // Insert for org 1 with key
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, $4)",
      [org1, task1, worker1, key],
    );

    // Duplicate key in org 1 must fail (code 23505)
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, $4)",
        [org1, task1, worker1, key],
      ),
    ).rejects.toMatchObject({ code: "23505" });

    // Same key in org 2 must succeed (tenant-scoped)
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, $4)",
      [org2, task2, worker2, key],
    );

    // Multiple NULL idempotency_key in org 1 must succeed (when previous run is terminal)
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [task1]);
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, NULL)",
      [org1, task1, worker1],
    );
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE task_id = $1 AND status = 'QUEUED'", [task1]);
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, idempotency_key) VALUES ($1, $2, $3, NULL)",
      [org1, task1, worker1],
    );
  });
});
