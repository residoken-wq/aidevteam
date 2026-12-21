import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const INDEX_NAME = "agent_runs_org_queued_at_idx";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("Migration 0038 agent_runs_org_queued_at_idx (PERF-01)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "agent_runs_queued_at_idx");
  if (!target) throw new Error("agent_runs_queued_at_idx migration not found");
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

  it("applies migration 0038 up -> down -> up and avoids Seq Scan on dashboard runs7d & recentRuns", async () => {
    const all = loadMigrations(migDir).map((m) => m.version);
    expect(targetVersion).toBe("0038");

    expect(await migrateUp(pool, migDir)).toEqual(all);

    const checkUp = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1`,
      [INDEX_NAME],
    );
    expect(checkUp.rows.map((r) => r.indexname)).toEqual([INDEX_NAME]);

    // Seed enough rows + ANALYZE so planner uses agent_runs_org_queued_at_idx instead of Seq Scan
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('qidx-org', 'QIdx Org') RETURNING id")).rows[0]!.id;
    const projId = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'qidx-proj', 'QIdx Proj') RETURNING id", [orgId])).rows[0]!.id;
    const workerId = (await pool.query<{ id: string }>("INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'qidx-w', 'QIdx W', 'mock', '/tmp/qidx-w') RETURNING id", [orgId])).rows[0]!.id;

    await pool.query(
      `WITH inserted_tasks AS (
         INSERT INTO tasks (org_id, project_id, number, title)
         SELECT $1, $2, gs, 'QIdx Task ' || gs
           FROM generate_series(1, 1500) AS gs
         RETURNING id, number
       )
       INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at)
       SELECT $1, id, $3, 'QUEUED', now() - (number * interval '1 hour')
         FROM inserted_tasks`,
      [orgId, projId, workerId],
    );
    await pool.query("ANALYZE agent_runs");

    const runs7dExplain = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN
       SELECT status, count(*)::int AS count
         FROM agent_runs
        WHERE org_id = $1 AND queued_at >= now() - interval '7 days'
        GROUP BY status`,
      [orgId],
    );
    const runs7dPlan = runs7dExplain.rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(runs7dPlan).toContain(INDEX_NAME);
    expect(runs7dPlan).not.toContain("Seq Scan on agent_runs");

    const recentExplain = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN
       SELECT r.id, p.slug AS project_slug, t.number AS task_number, r.status, r.finished_at
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN projects p ON p.id = t.project_id AND p.org_id = r.org_id
        WHERE r.org_id = $1
        ORDER BY r.queued_at DESC, r.id DESC
        LIMIT 5`,
      [orgId],
    );
    const recentPlan = recentExplain.rows.map((r) => r["QUERY PLAN"]).join("\n");
    expect(recentPlan).toContain(INDEX_NAME);
    expect(recentPlan).not.toContain("Seq Scan on agent_runs");

    // Down 0038
    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0038");

    const checkDown = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1`,
      [INDEX_NAME],
    );
    expect(checkDown.rows).toEqual([]);

    // Re-up
    expect(await migrateUp(pool, migDir)).toEqual(["0038"]);
    const checkReUp = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1`,
      [INDEX_NAME],
    );
    expect(checkReUp.rows.map((r) => r.indexname)).toEqual([INDEX_NAME]);
  });
});
