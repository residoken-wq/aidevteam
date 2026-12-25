import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** SDK-2a: migration 0058 (run_tool_approvals, run_events, awaiting_approval_since, triggers). Fake data only. */
describe("Migration 0058_run_tool_approvals_events (SDK-2a)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "run_tool_approvals_events");
  if (!target) throw new Error("run_tool_approvals_events migration not found");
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

  async function fixture(): Promise<{ orgId: string; otherOrgId: string; runId: string; instanceId: string }> {
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-alpha', 'Alpha') RETURNING id")).rows[0]!.id;
    const otherOrgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-beta', 'Beta') RETURNING id")).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-alpha', 'Proj Alpha') RETURNING id", [orgId])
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
    return { orgId, otherOrgId, runId, instanceId };
  }

  it("applies up → down → up and enforces constraints and triggers", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);

    const f = await fixture();

    // Approvals: same-org FK, input summary cap, status/decision coherence.
    await expect(
      pool.query("INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary) VALUES ($1, $2, 'Bash', 'ls')", [f.runId, f.otherOrgId]),
    ).rejects.toThrow(/run_tool_approvals_run_same_org_fk/);
    await expect(
      pool.query("INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary) VALUES ($1, $2, 'Bash', $3)", [
        f.runId,
        f.orgId,
        "x".repeat(2001),
      ]),
    ).rejects.toThrow(/run_tool_approvals_input_summary_check/);
    await expect(
      pool.query("INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary, status, decided_at) VALUES ($1, $2, 'Bash', 'ls', 'allowed', now())", [
        f.runId,
        f.orgId,
      ]),
    ).rejects.toThrow(/run_tool_approvals_decision_check/);
    const approvalId = (
      await pool.query<{ id: string }>("INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary) VALUES ($1, $2, 'Bash', 'ls') RETURNING id", [
        f.runId,
        f.orgId,
      ])
    ).rows[0]!.id;
    await pool.query("UPDATE agent_runs SET awaiting_approval_since = now() WHERE id = $1", [f.runId]);

    // Events: kind check, (run_id, seq) unique, same-org FK, append-only.
    await expect(
      pool.query("INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted) VALUES ($1, $2, 1, 'nope', '{}')", [f.runId, f.orgId]),
    ).rejects.toThrow(/run_events_kind_check/);
    await expect(
      pool.query("INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted) VALUES ($1, $2, 1, 'turn', '{}')", [f.runId, f.otherOrgId]),
    ).rejects.toThrow(/run_events_run_same_org_fk/);
    await pool.query("INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted) VALUES ($1, $2, 1, 'turn', '{\"turn\":1}')", [f.runId, f.orgId]);
    await pool.query(
      "INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted, created_at) VALUES ($1, $2, 2, 'turn', '{}', now() - interval '100 days')",
      [f.runId, f.orgId],
    );
    await expect(
      pool.query("INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted) VALUES ($1, $2, 1, 'turn', '{}')", [f.runId, f.orgId]),
    ).rejects.toThrow(/run_events_pkey/);
    await expect(pool.query("UPDATE run_events SET truncated = true WHERE run_id = $1", [f.runId])).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM run_events WHERE run_id = $1", [f.runId])).rejects.toThrow(/append-only/);
    await expect(pool.query("TRUNCATE run_events")).rejects.toThrow(/append-only/);

    // The retention path: GUC on, rows older than 30 days only.
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('aidevteam.run_events_purge', 'on', true)");
      await expect(c.query("DELETE FROM run_events WHERE run_id = $1 AND seq = 1", [f.runId])).rejects.toThrow(/append-only/);
      await c.query("ROLLBACK");
      await c.query("BEGIN");
      await c.query("SELECT set_config('aidevteam.run_events_purge', 'on', true)");
      const del = await c.query("DELETE FROM run_events WHERE run_id = $1 AND seq = 2", [f.runId]);
      expect(del.rowCount).toBe(1);
      await c.query("COMMIT");
      // SET LOCAL ends with the transaction.
      await expect(c.query("DELETE FROM run_events WHERE run_id = $1", [f.runId])).rejects.toThrow(/append-only/);
    } finally {
      c.release();
    }

    // Lease renewal keeps the approval pending; leaving RUNNING expires it, clears the marker and audits.
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1", [f.runId]);
    expect((await pool.query("SELECT status FROM run_tool_approvals WHERE id = $1", [approvalId])).rows[0].status).toBe("pending");
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [f.runId]);
    const expired = await pool.query<{ status: string; note: string; decided_at: Date | null }>(
      "SELECT status, note, decided_at FROM run_tool_approvals WHERE id = $1",
      [approvalId],
    );
    expect(expired.rows[0]).toMatchObject({ status: "expired", note: "run_cancelled" });
    expect(expired.rows[0]!.decided_at).not.toBeNull();
    const run = await pool.query<{ awaiting_approval_since: Date | null }>("SELECT awaiting_approval_since FROM agent_runs WHERE id = $1", [f.runId]);
    expect(run.rows[0]!.awaiting_approval_since).toBeNull();
    const audit = await pool.query("SELECT 1 FROM audit_events WHERE action = 'run_tool_approval.expired' AND target_id = $1", [approvalId]);
    expect(audit.rowCount).toBe(1);

    // Down fails closed while data exists; with the data gone (schema reset in tests) it reverts cleanly.
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/run_tool_approvals rows exist/);
    await pool.query("DELETE FROM run_tool_approvals");
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/run_events rows exist/);
    await pool.query("ALTER TABLE run_events DISABLE TRIGGER run_events_no_update_delete");
    await pool.query("DELETE FROM run_events");
    await pool.query("ALTER TABLE run_events ENABLE TRIGGER run_events_no_update_delete");

    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const tables = await pool.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('run_tool_approvals', 'run_events')",
    );
    expect(tables.rowCount).toBe(0);
    const col = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_runs' AND column_name = 'awaiting_approval_since'",
    );
    expect(col.rowCount).toBe(0);
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
  });
});
