import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acquireLease, cleanupStale, listStaleLeases, normalizeLeasePath, releaseLease } from "../../src/leases";
import { WorktreeManager } from "../../src/worktree-manager";

// Integration tests DESTROY the target schema: require an explicit TEST_DATABASE_URL whose database name ends with
// "_test" (same guard as packages/db/test/integration/helpers.ts). No default URL.
const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "";
if (!TEST_DB_URL) throw new Error("TEST_DATABASE_URL is required for integration tests (database name must end with _test)");
if (!/_test$/.test(new URL(TEST_DB_URL).pathname.replace(/^\//, ""))) {
  throw new Error("refusing to run: TEST_DATABASE_URL database name must end with _test");
}

describe("worktree lease management (AC-4, AC-5)", () => {
  let pool: Pool;
  let tmpBase: string;
  let testRepo: string;
  let worktreeRoot: string;
  let manager: WorktreeManager;

  let orgId: string;
  let workerId: string;
  let runIdSuccess: string;
  let runIdFailed: string;
  let runIdCancelled: string;
  let runIdInterrupted: string;
  let runIdRunning: string;
  let runIdQueued: string;

  beforeAll(async () => {
    pool = createPool(TEST_DB_URL, { max: 5 });
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrateUp(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wt-leases-test-"));
    testRepo = path.join(tmpBase, "repo");
    worktreeRoot = path.join(tmpBase, "worktrees");
    fs.mkdirSync(testRepo);
    fs.mkdirSync(worktreeRoot);

    manager = new WorktreeManager();

    // Clean up worktree_leases
    await pool.query("DELETE FROM worktree_leases");

    // Setup fresh org, project, task, worker, and agent_runs
    const uniqueSuffix = `${Date.now().toString(36)}-${Math.floor(Math.random() * 100000)}`;
    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ($1, $2) RETURNING id",
      [`org-${uniqueSuffix}`, "Lease Test Org"],
    );
    orgId = orgRes.rows[0]!.id;

    const projRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-lease', 'Lease Proj') RETURNING id",
      [orgId],
    );
    const projectId = projRes.rows[0]!.id;

    const workerRes = await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'worker-lease', 'Worker Lease', 'mock', '/tmp/wl') RETURNING id",
      [orgId],
    );
    workerId = workerRes.rows[0]!.id;

    // Create runs in various states (each on its own task so concurrent QUEUED/RUNNING runs satisfy agent_runs_one_active_per_task_uniq)
    let nextTaskNumber = 1;
    const createRun = async (targetStatus: string) => {
      const taskNumber = nextTaskNumber++;
      const taskRes = await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id",
        [orgId, projectId, taskNumber, `Task Lease ${taskNumber}`],
      );
      const taskId = taskRes.rows[0]!.id;

      const res = await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      );
      const id = res.rows[0]!.id;
      if (targetStatus === "RUNNING") {
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [id]);
      } else if (["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"].includes(targetStatus)) {
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [id]);
        await pool.query("UPDATE agent_runs SET status = $1 WHERE id = $2", [targetStatus, id]);
      }
      return id;
    };

    runIdSuccess = await createRun("SUCCEEDED");
    runIdFailed = await createRun("FAILED");
    runIdCancelled = await createRun("CANCELLED");
    runIdInterrupted = await createRun("INTERRUPTED");
    runIdRunning = await createRun("RUNNING");
    runIdQueued = await createRun("QUEUED");
  });

  describe("acquireLease and locks (AC-4)", () => {
    it("conflicting paths trigger worktree_in_use; releasing allows re-acquisition", async () => {
      const path1 = path.join(worktreeRoot, "wt-path-1");

      const lease1 = await acquireLease(pool, {
        orgId,
        workerId,
        runId: runIdRunning,
        repoKey: "repo-a",
        path: path1,
        branch: "ai/branch-1",
      });
      expect(lease1.id).toBeDefined();

      // Second lease on the same path fails with worktree_in_use
      await expect(
        acquireLease(pool, {
          orgId,
          workerId,
          runId: runIdQueued,
          repoKey: "repo-b",
          path: path1,
          branch: "ai/branch-2",
        }),
      ).rejects.toMatchObject({ code: "worktree_in_use" });

      // Releasing with a different orgId is rejected (returns false) and leaves lease active
      expect(await releaseLease(pool, lease1.id, "00000000-0000-4000-8000-000000000999")).toBe(false);

      // Release first lease
      const released = await releaseLease(pool, lease1.id, orgId);
      expect(released).toBe(true);

      // Re-releasing is idempotent
      expect(await releaseLease(pool, lease1.id, orgId)).toBe(false);

      // Path can now be acquired again
      const lease2 = await acquireLease(pool, {
        orgId,
        workerId,
        runId: runIdQueued,
        repoKey: "repo-b",
        path: path1,
        branch: "ai/branch-2",
      });
      expect(lease2.id).toBeDefined();
    });

    it("conflicting (repoKey, branch) triggers worktree_in_use", async () => {
      const path1 = path.join(worktreeRoot, "wt-branch-1");
      const path2 = path.join(worktreeRoot, "wt-branch-2");

      const lease1 = await acquireLease(pool, {
        orgId,
        workerId,
        runId: runIdRunning,
        repoKey: "shared-repo",
        path: path1,
        branch: "ai/shared-branch",
      });
      expect(lease1.id).toBeDefined();

      // Second lease with same (repoKey, branch) on different path fails
      await expect(
        acquireLease(pool, {
          orgId,
          workerId,
          runId: runIdQueued,
          repoKey: "shared-repo",
          path: path2,
          branch: "ai/shared-branch",
        }),
      ).rejects.toMatchObject({ code: "worktree_in_use" });
    });

    it("two concurrent acquires for the same path: exactly 1 succeeds, 1 fails", async () => {
      const sharedPath = path.join(worktreeRoot, "wt-concurrent");

      const results = await Promise.allSettled([
        acquireLease(pool, {
          orgId,
          workerId,
          runId: runIdRunning,
          repoKey: "repo-c1",
          path: sharedPath,
          branch: "ai/branch-c1",
        }),
        acquireLease(pool, {
          orgId,
          workerId,
          runId: runIdQueued,
          repoKey: "repo-c2",
          path: sharedPath,
          branch: "ai/branch-c2",
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const rejectedReason = (rejected[0] as PromiseRejectedResult).reason;
      expect(rejectedReason).toMatchObject({ code: "worktree_in_use" });
    });
  });

  describe("listStaleLeases and cleanupStale (AC-5)", () => {
    it("cleans up leases of terminated runs and retains active ones", async () => {
      const wtSuccess = path.join(worktreeRoot, "wt-succ");
      const wtFailed = path.join(worktreeRoot, "wt-fail");
      const wtCancelled = path.join(worktreeRoot, "wt-canc");
      const wtInterrupted = path.join(worktreeRoot, "wt-intr");
      const wtRunning = path.join(worktreeRoot, "wt-runn");
      const wtQueued = path.join(worktreeRoot, "wt-qued");

      fs.mkdirSync(wtSuccess);
      fs.mkdirSync(wtFailed);
      fs.mkdirSync(wtCancelled);
      fs.mkdirSync(wtInterrupted);
      fs.mkdirSync(wtRunning);
      fs.mkdirSync(wtQueued);

      await acquireLease(pool, { orgId, workerId, runId: runIdSuccess, repoKey: "repo", path: wtSuccess, branch: "ai/wt-succ" });
      await acquireLease(pool, { orgId, workerId, runId: runIdFailed, repoKey: "repo", path: wtFailed, branch: "ai/wt-fail" });
      await acquireLease(pool, { orgId, workerId, runId: runIdCancelled, repoKey: "repo", path: wtCancelled, branch: "ai/wt-canc" });
      await acquireLease(pool, { orgId, workerId, runId: runIdInterrupted, repoKey: "repo", path: wtInterrupted, branch: "ai/wt-intr" });
      const leaseRunning = await acquireLease(pool, { orgId, workerId, runId: runIdRunning, repoKey: "repo", path: wtRunning, branch: "ai/wt-runn" });
      const leaseQueued = await acquireLease(pool, { orgId, workerId, runId: runIdQueued, repoKey: "repo", path: wtQueued, branch: "ai/wt-qued" });

      const stale = await listStaleLeases(pool);
      expect(stale).toHaveLength(4);
      const stalePaths = stale.map((s) => s.path);
      expect(stalePaths).toContain(normalizeLeasePath(wtSuccess));
      expect(stalePaths).toContain(normalizeLeasePath(wtFailed));
      expect(stalePaths).toContain(normalizeLeasePath(wtCancelled));
      expect(stalePaths).toContain(normalizeLeasePath(wtInterrupted));
      expect(stalePaths).not.toContain(normalizeLeasePath(wtRunning));
      expect(stalePaths).not.toContain(normalizeLeasePath(wtQueued));

      const report = await cleanupStale(pool, manager, {
        repoPath: testRepo,
        worktreeRoot,
      });

      expect(report.cleaned).toBe(4);
      expect(report.failed).toBe(0);

      // Stale worktrees are removed from disk
      expect(fs.existsSync(wtSuccess)).toBe(false);
      expect(fs.existsSync(wtFailed)).toBe(false);
      expect(fs.existsSync(wtCancelled)).toBe(false);
      expect(fs.existsSync(wtInterrupted)).toBe(false);

      // Active worktrees are preserved
      expect(fs.existsSync(wtRunning)).toBe(true);
      expect(fs.existsSync(wtQueued)).toBe(true);

      // Active leases are still active in DB
      const remainingStale = await listStaleLeases(pool);
      expect(remainingStale).toHaveLength(0);

      const allActiveRes = await pool.query<{ id: string }>(
        "SELECT id FROM worktree_leases WHERE released_at IS NULL",
      );
      const activeIds = allActiveRes.rows.map((r) => r.id);
      expect(activeIds).toContain(leaseRunning.id);
      expect(activeIds).toContain(leaseQueued.id);
    });
  });
});
