import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RunQueue } from "../../src/runs/run-queue.service";
import { WorkerProcess } from "../../src/runs/worker-process";
import { RunWorker } from "../../src/runs/run-worker.service";
import { testConfig } from "../helpers";

describe("Worker leases, heartbeat, concurrency limits, and orphaned job recovery (P4-04)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let queue: RunQueue;
  let orgId: string;
  let projectId: string;
  let workerId: string;

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    queue = new RunQueue(pool);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-wl', 'Org Worker Leases') RETURNING id",
    );
    orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-wl', 'Proj WL') RETURNING id",
      [orgId],
    );
    projectId = projRes.rows[0]!.id;

    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 1, 'Task WL') RETURNING id",
      [orgId, projectId],
    );

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-wl', 'Worker WL', 'mock', '/tmp/wl') RETURNING id",
      [orgId],
    );
    workerId = workerRes.rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM agent_runs");
    await pool.query("DELETE FROM worker_instances");
  });

  async function createQueuedRun(num = 1): Promise<string> {
    const taskRes = await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id",
      [orgId, projectId, num + 100, `Task ${num}`],
    );
    const res = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgId, taskRes.rows[0]!.id, workerId],
    );
    return res.rows[0]!.id;
  }

  it("AC-2: Two instances claiming concurrently never claim the same run; respects max_concurrency", async () => {
    const instA = await queue.registerInstance("worker-inst-a", 1);
    const instB = await queue.registerInstance("worker-inst-b", 2);

    const r1 = await createQueuedRun(1);
    const r2 = await createQueuedRun(2);
    const r3 = await createQueuedRun(3);

    // Parallel claims from instA and instB
    const [claimA, claimB1, claimB2] = await Promise.all([
      queue.claim(instA, 30_000),
      queue.claim(instB, 30_000),
      queue.claim(instB, 30_000),
    ]);

    expect(claimA).not.toBeNull();
    expect(claimB1).not.toBeNull();
    expect(claimB2).not.toBeNull();

    // Verify all 3 claimed runs are distinct
    const claimedIds = new Set([claimA!.id, claimB1!.id, claimB2!.id]);
    expect(claimedIds.size).toBe(3);
    expect(claimedIds).toContain(r1);
    expect(claimedIds).toContain(r2);
    expect(claimedIds).toContain(r3);

    // Instance A has concurrency limit 1: cannot claim more while 1 is active
    await createQueuedRun(4);
    const claimAExtra = await queue.claim(instA, 30_000);
    expect(claimAExtra).toBeNull();

    // Instance B has concurrency limit 2: cannot claim more while 2 are active
    const claimBExtra = await queue.claim(instB, 30_000);
    expect(claimBExtra).toBeNull();

    // Complete run for instA -> instA can claim again
    const compA = await queue.complete(claimA!.id, claimA!.claimToken, { status: "SUCCEEDED" });
    expect(compA.applied).toBe(true);

    const claimAAfterComplete = await queue.claim(instA, 30_000);
    expect(claimAAfterComplete).not.toBeNull();
  });

  it("AC-3: Dead instance lease expiry & orphan recovery via reaper; stale complete returns applied: false", async () => {
    const instDead = await queue.registerInstance("worker-dead", 1);
    await queue.registerInstance("worker-reaper", 1);

    const runId = await createQueuedRun(10);
    // Claim with lease that expires in 100ms
    const claimed = await queue.claim(instDead, 100);
    expect(claimed).not.toBeNull();
    expect(claimed!.id).toBe(runId);

    // Instance dead stops heartbeating. Manually expire the lease in DB (or wait)
    await pool.query(
      "UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1",
      [runId],
    );

    // Reaper at instReaper runs
    const reaped = await queue.reapExpiredRuns();
    expect(reaped.length).toBe(1);
    expect(reaped[0]!.id).toBe(runId);

    // Verify run status is INTERRUPTED with error_code 'lease_expired'
    const checkRun = await pool.query<{ status: string; error_code: string }>(
      "SELECT status, error_code FROM agent_runs WHERE id = $1",
      [runId],
    );
    expect(checkRun.rows[0]!.status).toBe("INTERRUPTED");
    expect(checkRun.rows[0]!.error_code).toBe("lease_expired");

    // Verify exactly 1 audit event for this run
    const audits = await pool.query<{ action: string; metadata: { to: string; reason: string } }>(
      "SELECT action, metadata FROM audit_events WHERE target_id = $1 AND action = 'run.finished'",
      [runId],
    );
    expect(audits.rows.length).toBe(1);
    expect(audits.rows[0]!.metadata.to).toBe("INTERRUPTED");
    expect(audits.rows[0]!.metadata.reason).toBe("lease_expired");

    // Dead instance comes back and tries to complete with stale claim_token
    const lateComplete = await queue.complete(runId, claimed!.claimToken, { status: "SUCCEEDED" });
    expect(lateComplete.applied).toBe(false);

    // Status remains INTERRUPTED
    const afterLate = await pool.query<{ status: string }>(
      "SELECT status FROM agent_runs WHERE id = $1",
      [runId],
    );
    expect(afterLate.rows[0]!.status).toBe("INTERRUPTED");

    // Still exactly 1 audit event
    const auditsAfter = await pool.query(
      "SELECT id FROM audit_events WHERE target_id = $1 AND action = 'run.finished'",
      [runId],
    );
    expect(auditsAfter.rows.length).toBe(1);
  });

  it("AC-4: Heartbeat extends lease on running run; cancelled run yields 0 renewal and late result does not overwrite CANCELLED", async () => {
    // Registered with 2 slots: a caller-supplied limit can only tighten the registered one.
    const inst = await queue.registerInstance("worker-active", 2);
    const runId = await createQueuedRun(20);

    const claimed = await queue.claim(inst, 200);
    expect(claimed).not.toBeNull();

    const beforeLease = await pool.query<{ lease_expires_at: Date }>(
      "SELECT lease_expires_at FROM agent_runs WHERE id = $1",
      [runId],
    );
    const beforeMs = new Date(beforeLease.rows[0]!.lease_expires_at).getTime();

    // Heartbeat renews lease (2000 ms avoids host/WSL2 round-trip latency shrinking a 500 ms margin; compared in DB clock)
    const renewResult = await queue.renewLease(inst, runId, claimed!.claimToken, 2000);
    expect(renewResult).toBe(true);

    // Verify lease_expires_at is extended
    const checkLease = await pool.query<{ lease_expires_at: Date; db_now: Date }>(
      "SELECT lease_expires_at, now() AS db_now FROM agent_runs WHERE id = $1",
      [runId],
    );
    const afterMs = new Date(checkLease.rows[0]!.lease_expires_at).getTime();
    const dbNowMs = new Date(checkLease.rows[0]!.db_now).getTime();
    expect(afterMs).toBeGreaterThan(beforeMs);
    expect(afterMs).toBeGreaterThan(dbNowMs + 100);

    // Now test cancellation midway:
    const runId2 = await createQueuedRun(21);
    const claimed2 = await queue.claim(inst, 200, 2); // allow concurrency 2 for test
    expect(claimed2).not.toBeNull();

    // User cancels run2
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE id = $1", [runId2]);

    // Heartbeat renewal on cancelled run returns false (0 rows updated)
    const renewCancelled = await queue.renewLease(inst, runId2, claimed2!.claimToken, 500);
    expect(renewCancelled).toBe(false);

    // Worker late complete on cancelled run returns applied: false
    const lateComp = await queue.complete(runId2, claimed2!.claimToken, { status: "SUCCEEDED" });
    expect(lateComp.applied).toBe(false);

    // Status in DB remains CANCELLED
    const statusRes = await pool.query<{ status: string }>(
      "SELECT status FROM agent_runs WHERE id = $1",
      [runId2],
    );
    expect(statusRes.rows[0]!.status).toBe("CANCELLED");
  });

  it("AC-5: Two reapers running concurrently on the same expired run: exactly 1 transition, 1 audit", async () => {
    const inst = await queue.registerInstance("worker-inst-exp", 1);
    const runId = await createQueuedRun(30);

    const claimed = await queue.claim(inst, 100);
    expect(claimed).not.toBeNull();

    // Force lease to be expired
    await pool.query(
      "UPDATE agent_runs SET lease_expires_at = now() - interval '2 seconds' WHERE id = $1",
      [runId],
    );

    // Run 2 reapers concurrently
    const [reaped1, reaped2] = await Promise.all([
      queue.reapExpiredRuns(),
      queue.reapExpiredRuns(),
    ]);

    const totalReaped = reaped1.length + reaped2.length;
    expect(totalReaped).toBe(1);

    // Exactly 1 audit event
    const audits = await pool.query(
      "SELECT id FROM audit_events WHERE target_id = $1 AND action = 'run.finished'",
      [runId],
    );
    expect(audits.rows.length).toBe(1);
  });

  it("AC-6: Bootstrap does not interrupt valid leased runs of other instances; in-process unleased runs are recovered", async () => {
    const inst = await queue.registerInstance("worker-other-inst", 1);

    // Run 1: has valid lease (active on another instance)
    const run1 = await createQueuedRun(40);
    const claimed1 = await queue.claim(inst, 60_000);
    expect(claimed1).not.toBeNull();

    // Run 2: legacy unleased RUNNING run (e.g. from in-process crash where lease_expires_at IS NULL)
    const run2 = await createQueuedRun(41);
    await pool.query(
      "UPDATE agent_runs SET status = 'RUNNING', lease_owner = NULL, lease_expires_at = NULL WHERE id = $1",
      [run2],
    );

    // Bootstrap run worker service
    const mockRunner = { run: async () => ({ status: "SUCCESS" }) };
    const runWorker = new RunWorker(pool, testConfig(), mockRunner, queue);
    await runWorker.onApplicationBootstrap();

    // Run 1 MUST STILL BE RUNNING (not killed by bootstrap)
    const run1Check = await pool.query<{ status: string }>(
      "SELECT status FROM agent_runs WHERE id = $1",
      [run1],
    );
    expect(run1Check.rows[0]!.status).toBe("RUNNING");

    // Run 2 (unleased) MUST be recovered to INTERRUPTED
    const run2Check = await pool.query<{ status: string; error_code: string }>(
      "SELECT status, error_code FROM agent_runs WHERE id = $1",
      [run2],
    );
    expect(run2Check.rows[0]!.status).toBe("INTERRUPTED");
    expect(run2Check.rows[0]!.error_code).toBe("interrupted");
  });

  it("WorkerProcess: starts, claims and processes jobs, handles graceful stop with stopped_at", async () => {
    const runId = await createQueuedRun(50);

    const worker = new WorkerProcess(pool, {
      databaseUrl: "not_used_in_test",
      workerLabel: "proc-test-1",
      concurrency: 1,
      leaseMs: 5000,
      heartbeatMs: 1000,
      runnerTimeoutMs: 5000,
    });

    try {
      const instId = await worker.start();
      expect(instId).toBeDefined();

      // The background worker loop automatically claims and processes the job
      let finished = false;
      for (let i = 0; i < 30; i++) {
        const runRes = await pool.query<{ status: string }>(
          "SELECT status FROM agent_runs WHERE id = $1",
          [runId],
        );
        if (runRes.rows[0]?.status === "SUCCEEDED") {
          finished = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(finished).toBe(true);

      // Stop worker gracefully
      await worker.stop();

      // Verify worker_instances row has stopped_at set
      const instRow = await pool.query<{ stopped_at: Date | null }>(
        "SELECT stopped_at FROM worker_instances WHERE id = $1",
        [instId],
      );
      expect(instRow.rows[0]!.stopped_at).not.toBeNull();
    } finally {
      await worker.stop();
    }
  });

  it("QA: concurrent claims by one instance never exceed max_concurrency", async () => {
    const inst = await queue.registerInstance("worker-qa-race", 1);
    for (let i = 0; i < 6; i++) await createQueuedRun(200 + i);

    const claims = await Promise.all(
      Array.from({ length: 6 }, () => queue.claim(inst, 30_000, 1)),
    );
    expect(claims.filter((c) => c !== null)).toHaveLength(1);

    const running = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM agent_runs WHERE lease_owner = $1 AND status = 'RUNNING'",
      [inst],
    );
    expect(Number(running.rows[0]!.n)).toBe(1);
  });

  it("QA: a stopped instance cannot claim, even when the limit is passed explicitly", async () => {
    const inst = await queue.registerInstance("worker-qa-stopped", 4);
    await createQueuedRun(210);
    await queue.stopInstance(inst);

    expect(await queue.claim(inst, 30_000, 4)).toBeNull();
    expect(await queue.claim(inst, 30_000)).toBeNull();
  });

  it("QA: a caller-supplied limit cannot raise the registered max_concurrency", async () => {
    const inst = await queue.registerInstance("worker-qa-cap", 1);
    await createQueuedRun(215);
    await createQueuedRun(216);

    expect(await queue.claim(inst, 30_000, 4)).not.toBeNull();
    expect(await queue.claim(inst, 30_000, 4)).toBeNull();
  });

  it("QA: graceful stop keeps renewing the lease while draining, so another reaper does not interrupt the run", async () => {
    const runId = await createQueuedRun(220);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const worker = new WorkerProcess(
      pool,
      {
        databaseUrl: "not_used_in_test",
        workerLabel: "proc-qa-drain",
        concurrency: 1,
        // Lease/heartbeat ratio 5x: a 300/100 ms pair expired on loaded runners when one heartbeat ran late (R-29).
        leaseMs: 1000,
        heartbeatMs: 200,
        runnerTimeoutMs: 5000,
      },
      {
        runner: {
          async run() {
            await gate;
            return { status: "SUCCESS", summary: "slow mock run" };
          },
        },
      },
    );
    const otherReaper = new RunQueue(pool);
    try {
      await worker.start();
      for (let i = 0; i < 100 && worker.getActiveJobCount() === 0; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(worker.getActiveJobCount()).toBe(1);

      const stopping = worker.stop(5000);
      // Lease is 1000 ms; keep another instance's reaper running well past it during the drain.
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        await otherReaper.reapExpiredRuns();
        await new Promise((r) => setTimeout(r, 50));
      }
      release();
      await stopping;

      const row = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
      expect(row.rows[0]!.status).toBe("SUCCEEDED");
    } finally {
      release();
      await worker.stop();
    }
  });

  it("QA: reaper writes the transition and its audit atomically", async () => {
    const inst = await queue.registerInstance("worker-qa-atomic", 2);
    const runA = await createQueuedRun(230);
    const runB = await createQueuedRun(231);
    expect(await queue.claim(inst, 30_000)).not.toBeNull();
    expect(await queue.claim(inst, 30_000)).not.toBeNull();
    await pool.query(
      "UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = ANY($1::uuid[])",
      [[runA, runB]],
    );
    const auditCount = async (): Promise<number> => {
      const r = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM audit_events WHERE action = 'run.finished' AND target_id = ANY($1::text[])",
        [[runA, runB]],
      );
      return Number(r.rows[0]!.n);
    };

    // The second run.finished audit of this reap fails (whichever run comes second). Inside one
    // transaction the first audit is visible to the trigger and both transitions + audits roll back;
    // an audit written outside the transaction would stay behind as an orphan.
    await pool.query(
      `CREATE OR REPLACE FUNCTION qa_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.action = 'run.finished' AND NEW.target_id IN ('${runA}', '${runB}') AND EXISTS (
           SELECT 1 FROM audit_events
            WHERE action = 'run.finished' AND target_id IN ('${runA}', '${runB}')
         ) THEN
           RAISE EXCEPTION 'qa audit failure';
         END IF;
         RETURN NEW;
       END $$`,
    );
    await pool.query(
      "CREATE TRIGGER qa_fail_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION qa_fail_audit()",
    );
    try {
      await expect(queue.reapExpiredRuns()).rejects.toThrow();
    } finally {
      await pool.query("DROP TRIGGER IF EXISTS qa_fail_audit ON audit_events");
      await pool.query("DROP FUNCTION IF EXISTS qa_fail_audit()");
    }
    const rows = await pool.query<{ status: string }>(
      "SELECT status FROM agent_runs WHERE id = ANY($1::uuid[])",
      [[runA, runB]],
    );
    expect(rows.rows.map((r) => r.status)).toEqual(["RUNNING", "RUNNING"]);
    expect(await auditCount()).toBe(0);

    const reaped = await queue.reapExpiredRuns();
    expect(reaped.map((r) => r.id).sort()).toEqual([runA, runB].sort());
    expect(await auditCount()).toBe(2);
  });

  describe("AC-8 Negative Mutation Checks (assert guards must be present)", () => {
    it("mutation 1: reaper must require lease_expires_at < now() (fails if active lease reaped)", async () => {
      const inst = await queue.registerInstance("worker-mut-1", 1);
      const runId = await createQueuedRun(60);

      // Claim with lease 1 hour into future
      const claimed = await queue.claim(inst, 3600_000);
      expect(claimed).not.toBeNull();

      // Run reaper: should NOT reap this run
      const reaped = await queue.reapExpiredRuns();
      expect(reaped.map((r) => r.id)).not.toContain(runId);

      const check = await pool.query<{ status: string }>(
        "SELECT status FROM agent_runs WHERE id = $1",
        [runId],
      );
      expect(check.rows[0]!.status).toBe("RUNNING");
    });

    it("mutation 2: renewLease must require matching claim_token", async () => {
      const inst = await queue.registerInstance("worker-mut-2", 1);
      const runId = await createQueuedRun(70);

      const claimed = await queue.claim(inst, 30_000);
      expect(claimed).not.toBeNull();

      // Wrong claim_token fails to renew
      const wrongToken = "00000000-0000-0000-0000-000000000099";
      const renewedWrong = await queue.renewLease(inst, runId, wrongToken, 30_000);
      expect(renewedWrong).toBe(false);

      // Correct claim_token succeeds
      const renewedCorrect = await queue.renewLease(inst, runId, claimed!.claimToken, 30_000);
      expect(renewedCorrect).toBe(true);
    });

    it("mutation 3: claim must enforce max_concurrency limit", async () => {
      const inst = await queue.registerInstance("worker-mut-3", 1);
      await createQueuedRun(80);
      await createQueuedRun(81);

      // First claim succeeds
      const claim1 = await queue.claim(inst, 30_000);
      expect(claim1).not.toBeNull();

      // Second claim MUST fail because concurrency is 1
      const claim2 = await queue.claim(inst, 30_000);
      expect(claim2).toBeNull();
    });
  });
});
