import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration worker_leases & worker_instances constraints", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  beforeEach(() => resetSchema(pool));
  afterAll(() => pool.end());

  it("applies migrations up → down → up cleanly (AC-1)", async () => {
    const all = loadMigrations().map((m) => m.version);
    expect(await migrateUp(pool)).toEqual(all);

    // Verify worker_instances table exists
    const tableCheck = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'worker_instances'",
    );
    expect(tableCheck.rows.length).toBe(1);

    // Verify agent_runs columns
    const cols = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_name = 'agent_runs'
          AND column_name IN ('lease_owner', 'lease_expires_at')
        ORDER BY column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "lease_expires_at", is_nullable: "YES" },
      { column_name: "lease_owner", is_nullable: "YES" },
    ]);

    // Verify index exists
    const idxCheck = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = 'agent_runs_status_lease_expires_at_idx'",
    );
    expect(idxCheck.rows.length).toBe(1);

    // Roll back from latest migration down to worker_leases (looked up by name)
    const version = loadMigrations().find((m) => m.name === "worker_leases")?.version ?? "";
    const idx = all.indexOf(version);
    expect(idx).toBeGreaterThanOrEqual(0);
    const rolledBack = await migrateDown(pool, all.length - idx);
    expect(rolledBack[rolledBack.length - 1]).toBe(version);

    // Verify worker_instances table is gone
    const tableCheckAfter = await pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'worker_instances'",
    );
    expect(tableCheckAfter.rows.length).toBe(0);

    // Verify agent_runs columns are gone
    const colsAfter = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_runs' AND column_name IN ('lease_owner', 'lease_expires_at')",
    );
    expect(colsAfter.rows.length).toBe(0);

    // Verify index is gone
    const idxCheckAfter = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = 'agent_runs_status_lease_expires_at_idx'",
    );
    expect(idxCheckAfter.rows.length).toBe(0);

    // Re-apply worker_leases
    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(all.slice(idx));
  });

  it("enforces max_concurrency check between 1 and 16 (AC-1)", async () => {
    await migrateUp(pool);

    // Valid values: 1, 8, 16
    await pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-1', 1)");
    await pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-8', 8)");
    await pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-16', 16)");

    // Default value is 1
    const defRes = await pool.query<{ max_concurrency: number }>(
      "INSERT INTO worker_instances (label) VALUES ('w-def') RETURNING max_concurrency",
    );
    expect(defRes.rows[0]!.max_concurrency).toBe(1);

    // Invalid: 0
    await expect(
      pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-bad-0', 0)"),
    ).rejects.toThrow(/check constraint|violates check/i);

    // Invalid: 17
    await expect(
      pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-bad-17', 17)"),
    ).rejects.toThrow(/check constraint|violates check/i);

    // Invalid: -1
    await expect(
      pool.query("INSERT INTO worker_instances (label, max_concurrency) VALUES ('w-bad-neg', -1)"),
    ).rejects.toThrow(/check constraint|violates check/i);
  });

  it("enforces label format ^[A-Za-z0-9._:-]+$ and max length 100 (AC-1)", async () => {
    await migrateUp(pool);

    // Valid labels
    await pool.query("INSERT INTO worker_instances (label) VALUES ('host-01')");
    await pool.query("INSERT INTO worker_instances (label) VALUES ('worker.node_1:8080')");
    await pool.query("INSERT INTO worker_instances (label) VALUES ($1)", ["a".repeat(100)]);

    // Invalid: empty string
    await expect(
      pool.query("INSERT INTO worker_instances (label) VALUES ('')"),
    ).rejects.toThrow(/check constraint|violates check/i);

    // Invalid: contains spaces
    await expect(
      pool.query("INSERT INTO worker_instances (label) VALUES ('worker host')"),
    ).rejects.toThrow(/check constraint|violates check/i);

    // Invalid: contains @
    await expect(
      pool.query("INSERT INTO worker_instances (label) VALUES ('user@host')"),
    ).rejects.toThrow(/check constraint|violates check/i);

    // Invalid: length > 100
    await expect(
      pool.query("INSERT INTO worker_instances (label) VALUES ($1)", ["a".repeat(101)]),
    ).rejects.toThrow(/check constraint|violates check/i);
  });

  it("enforces foreign key from agent_runs.lease_owner to worker_instances.id", async () => {
    await migrateUp(pool);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-wi-test', 'Org WI Test') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-wi', 'Proj WI') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task WI') RETURNING id",
      [orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-wi', 'Worker WI', 'mock', '/tmp/w') RETURNING id",
      [orgId],
    );
    const workerId = workerRes.rows[0]!.id;

    // Non-existent worker_instance id should fail FK
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, lease_owner) VALUES ($1, $2, $3, '00000000-0000-0000-0000-000000000099')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toThrow(/foreign key constraint|violates foreign key/i);

    // Valid instance id should succeed
    const wiRes = await pool.query<{ id: string }>(
      "INSERT INTO worker_instances (label) VALUES ('inst-ok') RETURNING id",
    );
    const instanceId = wiRes.rows[0]!.id;

    const runRes = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, lease_owner) VALUES ($1, $2, $3, $4) RETURNING id",
      [orgId, taskId, workerId, instanceId],
    );
    expect(runRes.rows.length).toBe(1);
  });
});
