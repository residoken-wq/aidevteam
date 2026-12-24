import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** SDK-1: migration 0057 (run tokens, org sdk_agent columns, provider_usage.run_id, revoke trigger). Fake data only. */
describe("Migration 0057_sdk_agent_llm_proxy (SDK-1)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "sdk_agent_llm_proxy");
  if (!target) throw new Error("sdk_agent_llm_proxy migration not found");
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

  async function fixture(): Promise<{ orgId: string; runId: string; instanceId: string; otherOrgId: string; otherInstanceId: string }> {
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sdk-a', 'Org SDK A') RETURNING id")).rows[0]!.id;
    const otherOrgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sdk-b', 'Org SDK B') RETURNING id")).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-sdk', 'Proj SDK') RETURNING id", [orgId])
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-sdk', 'W SDK', 'sdk_agent', '/srv/workers/sdk') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task giả') RETURNING id", [
        orgId,
        projectId,
      ])
    ).rows[0]!.id;
    const instanceId = (
      await pool.query<{ id: string }>("INSERT INTO worker_instances (label, org_id) VALUES ('remote:sdk-1', $1) RETURNING id", [orgId])
    ).rows[0]!.id;
    const otherInstanceId = (
      await pool.query<{ id: string }>("INSERT INTO worker_instances (label, org_id) VALUES ('remote:sdk-2', $1) RETURNING id", [otherOrgId])
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>("INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id", [
        orgId,
        taskId,
        workerId,
      ])
    ).rows[0]!.id;
    await pool.query(
      `UPDATE agent_runs SET status = 'RUNNING', claim_token = gen_random_uuid(), lease_owner = $2,
              lease_expires_at = now() + interval '2 minutes', started_at = now() WHERE id = $1`,
      [runId, instanceId],
    );
    return { orgId, runId, instanceId, otherOrgId, otherInstanceId };
  }

  it("applies up → down → up and enforces the new constraints", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    // Before 0057 the sdk_agent worker type does not exist.
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    await pool.query("INSERT INTO orgs (slug, name) VALUES ('legacy-org', 'Legacy Org')");
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);

    const legacy = await pool.query<{ sdk_agent_enabled: boolean; sdk_agent_run_budget_usd_micros: string | null }>(
      "SELECT sdk_agent_enabled, sdk_agent_run_budget_usd_micros FROM orgs WHERE slug = 'legacy-org'",
    );
    expect(legacy.rows[0]).toEqual({ sdk_agent_enabled: false, sdk_agent_run_budget_usd_micros: null });
    await expect(pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = 0 WHERE slug = 'legacy-org'")).rejects.toThrow(
      /orgs_sdk_agent_run_budget_check/,
    );

    const f = await fixture();

    // Token hash must be hex; the org of the token must match the run's org and the instance's org.
    const hash = "a".repeat(64);
    await expect(
      pool.query(
        "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, 'not-hex', now())",
        [f.runId, f.orgId, f.instanceId],
      ),
    ).rejects.toThrow(/run_llm_tokens_token_sha256_hex/);
    await expect(
      pool.query(
        "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now())",
        [f.runId, f.otherOrgId, f.otherInstanceId, hash],
      ),
    ).rejects.toThrow(/run_llm_tokens_run_same_org_fk/);
    await expect(
      pool.query(
        "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now())",
        [f.runId, f.orgId, f.otherInstanceId, hash],
      ),
    ).rejects.toThrow(/run_llm_tokens_instance_same_org_fk/);
    await pool.query(
      "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now() + interval '2 minutes')",
      [f.runId, f.orgId, f.instanceId, hash],
    );
    // Only one live token per run.
    await expect(
      pool.query(
        "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now())",
        [f.runId, f.orgId, f.instanceId, "b".repeat(64)],
      ),
    ).rejects.toThrow(/run_llm_tokens_one_active_per_run/);

    // provider_usage: purpose sdk_agent and run_id with the same org only.
    await expect(
      pool.query(
        "INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros, run_id) VALUES ($1, 'anthropic', 'm', 'sdk_agent', 1, $2)",
        [f.otherOrgId, f.runId],
      ),
    ).rejects.toThrow(/provider_usage_run_same_org_fk/);

    // Renewing the lease does not revoke; leaving RUNNING does.
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1", [f.runId]);
    const live = await pool.query<{ revoked_at: Date | null }>("SELECT revoked_at FROM run_llm_tokens WHERE run_id = $1", [f.runId]);
    expect(live.rows[0]!.revoked_at).toBeNull();
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [f.runId]);
    const revoked = await pool.query<{ revoked_at: Date | null }>("SELECT revoked_at FROM run_llm_tokens WHERE run_id = $1", [f.runId]);
    expect(revoked.rows[0]!.revoked_at).not.toBeNull();

    // Down fails closed while sdk_agent workers exist.
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/workers of type sdk_agent exist/);
    await pool.query("DELETE FROM run_llm_tokens");
    await pool.query("DELETE FROM agent_runs");
    await pool.query("DELETE FROM workers");

    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const tbl = await pool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'run_llm_tokens'");
    expect(tbl.rowCount).toBe(0);
    const col = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'orgs' AND column_name = 'sdk_agent_enabled'",
    );
    expect(col.rowCount).toBe(0);

    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    const reup = await pool.query<{ sdk_agent_enabled: boolean }>("SELECT sdk_agent_enabled FROM orgs WHERE slug = 'legacy-org'");
    expect(reup.rows[0]!.sdk_agent_enabled).toBe(false);
  });
});
