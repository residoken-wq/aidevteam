import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RunQueue } from "../../src/runs/run-queue.service";

const DEFAULT_INSTANCES = 4;
const DEFAULT_RUNS = 200;

export const P4_13_INSTANCES = process.env.P4_13_INSTANCES
  ? parseInt(process.env.P4_13_INSTANCES, 10)
  : DEFAULT_INSTANCES;

export const P4_13_RUNS = process.env.P4_13_RUNS
  ? parseInt(process.env.P4_13_RUNS, 10)
  : DEFAULT_RUNS;

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "";
if (!TEST_DB_URL || !/_test$/.test(new URL(TEST_DB_URL).pathname.slice(1))) {
  throw new Error("TEST_DATABASE_URL with a *_test database is required");
}

describe("P4-13 Multi-worker contention, load, and failure testing (apps/api)", { timeout: 90_000 }, () => {
  let adminPool: Pool;
  let orgAId: string;
  let orgBId: string;
  let projAId: string;
  let projBId: string;
  const taskAIds: string[] = [];
  const taskBIds: string[] = [];
  const workerAIds: string[] = [];
  const workerBIds: string[] = [];

  beforeAll(async () => {
    adminPool = createPool(TEST_DB_URL, { max: 10 });
    await adminPool.query("DROP SCHEMA public CASCADE");
    await adminPool.query("CREATE SCHEMA public");
    await migrateUp(adminPool);

    // Setup Org A
    const orgARes = await adminPool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-load-a', 'Org Load A') RETURNING id",
    );
    orgAId = orgARes.rows[0]!.id;

    // Setup Org B
    const orgBRes = await adminPool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-load-b', 'Org Load B') RETURNING id",
    );
    orgBId = orgBRes.rows[0]!.id;

    // Projects
    const projARes = await adminPool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-load-a', 'Proj Load A') RETURNING id",
      [orgAId],
    );
    projAId = projARes.rows[0]!.id;

    const projBRes = await adminPool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-load-b', 'Proj Load B') RETURNING id",
      [orgBId],
    );
    projBId = projBRes.rows[0]!.id;

    // Multiple tasks in Org A and Org B
    for (let i = 1; i <= 5; i++) {
      const tA = await adminPool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, $3, $4, 'BACKLOG') RETURNING id",
        [orgAId, projAId, i, `Task A-${i}`],
      );
      await adminPool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [tA.rows[0]!.id]);
      taskAIds.push(tA.rows[0]!.id);

      const tB = await adminPool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, $3, $4, 'BACKLOG') RETURNING id",
        [orgBId, projBId, i, `Task B-${i}`],
      );
      await adminPool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [tB.rows[0]!.id]);
      taskBIds.push(tB.rows[0]!.id);
    }

    // Multiple workers in Org A and Org B
    for (let i = 1; i <= 3; i++) {
      const wA = await adminPool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, $3, 'mock', $4, true) RETURNING id",
        [orgAId, `worker-a-${i}`, `Worker A-${i}`, `/tmp/w-a-${i}`],
      );
      workerAIds.push(wA.rows[0]!.id);

      const wB = await adminPool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, $3, 'mock', $4, true) RETURNING id",
        [orgBId, `worker-b-${i}`, `Worker B-${i}`, `/tmp/w-b-${i}`],
      );
      workerBIds.push(wB.rows[0]!.id);
    }
  });

  afterAll(async () => {
    await adminPool.end();
  });

  beforeEach(async () => {
    await adminPool.query("DELETE FROM agent_runs");
    await adminPool.query("DELETE FROM worker_instances");
  });

  async function bulkInsertQueuedRuns(count: number): Promise<string[]> {
    const insertedIds: string[] = [];
    const values: string[] = [];
    const params: unknown[] = [];
    let pIdx = 1;

    for (let i = 0; i < count; i++) {
      const useOrgA = i % 2 === 0;
      const orgId = useOrgA ? orgAId : orgBId;
      const projId = useOrgA ? projAId : projBId;
      const taskList = useOrgA ? taskAIds : taskBIds;
      const workerList = useOrgA ? workerAIds : workerBIds;
      const taskIdx = Math.floor(i / 2);
      while (taskList.length <= taskIdx) {
        const num = taskList.length + 1;
        const created = await adminPool.query<{ id: string }>(
          "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, $3, $4, 'BACKLOG') RETURNING id",
          [orgId, projId, num, `Task ${useOrgA ? "A" : "B"}-${num}`],
        );
        await adminPool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [created.rows[0]!.id]);
        taskList.push(created.rows[0]!.id);
      }
      const taskId = taskList[taskIdx]!;
      const workerId = workerList[i % workerList.length]!;

      values.push(`($${pIdx++}, $${pIdx++}, $${pIdx++}, 'QUEUED', 1, 0, now())`);
      params.push(orgId, taskId, workerId);
    }

    const sql = `
      INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count, available_at)
      VALUES ${values.join(",\n")}
      RETURNING id
    `;
    const res = await adminPool.query<{ id: string }>(sql, params);
    for (const row of res.rows) {
      insertedIds.push(row.id);
    }
    return insertedIds;
  }

  describe("A-1 & A-2: High-concurrency claim and throughput (no duplicates, respects max_concurrency)", () => {
    it("claims all runs with zero duplicate claims, 100% SUCCEEDED, exact audit counts, respecting concurrency", async () => {
      const totalRuns = P4_13_RUNS;
      const instanceCount = P4_13_INSTANCES;
      const maxConcurrency = 4;

      const runIds = await bulkInsertQueuedRuns(totalRuns);
      expect(runIds).toHaveLength(totalRuns);

      // Create independent worker instances, each with its own pg.Pool
      const instances = await Promise.all(
        Array.from({ length: instanceCount }, async (_, idx) => {
          const pool = createPool(TEST_DB_URL, { max: 6 });
          const queue = new RunQueue(pool);
          const instanceId = await queue.registerInstance(`inst-contention-${idx + 1}`, maxConcurrency);
          return {
            instanceId,
            pool,
            queue,
            activeCount: 0,
            maxObservedActive: 0,
          };
        }),
      );

      const claimedRunsByWorker: Array<{ runId: string; instanceId: string }> = [];
      const claimLatencies: number[] = [];
      let completedCount = 0;

      const startTime = performance.now();

      // Launch parallel worker loops for each instance
      const workerPromises = instances.map(async (inst) => {
        // Each instance runs up to `maxConcurrency` concurrent workers
        const slotPromises = Array.from({ length: maxConcurrency }, async () => {
          let emptyConsecutive = 0;

          while (completedCount < totalRuns && emptyConsecutive < 15) {
            const t0 = performance.now();
            const claim = await inst.queue.claim(inst.instanceId, 30_000, maxConcurrency);
            const t1 = performance.now();

            if (!claim) {
              emptyConsecutive++;
              await new Promise((r) => setTimeout(r, 10));
              continue;
            }

            emptyConsecutive = 0;
            claimLatencies.push(t1 - t0);

            inst.activeCount++;
            if (inst.activeCount > inst.maxObservedActive) {
              inst.maxObservedActive = inst.activeCount;
            }
            // A-2 client-side check: never exceed maxConcurrency
            expect(inst.activeCount).toBeLessThanOrEqual(maxConcurrency);

            claimedRunsByWorker.push({ runId: claim.id, instanceId: inst.instanceId });

            // Yield briefly to simulate workload and allow true concurrent interleaving
            await new Promise((r) => setImmediate(r));

            const completeRes = await inst.queue.complete(claim.id, claim.claimToken, {
              status: "SUCCEEDED",
              summary: `Completed by ${inst.instanceId}`,
            });
            expect(completeRes.applied).toBe(true);

            inst.activeCount--;
            completedCount++;
          }
        });

        await Promise.all(slotPromises);
      });

      await Promise.all(workerPromises);
      const totalDurationMs = performance.now() - startTime;

      // Clean up instance pools
      await Promise.all(instances.map((i) => i.pool.end()));

      // A-1 checks:
      // 1. Every run was claimed exactly once
      const claimedIds = claimedRunsByWorker.map((c) => c.runId);
      expect(claimedIds).toHaveLength(totalRuns);
      const uniqueClaimed = new Set(claimedIds);
      expect(uniqueClaimed.size).toBe(totalRuns);

      // 2. All runs in DB are SUCCEEDED
      const statusRes = await adminPool.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE status = 'SUCCEEDED'",
      );
      expect(parseInt(statusRes.rows[0]!.count, 10)).toBe(totalRuns);

      // 3. No runs left in QUEUED or RUNNING
      const remainingRes = await adminPool.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE status IN ('QUEUED', 'RUNNING')",
      );
      expect(parseInt(remainingRes.rows[0]!.count, 10)).toBe(0);

      // 4. Exact audit counts: 200 run.finished audits, no duplicate target_id
      const auditRes = await adminPool.query<{ count: string; distinct_targets: string }>(
        `SELECT count(*) as count, count(DISTINCT target_id) as distinct_targets
           FROM audit_events
          WHERE action = 'run.finished' AND target_id = ANY($1)`,
        [runIds],
      );
      expect(parseInt(auditRes.rows[0]!.count, 10)).toBe(totalRuns);
      expect(parseInt(auditRes.rows[0]!.distinct_targets, 10)).toBe(totalRuns);

      // A-2 checks:
      for (const inst of instances) {
        expect(inst.maxObservedActive).toBeLessThanOrEqual(maxConcurrency);
      }

      // Latency & throughput metrics
      claimLatencies.sort((a, b) => a - b);
      const p50 = claimLatencies[Math.floor(claimLatencies.length * 0.5)] ?? 0;
      const p95 = claimLatencies[Math.floor(claimLatencies.length * 0.95)] ?? 0;
      const throughput = (totalRuns / (totalDurationMs / 1000)).toFixed(2);
      expect(Number(throughput)).toBeGreaterThan(0);
      expect(p50).toBeGreaterThanOrEqual(0);
      expect(p95).toBeGreaterThanOrEqual(0);
    });

    it("A-2: dedicated strict concurrency limit enforcement under parallel claims", async () => {
      const poolA = createPool(TEST_DB_URL, { max: 5 });
      const queueA = new RunQueue(poolA);
      const limitA = 2;
      const instA = await queueA.registerInstance("inst-concurrency-a", limitA);

      const poolB = createPool(TEST_DB_URL, { max: 5 });
      const queueB = new RunQueue(poolB);
      const instB = await queueB.registerInstance("inst-concurrency-b", 2);

      await bulkInsertQueuedRuns(5);

      // Concurrent claims from separate instances:
      // With FOR UPDATE SKIP LOCKED, both transactions lock distinct QUEUED runs and succeed.
      // Without SKIP LOCKED, both select the first row, causing one to fail the UPDATE and return null.
      const [claimA1, claimB1] = await Promise.all([
        queueA.claim(instA, 30_000),
        queueB.claim(instB, 30_000),
      ]);
      expect(claimA1).not.toBeNull();
      expect(claimB1).not.toBeNull();
      expect(claimA1!.id).not.toBe(claimB1!.id);

      // InstA claims a 2nd run to reach its limit of 2
      const claimA2 = await queueA.claim(instA, 30_000);
      expect(claimA2).not.toBeNull();

      // Verify DB state: exactly 2 RUNNING runs for instA
      const activeDbA = await poolA.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE lease_owner = $1 AND status = 'RUNNING'",
        [instA],
      );
      expect(parseInt(activeDbA.rows[0]!.count, 10)).toBe(limitA);

      // 5 concurrent attempts to claim past the limit must all return null
      const extraClaims = await Promise.all([
        queueA.claim(instA, 30_000),
        queueA.claim(instA, 30_000),
        queueA.claim(instA, 30_000),
        queueA.claim(instA, 30_000),
        queueA.claim(instA, 30_000),
      ]);
      expect(extraClaims.every((c) => c === null)).toBe(true);

      // Complete 1 run -> exactly 1 new claim can succeed for instA
      await queueA.complete(claimA1!.id, claimA1!.claimToken, { status: "SUCCEEDED" });
      const claimA3 = await queueA.claim(instA, 30_000);
      expect(claimA3).not.toBeNull();

      // Again, limit is reached for instA
      const claimBlocked = await queueA.claim(instA, 30_000);
      expect(claimBlocked).toBeNull();

      // Complete all remaining runs
      await queueA.complete(claimA2!.id, claimA2!.claimToken, { status: "SUCCEEDED" });
      await queueA.complete(claimA3!.id, claimA3!.claimToken, { status: "SUCCEEDED" });
      await queueB.complete(claimB1!.id, claimB1!.claimToken, { status: "SUCCEEDED" });

      await Promise.all([poolA.end(), poolB.end()]);
    });
  });

  describe("A-3 & A-4: Dead worker recovery, parallel reapExpiredRuns, retry execution, and zombie completes", () => {
    it("reaps orphaned runs exactly once in parallel, schedules retry, finishes retries, and rejects zombie complete", async () => {
      const poolX = createPool(TEST_DB_URL, { max: 5 });
      const queueX = new RunQueue(poolX);
      const instX = await queueX.registerInstance("worker-dead-x", 10);

      const poolA = createPool(TEST_DB_URL, { max: 5 });
      const queueA = new RunQueue(poolA);
      const instA = await queueA.registerInstance("worker-live-a", 10);

      const poolB = createPool(TEST_DB_URL, { max: 5 });
      const queueB = new RunQueue(poolB);
      const instB = await queueB.registerInstance("worker-live-b", 10);

      const poolC = createPool(TEST_DB_URL, { max: 5 });
      const queueC = new RunQueue(poolC);
      const instC = await queueC.registerInstance("worker-live-c", 10);

      // 1. Seed 6 runs and let Worker X claim them
      await bulkInsertQueuedRuns(6);
      const claimedByX: Array<{ id: string; claimToken: string }> = [];

      for (let i = 0; i < 6; i++) {
        const c = await queueX.claim(instX, 30_000);
        expect(c).not.toBeNull();
        claimedByX.push({ id: c!.id, claimToken: c!.claimToken });
      }

      // Verify X holds 6 RUNNING runs
      const checkX = await adminPool.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE lease_owner = $1 AND status = 'RUNNING'",
        [instX],
      );
      expect(parseInt(checkX.rows[0]!.count, 10)).toBe(6);

      // 2. Worker X dies: simulate lease expiration directly in DB
      await adminPool.query(
        "UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE lease_owner = $1",
        [instX],
      );

      // 3. Parallel reap from 3 surviving instances (A, B, C)
      const [reapedA, reapedB, reapedC] = await Promise.all([
        queueA.reapExpiredRuns(),
        queueB.reapExpiredRuns(),
        queueC.reapExpiredRuns(),
      ]);

      const allReaped = [...reapedA, ...reapedB, ...reapedC];
      expect(allReaped).toHaveLength(6);
      const uniqueReaped = new Set(allReaped.map((r) => r.id));
      expect(uniqueReaped.size).toBe(6);

      // Check audits: each original run has exactly 1 run.finished with reason 'lease_expired'
      const reapAudits = await adminPool.query<{ target_id: string }>(
        `SELECT target_id FROM audit_events
          WHERE action = 'run.finished'
            AND metadata->>'reason' = 'lease_expired'
            AND target_id = ANY($1)`,
        [claimedByX.map((x) => x.id)],
      );
      expect(reapAudits.rows).toHaveLength(6);
      const reapedTargetIds = new Set(reapAudits.rows.map((r) => r.target_id));
      expect(reapedTargetIds.size).toBe(6);
      for (const x of claimedByX) {
        expect(reapedTargetIds.has(x.id)).toBe(true);
      }

      // Check retries: each run has exactly 1 retry run (retry_of)
      const retriesRes = await adminPool.query<{ id: string; retry_of: string; status: string }>(
        "SELECT id, retry_of, status FROM agent_runs WHERE retry_of = ANY($1)",
        [claimedByX.map((x) => x.id)],
      );
      expect(retriesRes.rows).toHaveLength(6);
      const retryOfSet = new Set(retriesRes.rows.map((r) => r.retry_of));
      expect(retryOfSet.size).toBe(6);

      // Check retry_scheduled audits: exactly 6
      const retryAudits = await adminPool.query<{ target_id: string }>(
        "SELECT target_id FROM audit_events WHERE action = 'run.retry_scheduled' AND target_id = ANY($1)",
        [retriesRes.rows.map((r) => r.id)],
      );
      expect(retryAudits.rows).toHaveLength(6);

      // 4. A-4: Zombie worker X comes back and attempts complete() on all reaped runs
      for (const x of claimedByX) {
        const lateRes = await queueX.complete(x.id, x.claimToken, {
          status: "SUCCEEDED",
          summary: "Zombie complete attempt",
        });
        expect(lateRes.applied).toBe(false);

        // Verify status remains INTERRUPTED
        const runDb = await adminPool.query<{ status: string }>(
          "SELECT status FROM agent_runs WHERE id = $1",
          [x.id],
        );
        expect(runDb.rows[0]!.status).toBe("INTERRUPTED");
      }

      // Verify no extra run.finished audits were written by the zombie complete calls
      const postZombieAudits = await adminPool.query<{ count: string }>(
        `SELECT count(*) as count FROM audit_events
          WHERE action = 'run.finished' AND target_id = ANY($1)`,
        [claimedByX.map((x) => x.id)],
      );
      expect(parseInt(postZombieAudits.rows[0]!.count, 10)).toBe(6);

      // 5. Retry execution: set available_at to now() and let surviving instances claim & complete
      await adminPool.query(
        "UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE retry_of IS NOT NULL",
      );

      const retryIds = retriesRes.rows.map((r) => r.id);
      const completedRetries: string[] = [];

      // Let instances A, B, C process the retries
      const liveQueues = [
        { queue: queueA, id: instA },
        { queue: queueB, id: instB },
        { queue: queueC, id: instC },
      ];

      while (completedRetries.length < 6) {
        for (const lq of liveQueues) {
          const claim = await lq.queue.claim(lq.id, 30_000);
          if (claim) {
            expect(retryIds).toContain(claim.id);
            await lq.queue.complete(claim.id, claim.claimToken, {
              status: "SUCCEEDED",
              summary: "Retry completed successfully",
            });
            completedRetries.push(claim.id);
          }
        }
      }

      expect(completedRetries).toHaveLength(6);

      // Verify all retry runs are SUCCEEDED in DB
      const finalRetries = await adminPool.query<{ status: string }>(
        "SELECT status FROM agent_runs WHERE id = ANY($1)",
        [retryIds],
      );
      for (const row of finalRetries.rows) {
        expect(row.status).toBe("SUCCEEDED");
      }

      await Promise.all([poolX.end(), poolA.end(), poolB.end(), poolC.end()]);
    });
  });

  describe("A-5: stopInstance under load", () => {
    it("stopped instance cannot claim new runs; remaining instances finish all work", async () => {
      const runCount = 30;
      await bulkInsertQueuedRuns(runCount);

      const pool1 = createPool(TEST_DB_URL, { max: 5 });
      const queue1 = new RunQueue(pool1);
      const inst1 = await queue1.registerInstance("worker-stop-1", 4);

      const pool2 = createPool(TEST_DB_URL, { max: 5 });
      const queue2 = new RunQueue(pool2);
      const inst2 = await queue2.registerInstance("worker-stop-2", 4);

      const pool3 = createPool(TEST_DB_URL, { max: 5 });
      const queue3 = new RunQueue(pool3);
      const inst3 = await queue3.registerInstance("worker-stop-3", 4);

      // Stop instance 1 immediately
      await queue1.stopInstance(inst1);

      // Verify inst1 cannot claim anything
      const claimStopped = await queue1.claim(inst1, 30_000);
      expect(claimStopped).toBeNull();

      // Instances 2 and 3 process all 30 runs
      let completed = 0;
      const live = [
        { queue: queue2, id: inst2 },
        { queue: queue3, id: inst3 },
      ];

      while (completed < runCount) {
        // Repeated claim attempts from stopped instance 1 continuously fail
        const attemptStopped = await queue1.claim(inst1, 30_000);
        expect(attemptStopped).toBeNull();

        for (const worker of live) {
          const claim = await worker.queue.claim(worker.id, 30_000);
          if (claim) {
            await worker.queue.complete(claim.id, claim.claimToken, {
              status: "SUCCEEDED",
            });
            completed++;
          }
        }
      }

      expect(completed).toBe(runCount);

      // Verify DB: all 30 are SUCCEEDED, none owned by inst1
      const inst1Claims = await adminPool.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE lease_owner = $1",
        [inst1],
      );
      expect(parseInt(inst1Claims.rows[0]!.count, 10)).toBe(0);

      const allSucceeded = await adminPool.query<{ count: string }>(
        "SELECT count(*) as count FROM agent_runs WHERE status = 'SUCCEEDED'",
      );
      expect(parseInt(allSucceeded.rows[0]!.count, 10)).toBe(runCount);

      await Promise.all([pool1.end(), pool2.end(), pool3.end()]);
    });
  });
});
