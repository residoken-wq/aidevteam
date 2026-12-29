import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/migrate";
import {
  DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
  purgeExpiredWorkerInstances,
} from "../../src/worker-instance-retention";
import { resetSchema, testPool } from "./helpers";

/** OPS-21 (D-2026-12-29-04, KI-031): retention for stale worker_instances. Fake data only. */
describe("worker_instances retention (OPS-21)", { timeout: 30_000 }, () => {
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

  async function seedInstance(opts: {
    label: string;
    ageDays: number;
    stopped?: boolean;
    orgId?: string | null;
  }): Promise<string> {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (org_id, label, started_at, last_heartbeat_at, stopped_at)
       VALUES (
         $1,
         $2,
         now() - make_interval(days => $3 + 1),
         now() - make_interval(days => $3),
         CASE WHEN $4 THEN now() - make_interval(days => $3) ELSE NULL END
       )
       RETURNING id`,
      [opts.orgId ?? null, opts.label, opts.ageDays, opts.stopped ?? false],
    );
    return res.rows[0]!.id;
  }

  async function seedOrgWithWorkerAndTasks(slug: string): Promise<{
    orgId: string;
    projectId: string;
    workerId: string;
  }> {
    const orgId = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ($1, $1) RETURNING id", [slug])
    ).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $2) RETURNING id",
        [orgId, `${slug}-p`],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, $2, 'Test Worker', 'sdk_agent', $3) RETURNING id",
        [orgId, `${slug}-w`, `/srv/workers/${slug}`],
      )
    ).rows[0]!.id;
    return { orgId, projectId, workerId };
  }

  async function seedRun(opts: {
    orgId: string;
    projectId: string;
    workerId: string;
    taskNumber: number;
    status: "RUNNING" | "SUCCEEDED";
    leaseOwner: string;
    leaseAgeDays?: number;
  }): Promise<string> {
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id",
        [opts.orgId, opts.projectId, opts.taskNumber, `Task ${opts.taskNumber}`],
      )
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [opts.orgId, taskId, opts.workerId],
      )
    ).rows[0]!.id;
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = now(),
              claim_token = gen_random_uuid(),
              lease_owner = $2,
              lease_expires_at = now() + make_interval(days => $3)
        WHERE id = $1`,
      [runId, opts.leaseOwner, opts.leaseAgeDays ?? 1],
    );
    if (opts.status === "SUCCEEDED") {
      await pool.query(
        `UPDATE agent_runs
            SET status = 'SUCCEEDED',
                finished_at = now()
          WHERE id = $1`,
        [runId],
      );
    }
    return runId;
  }

  it("dry-run deletes nothing and reports exact deleted/skipped counts", async () => {
    const { orgId, projectId, workerId } = await seedOrgWithWorkerAndTasks("ret-wi-dry");
    const staleUnref1 = await seedInstance({ label: "stale-unref-internal", ageDays: 45, stopped: true });
    const staleUnref2 = await seedInstance({ label: "stale-unref-remote", ageDays: 31, orgId });
    const staleRefLease = await seedInstance({ label: "stale-ref-running", ageDays: 40, orgId });
    await seedRun({ orgId, projectId, workerId, taskNumber: 1, status: "RUNNING", leaseOwner: staleRefLease });
    const fresh = await seedInstance({ label: "fresh-worker", ageDays: 5, orgId });

    const dry = await purgeExpiredWorkerInstances(pool, {
      retentionDays: DEFAULT_WORKER_INSTANCE_RETENTION_DAYS,
      dryRun: true,
      source: "cli",
    });

    expect(dry.dryRun).toBe(true);
    expect(dry.deleted).toBe(2);
    expect(dry.skipped).toBe(1);

    const remaining = (
      await pool.query<{ id: string }>("SELECT id FROM worker_instances ORDER BY label")
    ).rows.map((r) => r.id);
    expect(remaining.sort()).toEqual([staleUnref1, staleUnref2, staleRefLease, fresh].sort());
    expect(
      (await pool.query("SELECT 1 FROM audit_events WHERE action = 'worker_instance.retention_run'")).rowCount,
    ).toBe(0);
  });

  it("deletes stale unreferenced rows in batches, keeps fresh and referenced rows, and audits counts only", async () => {
    const { orgId, projectId, workerId } = await seedOrgWithWorkerAndTasks("ret-wi-real");

    const staleUnref1 = await seedInstance({ label: "stale-secret-label-01", ageDays: 60, stopped: true });
    const staleUnref2 = await seedInstance({ label: "stale-secret-label-02", ageDays: 35, orgId });
    const staleRefRunning = await seedInstance({ label: "stale-ref-lease-03", ageDays: 40, orgId });
    const staleRefFinished = await seedInstance({ label: "stale-ref-done-04", ageDays: 45, orgId });
    const staleRefToken = await seedInstance({ label: "stale-ref-token-05", ageDays: 50, orgId });
    const freshActive = await seedInstance({ label: "fresh-active-06", ageDays: 2, orgId });
    const freshBoundary = await seedInstance({ label: "fresh-boundary-07", ageDays: 29, orgId });

    await seedRun({ orgId, projectId, workerId, taskNumber: 1, status: "RUNNING", leaseOwner: staleRefRunning });
    await seedRun({ orgId, projectId, workerId, taskNumber: 2, status: "SUCCEEDED", leaseOwner: staleRefFinished });

    // Token FK referencing staleRefToken (linked to a fresh run owned by freshActive so lease_owner is separate).
    const tokenRunId = await seedRun({
      orgId,
      projectId,
      workerId,
      taskNumber: 3,
      status: "SUCCEEDED",
      leaseOwner: freshActive,
    });
    const tokenHash = createHash("sha256").update("fake-run-token-for-ops21").digest("hex");
    await pool.query(
      `INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4, now() - interval '49 days', now() - interval '49 days')`,
      [tokenRunId, orgId, staleRefToken, tokenHash],
    );

    // batchSize: 1 exercises multi-batch loop.
    const res = await purgeExpiredWorkerInstances(pool, {
      retentionDays: 30,
      source: "worker",
      batchSize: 1,
    });

    expect(res.dryRun).toBe(false);
    expect(res.deleted).toBe(2);
    expect(res.skipped).toBe(3);

    const surviving = (
      await pool.query<{ id: string }>("SELECT id FROM worker_instances")
    ).rows.map((r) => r.id);
    expect(surviving.sort()).toEqual(
      [staleRefRunning, staleRefFinished, staleRefToken, freshActive, freshBoundary].sort(),
    );
    expect(surviving).not.toContain(staleUnref1);
    expect(surviving).not.toContain(staleUnref2);

    const audits = await pool.query<{ org_id: string | null; action: string; metadata: Record<string, unknown> }>(
      "SELECT org_id, action, metadata FROM audit_events WHERE action = 'worker_instance.retention_run'",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.org_id).toBeNull();
    expect(audits.rows[0]!.metadata).toEqual({
      source: "worker",
      retentionDays: 30,
      cutoff: res.cutoff,
      deleted: 2,
      skipped: 3,
    });
    const auditJson = JSON.stringify(audits.rows[0]);
    expect(auditJson).not.toContain("stale-secret-label");
    expect(auditJson).not.toContain("stale-ref");
    expect(auditJson).not.toContain(staleUnref1);
    expect(auditJson).not.toContain(staleRefRunning);
  });

  it("writes no audit event when there are zero stale rows", async () => {
    await seedInstance({ label: "fresh-only-worker", ageDays: 3 });

    const res = await purgeExpiredWorkerInstances(pool, {
      retentionDays: 30,
      source: "worker",
    });

    expect(res.deleted).toBe(0);
    expect(res.skipped).toBe(0);
    expect(
      (await pool.query("SELECT 1 FROM audit_events WHERE action = 'worker_instance.retention_run'")).rowCount,
    ).toBe(0);
  });
});
