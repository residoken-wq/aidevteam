import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const INDEX_NAMES = [
  "agent_runs_org_active_idx",
  "agent_runs_org_finished_at_idx",
  "agent_runs_org_started_at_idx",
];

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("Migration 0036 agent_runs metrics indexes (P7-02)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "agent_runs_metrics_idx");
  if (!target) throw new Error("agent_runs_metrics_idx migration not found");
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

  it("applies migration 0036 up -> down -> up and serves EXPLAIN with metrics indexes", async () => {
    const all = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(all);

    const checkUp = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      [INDEX_NAMES],
    );
    expect(checkUp.rows.map((r) => r.indexname)).toEqual(INDEX_NAMES);

    // Seed historical rows + ANALYZE so planner chooses BitmapOr across the 3 metrics indexes
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('idx-org', 'Idx Org') RETURNING id")).rows[0]!.id;
    const projId = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'idx-proj', 'Idx Proj') RETURNING id", [orgId])).rows[0]!.id;
    const workerId = (await pool.query<{ id: string }>("INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'idx-w', 'Idx W', 'mock', '/tmp/idx-w') RETURNING id", [orgId])).rows[0]!.id;

    await pool.query(
      `WITH inserted_tasks AS (
         INSERT INTO tasks (org_id, project_id, number, title)
         SELECT $1, $2, gs, 'Idx Task ' || gs
           FROM generate_series(1, 500) AS gs
         RETURNING id
       )
       INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, started_at, finished_at)
       SELECT $1, id, $3, 'QUEUED', now() - interval '60 days', now() - interval '60 days', now() - interval '59 days'
         FROM inserted_tasks`,
      [orgId, projId, workerId],
    );
    await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE org_id = $1", [orgId]);
    await pool.query("UPDATE agent_runs SET status = 'SUCCEEDED' WHERE org_id = $1", [orgId]);
    await pool.query("ANALYZE agent_runs");

    const explainRes = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN
       SELECT status, queued_at, started_at, finished_at, available_at, error_code, lease_expires_at
         FROM agent_runs
        WHERE org_id = $1
          AND (
            status IN ('QUEUED', 'RUNNING')
            OR finished_at > now() - interval '24 hours'
            OR started_at > now() - interval '24 hours'
          )`,
      [orgId],
    );
    const plan = explainRes.rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(plan).toMatch(/agent_runs_org_active_idx|agent_runs_one_active_per_task_uniq/);
    expect(plan).toContain("agent_runs_org_finished_at_idx");
    expect(plan).toContain("agent_runs_org_started_at_idx");

    // Down to 0036
    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe(targetVersion);
    const checkDown = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = ANY($1::text[])`,
      [INDEX_NAMES],
    );
    expect(checkDown.rows).toEqual([]);

    // Re-up
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    const checkReUp = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = ANY($1::text[]) ORDER BY indexname`,
      [INDEX_NAMES],
    );
    expect(checkReUp.rows.map((r) => r.indexname)).toEqual(INDEX_NAMES);
  });
});
