import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { seed } from "../../src/seed";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration agent_config_versions (P2-05B)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();

  beforeEach(() => resetSchema(pool));
  afterAll(() => pool.end());

  it("backfills existing agents as v1, keeps old runs NULL, and supports up -> down -> up", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "agent_config_versions");
    expect(targetIdx, "migration agent_config_versions must exist").toBeGreaterThan(0);
    const prevVersion = all[targetIdx - 1]!.version;

    const preDir = migrationsDirUpTo(prevVersion);
    try {
      await migrateUp(pool, preDir);
      await seed(pool, { NODE_ENV: "test" });

      const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
      const projId = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-bf', 'Proj BF') RETURNING id",
          [orgId],
        )
      ).rows[0]!.id;
      const workerId = (
        await pool.query<{ id: string }>(
          "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-bf', 'W BF', 'mock', '/tmp/w-bf') RETURNING id",
          [orgId],
        )
      ).rows[0]!.id;
      const paId = (
        await pool.query<{ id: string }>(
          "INSERT INTO provider_accounts (org_id, slug, name, provider, license_status) VALUES ($1, 'pa-bf', 'PA BF', 'anthropic', 'approved') RETURNING id",
          [orgId],
        )
      ).rows[0]!.id;
      const agentId = (
        await pool.query<{ id: string }>(
          `INSERT INTO agents (org_id, slug, name, title, model, provider_account_id, description, capabilities, max_active_tasks)
           VALUES ($1, 'bf-agent', 'Backfill Agent', 'Lead', 'claude-opus-5-5', $2, 'Initial desc', ARRAY['backend'], 4)
           RETURNING id`,
          [orgId, paId],
        )
      ).rows[0]!.id;
      const taskId = (
        await pool.query<{ id: string }>(
          "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, 1, 'Old task', $3) RETURNING id",
          [orgId, projId, agentId],
        )
      ).rows[0]!.id;
      const oldRunId = (
        await pool.query<{ id: string }>(
          "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
          [orgId, taskId, workerId],
        )
      ).rows[0]!.id;

      // Apply target and any newer migrations
      await migrateUp(pool);

      const versions = await pool.query<{
        version: number;
        name: string;
        title: string | null;
        model: string | null;
        provider_account_id: string | null;
        description: string | null;
        capabilities: string[];
        max_active_tasks: number;
      }>(
        `SELECT version, name, title, model, provider_account_id, description, capabilities, max_active_tasks
           FROM agent_config_versions
          WHERE org_id = $1 AND agent_id = $2
          ORDER BY version`,
        [orgId, agentId],
      );
      expect(versions.rows).toEqual([
        {
          version: 1,
          name: "Backfill Agent",
          title: "Lead",
          model: "claude-opus-5-5",
          provider_account_id: paId,
          description: "Initial desc",
          capabilities: ["backend"],
          max_active_tasks: 4,
        },
      ]);

      const oldRun = await pool.query<{ agent_config_version_id: string | null }>(
        "SELECT agent_config_version_id FROM agent_runs WHERE id = $1",
        [oldRunId],
      );
      expect(oldRun.rows[0]!.agent_config_version_id).toBeNull();

      // Down succeeds when only v1 exists and no runs link to agent_config_versions
      const stepsDown = all.length - targetIdx;
      const targetVersion = all[targetIdx]!.version;
      const rolledBack = await migrateDown(pool, stepsDown);
      expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

      const tableCheck = await pool.query(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'agent_config_versions'",
      );
      expect(tableCheck.rowCount).toBe(0);

      // Re-up restores cleanly and backfills again
      await migrateUp(pool);
      const restored = await pool.query<{ version: number }>(
        "SELECT version FROM agent_config_versions WHERE agent_id = $1",
        [agentId],
      );
      expect(restored.rows.map((r) => r.version)).toEqual([1]);
    } finally {
      cleanupMigrationsDir(preDir);
    }
  });

  it("refuses down migration when version > 1 exists or a run is linked to a version", async () => {
    const all = loadMigrations();
    const targetIdx = all.findIndex((m) => m.name === "agent_config_versions");
    expect(targetIdx).toBeGreaterThan(0);
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const projId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-down', 'Proj Down') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-down', 'W Down', 'mock', '/tmp/w-down') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name) VALUES ($1, 'down-agent', 'Down Agent') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, 1, 'T1', $3) RETURNING id",
        [orgId, projId, agentId],
      )
    ).rows[0]!.id;

    // Case 1: linked run with v1 blocks down migration
    const v1Id = (
      await pool.query<{ id: string }>(
        "SELECT id FROM agent_config_versions WHERE agent_id = $1 AND version = 1",
        [agentId],
      )
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status, agent_config_version_id) VALUES ($1, $2, $3, 'QUEUED', $4) RETURNING id",
        [orgId, taskId, workerId, v1Id],
      )
    ).rows[0]!.id;

    const stepsDown = all.length - targetIdx;
    await expect(migrateDown(pool, stepsDown)).rejects.toThrow(/agent_runs|agent_config_versions/);

    // Unlink run and instead create version 2 -> down migration still rejected
    await pool.query("UPDATE agent_runs SET agent_config_version_id = NULL WHERE id = $1", [runId]);
    await pool.query("UPDATE agents SET name = 'Down Agent v2' WHERE id = $1", [agentId]);
    await expect(migrateDown(pool, stepsDown)).rejects.toThrow(/version > 1/);
  });

  it("creates versions only when config columns actually change (IS DISTINCT FROM)", async () => {
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const pa1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider, license_status) VALUES ($1, 'pa-1', 'PA 1', 'anthropic', 'approved') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const pa2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider, license_status) VALUES ($1, 'pa-2', 'PA 2', 'anthropic', 'approved') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const mgrId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name) VALUES ($1, 'mgr-1', 'Manager 1') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name) VALUES ($1, 'cfg-agent', 'Config Agent') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    const countVersions = async () =>
      (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM agent_config_versions WHERE agent_id = $1", [agentId]))
        .rows[0]!.n;

    expect(await countVersions()).toBe(1);

    // Non-config columns must NOT create new versions
    await pool.query("UPDATE agents SET enabled = false WHERE id = $1", [agentId]);
    await pool.query("UPDATE agents SET enabled = true WHERE id = $1", [agentId]);
    await pool.query("UPDATE agents SET reports_to_agent_id = $2 WHERE id = $1", [agentId, mgrId]);
    await pool.query("UPDATE agents SET updated_at = now() + interval '1 minute' WHERE id = $1", [agentId]);
    await pool.query("UPDATE agents SET archived_at = now() WHERE id = $1", [agentId]);
    await pool.query("UPDATE agents SET archived_at = NULL WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(1);

    // No-op updates with identical values must NOT create new versions
    await pool.query(
      `UPDATE agents
          SET name = 'Config Agent',
              title = NULL,
              model = NULL,
              provider_account_id = NULL,
              description = NULL,
              capabilities = '{}',
              max_active_tasks = 3
        WHERE id = $1`,
      [agentId],
    );
    expect(await countVersions()).toBe(1);

    // Each of the 7 config columns creates a new version when changed
    await pool.query("UPDATE agents SET name = 'Config Agent v2' WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(2);

    await pool.query("UPDATE agents SET title = 'Staff Engineer' WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(3);

    await pool.query("UPDATE agents SET model = 'claude-opus-5-5' WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(4);

    await pool.query("UPDATE agents SET provider_account_id = $2 WHERE id = $1", [agentId, pa1]);
    expect(await countVersions()).toBe(5);

    await pool.query("UPDATE agents SET provider_account_id = $2 WHERE id = $1", [agentId, pa2]);
    expect(await countVersions()).toBe(6);

    await pool.query("UPDATE agents SET description = 'Builds APIs' WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(7);

    await pool.query("UPDATE agents SET capabilities = ARRAY['backend', 'sql'] WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(8);

    await pool.query("UPDATE agents SET max_active_tasks = 10 WHERE id = $1", [agentId]);
    expect(await countVersions()).toBe(9);

    // No-op repeat of the latest values creates no extra version
    await pool.query(
      `UPDATE agents
          SET name = 'Config Agent v2',
              capabilities = ARRAY['backend', 'sql'],
              max_active_tasks = 10
        WHERE id = $1`,
      [agentId],
    );
    expect(await countVersions()).toBe(9);
  });

  it("produces consecutive versions without collision under concurrent UPDATEs", async () => {
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name) VALUES ($1, 'conc-agent', 'Concurrent Agent') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    const c1 = await pool.connect();
    const c2 = await pool.connect();
    try {
      await c1.query("BEGIN");
      // c1 locks the agent row first
      await c1.query("UPDATE agents SET model = 'model-a' WHERE id = $1", [agentId]);

      const p2 = (async () => {
        await c2.query("BEGIN");
        await c2.query("UPDATE agents SET model = 'model-b' WHERE id = $1", [agentId]);
        await c2.query("COMMIT");
      })();

      // Give c2 time to reach the row lock before c1 commits
      await new Promise((r) => setTimeout(r, 100));
      await c1.query("COMMIT");
      await p2;
    } finally {
      c1.release();
      c2.release();
    }

    const res = await pool.query<{ version: number; model: string | null }>(
      "SELECT version, model FROM agent_config_versions WHERE agent_id = $1 ORDER BY version",
      [agentId],
    );
    expect(res.rows).toEqual([
      { version: 1, model: null },
      { version: 2, model: "model-a" },
      { version: 3, model: "model-b" },
    ]);
  });

  it("enforces append-only (forbids UPDATE, DELETE, TRUNCATE) and same-org composite FKs", async () => {
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const orgA = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    const agentA = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name) VALUES ($1, 'ao-agent', 'Append Only') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const v1A = (
      await pool.query<{ id: string }>(
        "SELECT id FROM agent_config_versions WHERE agent_id = $1 AND version = 1",
        [agentA],
      )
    ).rows[0]!.id;

    // Append-only checks
    await expect(
      pool.query("UPDATE agent_config_versions SET name = 'Tampered' WHERE id = $1", [v1A]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query("DELETE FROM agent_config_versions WHERE id = $1", [v1A]),
    ).rejects.toThrow(/append-only/);
    await expect(
      pool.query("TRUNCATE TABLE agent_config_versions CASCADE"),
    ).rejects.toThrow(/append-only/);

    // Cross-org FK checks
    await expect(
      pool.query(
        "INSERT INTO agent_config_versions (org_id, agent_id, version, name, max_active_tasks) VALUES ($1, $2, 2, 'X', 3)",
        [orgB, agentA],
      ),
    ).rejects.toThrow(/foreign key/i);

    const paB = (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider) VALUES ($1, 'pa-b-fk', 'PA B', 'anthropic') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;
    await expect(
      pool.query(
        "INSERT INTO agent_config_versions (org_id, agent_id, version, name, provider_account_id, max_active_tasks) VALUES ($1, $2, 2, 'X', $3, 3)",
        [orgA, agentA, paB],
      ),
    ).rejects.toThrow(/foreign key/i);

    // Cross-org FK from agent_runs to agent_config_versions
    const projB = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-b-fk', 'Proj B') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;
    const workerB = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-b-fk', 'W B', 'mock', '/tmp/w-b-fk') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;
    const taskB = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'T B') RETURNING id",
        [orgB, projB],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status, agent_config_version_id) VALUES ($1, $2, $3, 'QUEUED', $4)",
        [orgB, taskB, workerB, v1A],
      ),
    ).rejects.toThrow(/foreign key/i);
  });
});
