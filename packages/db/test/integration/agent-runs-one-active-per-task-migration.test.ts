import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

const INDEX_NAME = "agent_runs_one_active_per_task_uniq";

describe("0050_agent_runs_one_active_per_task migration (P10-03B)", { timeout: 120_000 }, () => {
  let pool: Pool;

  beforeAll(() => {
    pool = testPool();
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  function position(): { version: string; steps: number } {
    const all = loadMigrations();
    const idx = all.findIndex((m) => m.name === "agent_runs_one_active_per_task");
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(all[idx]!.version).toBe("0050");
    return { version: all[idx]!.version, steps: all.length - idx };
  }

  async function seedFixture(): Promise<{
    orgId: string;
    task1Id: string;
    task2Id: string;
    worker1Id: string;
    worker2Id: string;
  }> {
    const orgId = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('one-active-org', 'Org Giả') RETURNING id")
    ).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'one-active-proj', 'Proj Giả') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const task1Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task 1') RETURNING id",
        [orgId, projectId],
      )
    ).rows[0]!.id;
    const task2Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 2, 'Task 2') RETURNING id",
        [orgId, projectId],
      )
    ).rows[0]!.id;
    const worker1Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-1', 'Worker 1', 'mock', '/srv/w-1') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const worker2Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-2', 'Worker 2', 'mock', '/srv/w-2') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    return { orgId, task1Id, task2Id, worker1Id, worker2Id };
  }

  it("applies up -> down -> up cleanly", async () => {
    await migrateUp(pool);
    const { version, steps } = position();

    const idxBefore = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1",
      [INDEX_NAME],
    );
    expect(idxBefore.rows.length).toBe(1);

    const reverted = await migrateDown(pool, steps);
    expect(reverted[reverted.length - 1]).toBe(version);

    const idxAfterDown = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1",
      [INDEX_NAME],
    );
    expect(idxAfterDown.rows.length).toBe(0);

    await migrateUp(pool);
    const idxAfterUp = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'agent_runs' AND indexname = $1",
      [INDEX_NAME],
    );
    expect(idxAfterUp.rows.length).toBe(1);
  });

  it("enforces at most 1 QUEUED/RUNNING run per task while allowing terminal runs and distinct tasks", async () => {
    await migrateUp(pool);
    const { orgId, task1Id, task2Id, worker1Id, worker2Id } = await seedFixture();

    // 1. Insert first QUEUED run on task1 -> OK
    const r1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, task1Id, worker1Id],
      )
    ).rows[0]!.id;

    // 2. Second QUEUED run on same task1 (different worker) -> 23505 unique violation
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
        [orgId, task1Id, worker2Id],
      ),
    ).rejects.toMatchObject({ code: "23505", constraint: INDEX_NAME });

    // 3. Transition r1 to RUNNING; inserting another QUEUED run on task1 -> 23505 unique violation
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [r1]);
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
        [orgId, task1Id, worker2Id],
      ),
    ).rejects.toMatchObject({ code: "23505", constraint: INDEX_NAME });

    // 4. Different task2 can have a QUEUED run simultaneously -> OK
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgId, task2Id, worker2Id],
    );

    // 5. Transition r1 to FAILED; new QUEUED run on task1 -> OK
    await pool.query(
      "UPDATE agent_runs SET status = 'FAILED', finished_at = now(), error_code = 'failed' WHERE id = $1",
      [r1],
    );
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgId, task1Id, worker1Id],
    );
  });

  it("refuses to migrate up when duplicate QUEUED/RUNNING runs already exist without modifying data", async () => {
    await migrateUp(pool);
    const { steps } = position();
    await migrateDown(pool, steps);

    const { orgId, task1Id, worker1Id, worker2Id } = await seedFixture();
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgId, task1Id, worker1Id],
    );
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgId, task1Id, worker2Id],
    );

    await expect(migrateUp(pool)).rejects.toThrow(/1 task\(s\) have more than 1 QUEUED\/RUNNING run/);

    const countRes = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM agent_runs WHERE task_id = $1 AND status = 'QUEUED'",
      [task1Id],
    );
    expect(countRes.rows[0]!.count).toBe(2);
  });
});
