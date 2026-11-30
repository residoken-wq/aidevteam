import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  acquireLease,
  cleanupStale,
  listStaleLeases,
  normalizeLeasePath,
  releaseLease,
  type WorktreeLease,
} from "../../src/leases";
import type { WorktreeManager } from "../../src/worktree-manager";

const DEFAULT_INSTANCES = 4;
const DEFAULT_RUNS = 200;

export const P4_13_INSTANCES = process.env.P4_13_INSTANCES
  ? parseInt(process.env.P4_13_INSTANCES, 10)
  : DEFAULT_INSTANCES;

export const P4_13_RUNS = process.env.P4_13_RUNS
  ? parseInt(process.env.P4_13_RUNS, 10)
  : DEFAULT_RUNS;

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "";
if (!TEST_DB_URL || !/_test$/.test(new URL(TEST_DB_URL).pathname.replace(/^\//, ""))) {
  throw new Error("TEST_DATABASE_URL with a *_test database is required");
}

describe("P4-13 Worktree lease contention and parallel load (packages/worker-runtime)", { timeout: 90_000 }, () => {
  let adminPool: Pool;
  let tmpBase: string;
  let worktreeRoot: string;
  let testRepo: string;

  let orgId: string;
  let projectId: string;
  let taskId: string;
  let workerId: string;
  const runningRunIds: string[] = [];

  beforeAll(async () => {
    adminPool = createPool(TEST_DB_URL, { max: 10 });
    await adminPool.query("DROP SCHEMA public CASCADE");
    await adminPool.query("CREATE SCHEMA public");
    await migrateUp(adminPool);

    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "wt-contention-test-"));
    worktreeRoot = path.join(tmpBase, "worktrees");
    testRepo = path.join(tmpBase, "repo");
    fs.mkdirSync(worktreeRoot, { recursive: true });
    fs.mkdirSync(testRepo, { recursive: true });

    // Setup Org, Project, Task, Worker
    const orgRes = await adminPool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('org-wt-load', 'Org WT Load') RETURNING id",
    );
    orgId = orgRes.rows[0]!.id;

    const projRes = await adminPool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-wt-load', 'Proj WT Load') RETURNING id",
      [orgId],
    );
    projectId = projRes.rows[0]!.id;

    const taskRes = await adminPool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, 1, 'Task WT Load', 'BACKLOG') RETURNING id",
      [orgId, projectId],
    );
    taskId = taskRes.rows[0]!.id;
    await adminPool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [taskId]);

    const workerRes = await adminPool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-wt-load', 'Worker WT Load', 'mock', '/tmp/wt', true) RETURNING id",
      [orgId],
    );
    workerId = workerRes.rows[0]!.id;

    // Create 100 runs in RUNNING state to use for leases
    for (let i = 1; i <= 100; i++) {
      const runRes = await adminPool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      );
      const rId = runRes.rows[0]!.id;
      await adminPool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [rId]);
      runningRunIds.push(rId);
    }
  });

  afterAll(async () => {
    await adminPool.end();
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  beforeEach(async () => {
    await adminPool.query("DELETE FROM worktree_leases");
  });

  describe("B-1: cùng path", () => {
    it("20 concurrent acquireLease calls on the same path -> exactly 1 succeeds, 19 rejected with worktree_in_use", async () => {
      const sharedPath = path.join(worktreeRoot, "wt-b1-shared");
      const clientCount = 20;

      // Create independent pools to simulate separate worker processes
      const pools = Array.from({ length: 4 }, () => createPool(TEST_DB_URL, { max: 6 }));

      try {
        const results = await Promise.allSettled(
          Array.from({ length: clientCount }, (_, idx) => {
            const p = pools[idx % pools.length]!;
            return acquireLease(p, {
              orgId,
              workerId,
              runId: runningRunIds[idx]!,
              repoKey: `repo-${idx}`,
              path: sharedPath,
              branch: `ai/branch-b1-${idx}`,
            });
          }),
        );

        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(19);

        for (const rej of rejected) {
          expect((rej as PromiseRejectedResult).reason).toMatchObject({
            code: "worktree_in_use",
          });
        }

        // Verify in DB that only 1 active lease exists
        const activeRes = await adminPool.query<{ count: string }>(
          "SELECT count(*) as count FROM worktree_leases WHERE released_at IS NULL",
        );
        expect(parseInt(activeRes.rows[0]!.count, 10)).toBe(1);
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    });
  });

  describe("B-2: cùng repo_key + branch", () => {
    it("20 concurrent acquireLease calls on the same repo_key and branch -> exactly 1 succeeds, 19 rejected", async () => {
      const sharedRepo = "shared-repo-b2";
      const sharedBranch = "ai/branch-b2-shared";
      const clientCount = 20;

      const pools = Array.from({ length: 4 }, () => createPool(TEST_DB_URL, { max: 6 }));

      try {
        const results = await Promise.allSettled(
          Array.from({ length: clientCount }, (_, idx) => {
            const p = pools[idx % pools.length]!;
            const uniquePath = path.join(worktreeRoot, `wt-b2-${idx}`);
            return acquireLease(p, {
              orgId,
              workerId,
              runId: runningRunIds[idx]!,
              repoKey: sharedRepo,
              path: uniquePath,
              branch: sharedBranch,
            });
          }),
        );

        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(19);

        for (const rej of rejected) {
          expect((rej as PromiseRejectedResult).reason).toMatchObject({
            code: "worktree_in_use",
          });
        }

        const activeRes = await adminPool.query<{ count: string }>(
          "SELECT count(*) as count FROM worktree_leases WHERE released_at IS NULL",
        );
        expect(parseInt(activeRes.rows[0]!.count, 10)).toBe(1);
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    });
  });

  describe("B-3: path chuẩn hoá", () => {
    it("normalizeLeasePath normalizes win32 and posix path variants identically regardless of host OS", () => {
      // win32 normalization rules: case-insensitive, trailing slashes, forward vs backward slashes, dot-segments
      const win32Variants = [
        "C:\\aidev\\repo",
        "c:\\aidev\\repo\\",
        "C:/aidev/repo",
        "c:/aidev/repo/",
        "c:\\aidev\\..\\aidev\\repo",
        "C:/AIDEV/REPO/.",
      ];
      const win32Normalized = win32Variants.map((v) => normalizeLeasePath(v, "win32"));
      for (const n of win32Normalized) {
        expect(n).toBe(win32Normalized[0]);
      }

      // posix normalization rules: trailing slashes, dot-segments
      const posixVariants = [
        "/tmp/aidev/repo",
        "/tmp/aidev/repo/",
        "/tmp/aidev/./repo",
        "/tmp/aidev/../aidev/repo",
      ];
      const posixNormalized = posixVariants.map((v) => normalizeLeasePath(v, "linux"));
      for (const n of posixNormalized) {
        expect(n).toBe(posixNormalized[0]);
      }
    });

    it("concurrent acquireLease with path variants -> exactly 1 succeeds, others rejected", async () => {
      const baseDir = path.join(worktreeRoot, "wt-b3-norm");
      // Generate path variants that resolve to the same normalized lease path
      const variants = [
        baseDir,
        baseDir + (process.platform === "win32" ? "\\" : "/"),
        path.join(baseDir, "."),
        path.join(worktreeRoot, "wt-b3-norm"),
      ];

      if (process.platform === "win32") {
        variants.push(baseDir.toUpperCase());
        variants.push(baseDir.toLowerCase() + "\\");
        variants.push(baseDir.replace(/\\/g, "/"));
      }

      const results = await Promise.allSettled(
        variants.map((p, idx) =>
          acquireLease(adminPool, {
            orgId,
            workerId,
            runId: runningRunIds[idx]!,
            repoKey: `repo-b3-${idx}`,
            path: p,
            branch: `ai/branch-b3-${idx}`,
          }),
        ),
      );

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(variants.length - 1);

      for (const rej of rejected) {
        expect((rej as PromiseRejectedResult).reason).toMatchObject({
          code: "worktree_in_use",
        });
      }
    });
  });

  describe("B-4: release rồi acquire lại", () => {
    it("50 iterations of contention: exactly 1 winner acquires, releases, and next round acquires", async () => {
      const iterations = 50;
      const contenderCount = 4;
      const targetPath = path.join(worktreeRoot, "wt-b4-loop");
      const pools = Array.from({ length: contenderCount }, () => createPool(TEST_DB_URL, { max: 4 }));

      try {
        for (let iter = 0; iter < iterations; iter++) {
          const results = await Promise.allSettled(
            pools.map((p, idx) =>
              acquireLease(p, {
                orgId,
                workerId,
                runId: runningRunIds[idx]!,
                repoKey: `repo-b4-${iter}`,
                path: targetPath,
                branch: `ai/branch-b4-${iter}-${idx}`,
              }),
            ),
          );

          const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<WorktreeLease>[];
          const rejected = results.filter((r) => r.status === "rejected");

          expect(fulfilled).toHaveLength(1);
          expect(rejected).toHaveLength(contenderCount - 1);

          const winner = fulfilled[0]!.value;
          const released = await releaseLease(adminPool, winner.id);
          expect(released).toBe(true);
        }

        // Final assertion: no active leases remain
        const activeRes = await adminPool.query<{ count: string }>(
          "SELECT count(*) as count FROM worktree_leases WHERE released_at IS NULL",
        );
        expect(parseInt(activeRes.rows[0]!.count, 10)).toBe(0);
      } finally {
        await Promise.all(pools.map((p) => p.end()));
      }
    });
  });

  describe("B-5: listStaleLeases/cleanupStale chạy song song", () => {
    // BUG-P4-13-1: cleanupStale lacks concurrency control (no row-level locking such as FOR UPDATE
    // SKIP LOCKED in listStaleLeases, and cleanupStale does not verify the return value of releaseLease
    // before incrementing report.cleaned). When two workers run cleanupStale concurrently on the same
    // stale leases, both workers fetch the same leases and increment their cleaned count, resulting in
    // double-counting (report1.cleaned + report2.cleaned > totalLeases). Per P4-13 protocol, src/ is not
    // modified and the reproduction is marked with it.fails and BUG-P4-13-1.
    it.fails("parallel cleanupStale from 2 clients: each stale lease is cleaned at most once", async () => {
      // 1. Create 5 stale leases (associated with terminated runs)
      const staleCount = 5;
      const staleRunIds: string[] = [];
      const stalePaths: string[] = [];

      for (let i = 0; i < staleCount; i++) {
        const runRes = await adminPool.query<{ id: string }>(
          "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
          [orgId, taskId, workerId],
        );
        const rId = runRes.rows[0]!.id;
        await adminPool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [rId]);
        await adminPool.query("UPDATE agent_runs SET status = 'SUCCEEDED' WHERE id = $1", [rId]);
        staleRunIds.push(rId);

        const p = path.join(worktreeRoot, `wt-stale-${i}`);
        fs.mkdirSync(p, { recursive: true });
        stalePaths.push(p);

        await acquireLease(adminPool, {
          orgId,
          workerId,
          runId: rId,
          repoKey: "repo-stale",
          path: p,
          branch: `ai/stale-branch-${i}`,
        });
      }

      // Verify listStaleLeases sees all 5
      const staleList = await listStaleLeases(adminPool);
      expect(staleList.length).toBeGreaterThanOrEqual(staleCount);

      // Fake worktree manager that removes directory safely without git
      const fakeManager = {
        remove: async (opts: { path: string }) => {
          if (fs.existsSync(opts.path)) {
            fs.rmSync(opts.path, { recursive: true, force: true });
          }
        },
      } as unknown as WorktreeManager;

      const pool1 = createPool(TEST_DB_URL, { max: 4 });
      const pool2 = createPool(TEST_DB_URL, { max: 4 });

      try {
        const [report1, report2] = await Promise.all([
          cleanupStale(pool1, fakeManager, { repoPath: testRepo, worktreeRoot }),
          cleanupStale(pool2, fakeManager, { repoPath: testRepo, worktreeRoot }),
        ]);

        // Each lease should be cleaned at most once: sum of cleaned count must not exceed staleCount
        expect(report1.cleaned + report2.cleaned).toBeLessThanOrEqual(staleCount);

        // All stale leases must be cleaned from DB
        const remainingStale = await listStaleLeases(adminPool);
        expect(remainingStale).toHaveLength(0);
      } finally {
        await Promise.all([pool1.end(), pool2.end()]);
      }
    });
  });
});
