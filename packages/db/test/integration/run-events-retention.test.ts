import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CliUsageError } from "../../src/admin";
import { migrateUp } from "../../src/migrate";
import { parseRunEventsRetentionArgs, purgeExpiredRunEvents, validateRunEventsRetentionDays } from "../../src/run-events-retention";
import { resetSchema, testPool } from "./helpers";

/** SDK-2a: run_events retention (90 days default, D-3 style command). Fake data only. */
describe("run_events retention (SDK-2a)", { timeout: 60_000 }, () => {
  let pool: Pool;

  beforeAll(() => {
    pool = testPool();
  });
  beforeEach(async () => {
    await resetSchema(pool);
    await migrateUp(pool);
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function runIn(slug: string): Promise<{ orgId: string; runId: string }> {
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ($1, $1) RETURNING id", [slug])).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $2) RETURNING id", [orgId, `${slug}-p`])
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, $2, 'W', 'sdk_agent', $3) RETURNING id",
        [orgId, `${slug}-w`, `/srv/workers/${slug}`],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task giả') RETURNING id", [
        orgId,
        projectId,
      ])
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>("INSERT INTO agent_runs (org_id, task_id, worker_id) VALUES ($1, $2, $3) RETURNING id", [orgId, taskId, workerId])
    ).rows[0]!.id;
    return { orgId, runId };
  }

  async function event(r: { orgId: string; runId: string }, seq: number, ageDays: number): Promise<void> {
    await pool.query(
      `INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted, created_at)
       VALUES ($1, $2, $3, 'turn', '{"turn":1}', now() - make_interval(days => $4))`,
      [r.runId, r.orgId, seq, ageDays],
    );
  }

  it("dry run counts and changes nothing; delete removes only old rows and audits counts per org", async () => {
    const a = await runIn("org-alpha");
    const b = await runIn("org-beta");
    await event(a, 1, 120);
    await event(a, 2, 95);
    await event(a, 3, 10);
    await event(b, 1, 200);
    await event(b, 2, 1);

    const dry = await purgeExpiredRunEvents(pool, { retentionDays: 90, dryRun: true, source: "cli" });
    expect(dry.total).toBe(3);
    expect(dry.byOrg).toEqual({ [a.orgId]: 2, [b.orgId]: 1 });
    expect((await pool.query("SELECT 1 FROM run_events")).rowCount).toBe(5);
    expect((await pool.query("SELECT 1 FROM audit_events WHERE action = 'run_events.retention_purged'")).rowCount).toBe(0);

    const res = await purgeExpiredRunEvents(pool, { retentionDays: 90, source: "cli", batchSize: 1 });
    expect(res.total).toBe(3);
    const left = await pool.query<{ org_id: string; seq: number }>("SELECT org_id, seq FROM run_events ORDER BY org_id, seq");
    expect(left.rows.map((r) => r.seq).sort()).toEqual([2, 3].sort());
    const audits = await pool.query<{ org_id: string; metadata: Record<string, unknown> }>(
      "SELECT org_id, metadata FROM audit_events WHERE action = 'run_events.retention_purged' ORDER BY occurred_at",
    );
    expect(audits.rowCount).toBe(2);
    const byOrg = Object.fromEntries(audits.rows.map((r) => [r.org_id, r.metadata]));
    expect(byOrg[a.orgId]).toMatchObject({ events: 2, retentionDays: 90, source: "cli" });
    expect(byOrg[b.orgId]).toMatchObject({ events: 1 });
    // Counts only, no payload content.
    expect(JSON.stringify(audits.rows)).not.toContain("turn");

    // Outside the retention path the table stays append-only.
    await expect(pool.query("DELETE FROM run_events")).rejects.toThrow(/append-only/);
  });

  it("validates days and CLI flags like the D-3 command", () => {
    expect(() => validateRunEventsRetentionDays(29)).toThrow();
    expect(validateRunEventsRetentionDays(90)).toBe(90);
    expect(parseRunEventsRetentionArgs(["run", "--dry-run"])).toEqual({ dryRun: true, days: 90 });
    expect(parseRunEventsRetentionArgs(["run", "--yes-delete-data", "--days", "120"])).toEqual({ dryRun: false, days: 120 });
    expect(() => parseRunEventsRetentionArgs(["run"])).toThrow(CliUsageError);
    expect(() => parseRunEventsRetentionArgs(["run", "--dry-run", "--yes-delete-data"])).toThrow(CliUsageError);
    expect(() => parseRunEventsRetentionArgs(["run", "--dry-run", "--days", "10"])).toThrow(CliUsageError);
  });
});
