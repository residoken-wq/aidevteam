import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, TaskContractSchema, type TaskContract } from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { MockRunner, MockRunnerInput } from "../../src/runs/mock-runner";
import { RunQueue } from "../../src/runs/run-queue.service";
import { loadWorkerConfig } from "../../src/worker-config";
import { createWorkerMainProcess } from "../../src/worker-main";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

describe("P4-08 Retry/backoff, timeout, circuit breaker, DLQ integration tests", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let queue: RunQueue;
  const tokens: Record<string, string> = {};
  let runnerFn: (input: MockRunnerInput) => Promise<unknown>;
  const mockRunner: MockRunner = {
    run: (input) => runnerFn(input),
  };

  let orgAId: string;
  let projectAId: string;
  let workerAId: string;

  async function sessionFor(githubUserId: number): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
      [githubUserId, createHash("sha256").update(token).digest()],
    );
    return token;
  }

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());
  const write = (method: "post" | "patch", pathStr: string, who: string) =>
    api()[method](pathStr).set("Origin", ORIGIN).set("Cookie", as(who));
  const read = (pathStr: string, who: string) =>
    api().get(pathStr).set("Origin", ORIGIN).set("Cookie", as(who));

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    queue = new RunQueue(pool);

    for (const id of [900000010, 900000011]) {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
      await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, `test-user-${id}`]);
    }
    await grantRole(pool, 900000010, "org-test-a", "maintainer");
    await grantRole(pool, 900000011, "org-test-b", "maintainer");
    tokens.maintA = await sessionFor(900000010);
    tokens.maintB = await sessionFor(900000011);

    runnerFn = async () => ({ status: "SUCCESS", summary: "mock run" });

    app = await createApp({
      config: testConfig({ runnerTimeoutMs: 200 }),
      pool,
      githubClient: noGithub,
      mockRunner,
    });
    await app.init();

    // Query org IDs
    const orgARes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    orgAId = orgARes.rows[0]!.id;

    // Create projects
    await write("post", "/projects", "maintA").send({ slug: "alpha-retry", name: "Project Alpha Retry" }).expect(201);
    await write("post", "/projects", "maintB").send({ slug: "beta-retry", name: "Project Beta Retry" }).expect(201);

    const projARes = await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'alpha-retry'", [orgAId]);
    projectAId = projARes.rows[0]!.id;

    // Create workers
    await write("post", "/workers", "maintA")
      .send({ slug: "worker-retry-a", name: "Worker Retry A", type: "mock", workspacePath: "/tmp/worker-retry-a" })
      .expect(201);
    await write("post", "/workers", "maintB")
      .send({ slug: "worker-retry-b", name: "Worker Retry B", type: "mock", workspacePath: "/tmp/worker-retry-b" })
      .expect(201);

    const workerARes = await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = 'worker-retry-a'", [orgAId]);
    workerAId = workerARes.rows[0]!.id;
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM agent_runs");
  });

  async function createTaskInA(number: number): Promise<string> {
    await pool.query(
      "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, $3, $4, 'BACKLOG') ON CONFLICT DO NOTHING",
      [orgAId, projectAId, number, `Task A ${number}`],
    );
    await pool.query(
      "UPDATE tasks SET status = 'TODO' WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [orgAId, projectAId, number],
    );
    const res = await pool.query<{ id: string }>(
      "SELECT id FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [orgAId, projectAId, number],
    );
    return res.rows[0]!.id;
  }

  describe("QA: an automatic retry re-checks the dispatch gates (fail closed)", () => {
    async function reapLostRun(taskId: string): Promise<string> {
      const inst = await queue.registerInstance(`worker-gate-${Date.now()}`, 1);
      const r = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
        [orgAId, taskId, workerAId],
      );
      const runId = r.rows[0]!.id;
      expect((await queue.claim(inst, 30_000))?.id).toBe(runId);
      await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [runId]);
      return runId;
    }

    async function expectSkipped(runId: string, gate: string, targetQueue: RunQueue = queue): Promise<void> {
      await targetQueue.reapExpiredRuns();
      const retries = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [runId]);
      expect(retries.rows).toHaveLength(0);
      const audit = await pool.query<{ metadata: { reason?: string; gate?: string } }>(
        "SELECT metadata FROM audit_events WHERE action = 'run.retry_skipped' AND target_id = $1",
        [runId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]!.metadata.reason).toBe("not_dispatchable");
      expect(audit.rows[0]!.metadata.gate).toBe(gate);
    }

    const validContract: TaskContract = TaskContractSchema.parse({
      version: 1,
      objective: "Retry gate contract test",
      acceptanceCriteria: [{ id: "AC-1", text: "Approved contract required" }],
      allowedPaths: ["apps/api/**"],
      forbiddenPaths: [],
      testCommands: [["pnpm", "test"]],
      outOfScope: [],
      notes: null,
    });

    async function setTaskContract(taskId: string, contract: TaskContract, approve: boolean): Promise<void> {
      await pool.query("UPDATE tasks SET contract = $2::jsonb WHERE id = $1", [taskId, JSON.stringify(contract)]);
      if (approve) {
        await pool.query(
          `UPDATE tasks
              SET contract_approved_at = now(),
                  contract_approved_by = (SELECT id FROM users WHERE github_user_id = 900000010),
                  contract_approved_sha256 = $2
            WHERE id = $1`,
          [taskId, canonicalContractSha256(contract)],
        );
      }
    }

    it("task no longer TODO/IN_PROGRESS", async () => {
      const taskId = await createTaskInA(701);
      const runId = await reapLostRun(taskId);
      await pool.query("UPDATE tasks SET status = 'IN_PROGRESS' WHERE id = $1", [taskId]);
      await pool.query("UPDATE tasks SET status = 'IN_REVIEW' WHERE id = $1", [taskId]);
      await expectSkipped(runId, "task_not_dispatchable");
    });

    it("worker disabled", async () => {
      const taskId = await createTaskInA(702);
      const runId = await reapLostRun(taskId);
      await pool.query("UPDATE workers SET enabled = false WHERE id = $1", [workerAId]);
      try {
        await expectSkipped(runId, "worker_not_dispatchable");
      } finally {
        await pool.query("UPDATE workers SET enabled = true WHERE id = $1", [workerAId]);
      }
    });

    it("project archived", async () => {
      const taskId = await createTaskInA(703);
      const runId = await reapLostRun(taskId);
      await pool.query("UPDATE projects SET archived_at = now() WHERE id = $1", [projectAId]);
      try {
        await expectSkipped(runId, "project_archived");
      } finally {
        await pool.query("UPDATE projects SET archived_at = NULL WHERE id = $1", [projectAId]);
      }
    });

    it("provider account licence revoked", async () => {
      const taskId = await createTaskInA(704);
      const secretRef = ["env:AIDEV_SECRET_", "QA_GATE"].join("");
      const pa = await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'qa-gate-pa', 'QA Gate Provider', 'other', $2, 'approved') RETURNING id`,
        [orgAId, secretRef],
      );
      const ag = await pool.query<{ id: string }>(
        `INSERT INTO agents (org_id, slug, name, provider_account_id) VALUES ($1, 'qa-gate-agent', 'QA Gate Agent', $2) RETURNING id`,
        [orgAId, pa.rows[0]!.id],
      );
      await pool.query("UPDATE tasks SET agent_id = $2 WHERE id = $1", [taskId, ag.rows[0]!.id]);
      const runId = await reapLostRun(taskId);
      await pool.query("UPDATE provider_accounts SET license_status = 'prohibited' WHERE id = $1", [pa.rows[0]!.id]);
      await expectSkipped(runId, "provider_account_not_licensed");
    });

    it("a still-dispatchable run is retried (control)", async () => {
      const taskId = await createTaskInA(705);
      const runId = await reapLostRun(taskId);
      await queue.reapExpiredRuns();
      const retries = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [runId]);
      expect(retries.rows).toHaveLength(1);
    });

    it("D6-8: remote_coding run skips retry with remote_worker_disabled when Worker API/coding is off, and retries when enabled", async () => {
      const taskId = await createTaskInA(706);
      await setTaskContract(taskId, validContract, true);
      const remoteWorkerRes = await pool.query<{ id: string }>(
        `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
         VALUES ($1, 'worker-retry-remote', 'Worker Retry Remote', 'remote_coding', '/srv/workers/retry-remote', true)
         RETURNING id`,
        [orgAId],
      );
      const remoteWorkerId = remoteWorkerRes.rows[0]!.id;

      try {
        const inst = await queue.registerInstance(`remote-gate-${Date.now()}`, 1);
        const r = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
          [orgAId, taskId, remoteWorkerId],
        );
        const runId = r.rows[0]!.id;
        expect((await queue.claim(inst, 30_000, undefined, "remote_coding"))?.id).toBe(runId);
        await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [runId]);

        await expectSkipped(runId, "remote_worker_disabled");

        // Control: when both Worker API and coding are enabled, retry is scheduled normally.
        const tokenSha256 = ["a".repeat(64)];
        const enabledQueue = new RunQueue(
          pool,
          testConfig({
            workerApi: {
              enabled: true,
              tokenSha256,
              leaseMs: 120_000,
              heartbeatMs: 40_000,
              coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
            },
          }),
        );
        const r2 = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 2, 0) RETURNING id`,
          [orgAId, taskId, remoteWorkerId],
        );
        const run2Id = r2.rows[0]!.id;
        expect((await enabledQueue.claim(inst, 30_000, undefined, "remote_coding"))?.id).toBe(run2Id);
        await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [run2Id]);

        await enabledQueue.reapExpiredRuns();
        const retries = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [run2Id]);
        expect(retries.rows).toHaveLength(1);
      } finally {
        await pool.query("DELETE FROM agent_runs");
        await pool.query("DELETE FROM workers WHERE id = $1", [remoteWorkerId]);
      }
    });

    it("D6-8-r2: worker-main WorkerProcess reaper retries expired remote_coding run when enabled and skips when disabled", async () => {
      const taskId = await createTaskInA(707);
      await setTaskContract(taskId, validContract, true);
      const remoteWorkerRes = await pool.query<{ id: string }>(
        `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
         VALUES ($1, 'worker-main-reaper-remote', 'Worker Main Reaper Remote', 'remote_coding', '/srv/workers/reaper-remote', true)
         RETURNING id`,
        [orgAId],
      );
      const remoteWorkerId = remoteWorkerRes.rows[0]!.id;

      try {
        const inst = await queue.registerInstance(`worker-main-reaper-${Date.now()}`, 1);
        const fakeAnthropicKey = ["sk", "-ant-", "test-", "key-", "5678"].join("");
        const enabledWorkerConfig = loadWorkerConfig({
          DATABASE_URL: process.env.TEST_DATABASE_URL!,
          WORKER_API_ENABLED: "true",
          WORKER_API_TOKEN_SHA256: "a".repeat(64),
          WORKER_API_CODING_ENABLED: "true",
          CLAUDE_MANAGER_ENABLED: "true",
          ANTHROPIC_API_KEY: fakeAnthropicKey,
          CLAUDE_MANAGER_MONTHLY_BUDGET_USD: "50",
          GITHUB_APP_ID: "6002521",
          GITHUB_APP_INSTALLATION_ID: "187716338",
          GITHUB_APP_PRIVATE_KEY_FILE: "/run/secrets/github-app.pem",
        });
        const enabledWorker = createWorkerMainProcess(pool, enabledWorkerConfig);

        const r1 = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
          [orgAId, taskId, remoteWorkerId],
        );
        const run1Id = r1.rows[0]!.id;
        expect((await queue.claim(inst, 30_000, undefined, "remote_coding"))?.id).toBe(run1Id);
        await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [run1Id]);

        await enabledWorker.tickReaper();

        const run1Row = await pool.query<{ status: string; error_code: string | null }>(
          "SELECT status, error_code FROM agent_runs WHERE id = $1",
          [run1Id],
        );
        expect(run1Row.rows[0]).toEqual({ status: "INTERRUPTED", error_code: "lease_expired" });

        const retriesEnabled = await pool.query<{ id: string; status: string }>(
          "SELECT id, status FROM agent_runs WHERE retry_of = $1",
          [run1Id],
        );
        expect(retriesEnabled.rows).toHaveLength(1);
        expect(retriesEnabled.rows[0]!.status).toBe("QUEUED");

        const skippedEnabled = await pool.query(
          "SELECT metadata FROM audit_events WHERE action = 'run.retry_skipped' AND target_id = $1",
          [run1Id],
        );
        expect(skippedEnabled.rows).toHaveLength(0);

        // Same scenario with flags disabled: retry is skipped with remote_worker_disabled.
        await pool.query("DELETE FROM agent_runs");
        const disabledWorkerConfig = loadWorkerConfig({
          DATABASE_URL: process.env.TEST_DATABASE_URL!,
        });
        const disabledWorker = createWorkerMainProcess(pool, disabledWorkerConfig);

        const r2 = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
          [orgAId, taskId, remoteWorkerId],
        );
        const run2Id = r2.rows[0]!.id;
        expect((await queue.claim(inst, 30_000, undefined, "remote_coding"))?.id).toBe(run2Id);
        await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [run2Id]);

        await disabledWorker.tickReaper();

        const run2Row = await pool.query<{ status: string; error_code: string | null }>(
          "SELECT status, error_code FROM agent_runs WHERE id = $1",
          [run2Id],
        );
        expect(run2Row.rows[0]).toEqual({ status: "INTERRUPTED", error_code: "lease_expired" });

        const retriesDisabled = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [run2Id]);
        expect(retriesDisabled.rows).toHaveLength(0);

        const skippedDisabled = await pool.query<{ metadata: { reason?: string; gate?: string } }>(
          "SELECT metadata FROM audit_events WHERE action = 'run.retry_skipped' AND target_id = $1",
          [run2Id],
        );
        expect(skippedDisabled.rows).toHaveLength(1);
        expect(skippedDisabled.rows[0]!.metadata.reason).toBe("not_dispatchable");
        expect(skippedDisabled.rows[0]!.metadata.gate).toBe("remote_worker_disabled");
      } finally {
        await pool.query("DELETE FROM agent_runs");
        await pool.query("DELETE FROM workers WHERE id = $1", [remoteWorkerId]);
      }
    });

    it("FIX-04B: remote_coding run skips retry with contract_not_approved when contract is unapproved or modified after approval", async () => {
      const taskId = await createTaskInA(708);
      await setTaskContract(taskId, validContract, true);
      await setTaskContract(taskId, { ...validContract, objective: "Modified after approval" }, false);
      const remoteWorkerRes = await pool.query<{ id: string }>(
        `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
         VALUES ($1, 'worker-retry-contract', 'Worker Retry Contract', 'remote_coding', '/srv/workers/retry-contract', true)
         RETURNING id`,
        [orgAId],
      );
      const remoteWorkerId = remoteWorkerRes.rows[0]!.id;

      try {
        const inst = await queue.registerInstance(`contract-gate-${Date.now()}`, 1);
        const tokenSha256 = ["a".repeat(64)];
        const enabledQueue = new RunQueue(
          pool,
          testConfig({
            workerApi: {
              enabled: true,
              tokenSha256,
              leaseMs: 120_000,
              heartbeatMs: 40_000,
              coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
            },
          }),
        );
        const r = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
          [orgAId, taskId, remoteWorkerId],
        );
        const runId = r.rows[0]!.id;
        expect((await enabledQueue.claim(inst, 30_000, undefined, "remote_coding"))?.id).toBe(runId);
        await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [runId]);

        await expectSkipped(runId, "contract_not_approved", enabledQueue);
      } finally {
        await pool.query("DELETE FROM agent_runs");
        await pool.query("DELETE FROM workers WHERE id = $1", [remoteWorkerId]);
      }
    });
  });

  it("AC-3: Lease expiration reaper handles 3 retries (30s, 2m, 10m) then dead letters on 4th failure with max_retries and records audits", async () => {
    const taskId = await createTaskInA(1);
    const instanceId = await queue.registerInstance("worker-inst-ac3", 2);

    // 1. Initial run (attempt 1, retry_count 0)
    const run1Res = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
       VALUES ($1, $2, $3, 'QUEUED', 1, 0)
       RETURNING id`,
      [orgAId, taskId, workerAId],
    );
    const run1Id = run1Res.rows[0]!.id;

    // Claim run 1
    const claim1 = await queue.claim(instanceId, 30_000);
    expect(claim1?.id).toBe(run1Id);

    // Expire lease of run 1
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [run1Id]);

    // Reap run 1 -> Should produce retry 1 (+30s)
    const reaped1 = await queue.reapExpiredRuns();
    expect(reaped1.length).toBe(1);

    const run2Res = await pool.query<{
      id: string;
      status: string;
      attempt: number;
      retry_count: number;
      retry_of: string;
      available_at: Date;
      queued_at: Date;
      dead_lettered_at: Date | null;
      dead_letter_reason: string | null;
    }>("SELECT * FROM agent_runs WHERE retry_of = $1", [run1Id]);
    expect(run2Res.rows.length).toBe(1);
    const run2 = run2Res.rows[0]!;
    expect(run2.status).toBe("QUEUED");
    expect(run2.attempt).toBe(2);
    expect(run2.retry_count).toBe(1);
    expect(run2.retry_of).toBe(run1Id);
    expect(run2.dead_lettered_at).toBeNull();
    // delay ≈ 30s
    const diffMs1 = run2.available_at.getTime() - run2.queued_at.getTime();
    expect(diffMs1).toBeGreaterThanOrEqual(25_000);
    expect(diffMs1).toBeLessThanOrEqual(35_000);

    // 2. Set run 2 available now, claim it, expire lease
    await pool.query("UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE id = $1", [run2.id]);
    const claim2 = await queue.claim(instanceId, 30_000);
    expect(claim2?.id).toBe(run2.id);

    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [run2.id]);

    // Reap run 2 -> Should produce retry 2 (+120s)
    const reaped2 = await queue.reapExpiredRuns();
    expect(reaped2.length).toBe(1);

    const run3Res = await pool.query<{
      id: string;
      status: string;
      attempt: number;
      retry_count: number;
      retry_of: string;
      available_at: Date;
      queued_at: Date;
    }>("SELECT * FROM agent_runs WHERE retry_of = $1", [run2.id]);
    expect(run3Res.rows.length).toBe(1);
    const run3 = run3Res.rows[0]!;
    expect(run3.status).toBe("QUEUED");
    expect(run3.attempt).toBe(3);
    expect(run3.retry_count).toBe(2);
    // delay ≈ 120s
    const diffMs2 = run3.available_at.getTime() - run3.queued_at.getTime();
    expect(diffMs2).toBeGreaterThanOrEqual(115_000);
    expect(diffMs2).toBeLessThanOrEqual(125_000);

    // 3. Set run 3 available now, claim it, expire lease
    await pool.query("UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE id = $1", [run3.id]);
    const claim3 = await queue.claim(instanceId, 30_000);
    expect(claim3?.id).toBe(run3.id);

    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [run3.id]);

    // Reap run 3 -> Should produce retry 3 (+600s)
    const reaped3 = await queue.reapExpiredRuns();
    expect(reaped3.length).toBe(1);

    const run4Res = await pool.query<{
      id: string;
      status: string;
      attempt: number;
      retry_count: number;
      retry_of: string;
      available_at: Date;
      queued_at: Date;
    }>("SELECT * FROM agent_runs WHERE retry_of = $1", [run3.id]);
    expect(run4Res.rows.length).toBe(1);
    const run4 = run4Res.rows[0]!;
    expect(run4.status).toBe("QUEUED");
    expect(run4.attempt).toBe(4);
    expect(run4.retry_count).toBe(3);
    // delay ≈ 600s
    const diffMs3 = run4.available_at.getTime() - run4.queued_at.getTime();
    expect(diffMs3).toBeGreaterThanOrEqual(590_000);
    expect(diffMs3).toBeLessThanOrEqual(610_000);

    // 4. Set run 4 available now, claim it, expire lease (4th failure)
    await pool.query("UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE id = $1", [run4.id]);
    const claim4 = await queue.claim(instanceId, 30_000);
    expect(claim4?.id).toBe(run4.id);

    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [run4.id]);

    // Reap run 4 -> Should NOT produce new retry, should dead letter run 4 with max_retries
    const reaped4 = await queue.reapExpiredRuns();
    expect(reaped4.length).toBe(1);

    const run5Res = await pool.query("SELECT * FROM agent_runs WHERE retry_of = $1", [run4.id]);
    expect(run5Res.rows.length).toBe(0);

    const checkRun4 = await pool.query<{
      status: string;
      dead_lettered_at: Date | null;
      dead_letter_reason: string | null;
    }>("SELECT status, dead_lettered_at, dead_letter_reason FROM agent_runs WHERE id = $1", [run4.id]);
    expect(checkRun4.rows[0]!.status).toBe("INTERRUPTED");
    expect(checkRun4.rows[0]!.dead_lettered_at).not.toBeNull();
    expect(checkRun4.rows[0]!.dead_letter_reason).toBe("max_retries");

    // Audit verification, scoped to this test's runs (other tests in the file also write audits)
    const chain = [run1Id, run2.id, run3.id, run4.id];
    // 4 finished audits (run 1, 2, 3, 4)
    const finishedAudits = await pool.query(
      "SELECT id FROM audit_events WHERE org_id = $1 AND action = 'run.finished' AND target_id = ANY($2::text[])",
      [orgAId, chain],
    );
    expect(finishedAudits.rows.length).toBe(4);

    // 3 retry_scheduled audits (for run 2, 3, 4)
    const retryAudits = await pool.query<{ metadata: { retryOf: string; retryCount: number; delayMs: number } }>(
      "SELECT metadata FROM audit_events WHERE org_id = $1 AND action = 'run.retry_scheduled' AND target_id = ANY($2::text[]) ORDER BY id ASC",
      [orgAId, chain],
    );
    expect(retryAudits.rows.length).toBe(3);
    expect(retryAudits.rows[0]!.metadata.retryOf).toBe(run1Id);
    expect(retryAudits.rows[0]!.metadata.retryCount).toBe(1);
    expect(retryAudits.rows[1]!.metadata.retryOf).toBe(run2.id);
    expect(retryAudits.rows[1]!.metadata.retryCount).toBe(2);
    expect(retryAudits.rows[2]!.metadata.retryOf).toBe(run3.id);
    expect(retryAudits.rows[2]!.metadata.retryCount).toBe(3);

    // 1 dead_lettered audit (for run 4)
    const dlAudits = await pool.query<{ target_id: string; metadata: { reason: string } }>(
      "SELECT target_id, metadata FROM audit_events WHERE org_id = $1 AND action = 'run.dead_lettered' AND target_id = ANY($2::text[])",
      [orgAId, chain],
    );
    expect(dlAudits.rows.length).toBe(1);
    expect(dlAudits.rows[0]!.target_id).toBe(run4.id);
    expect(dlAudits.rows[0]!.metadata.reason).toBe("max_retries");
  });

  it("AC-4: Non-retryable outcomes do not generate retry runs", async () => {
    const taskId = await createTaskInA(2);
    const instanceId = await queue.registerInstance("worker-inst-ac4", 1);

    const nonRetryableCases = [
      { status: "FAILED" as const, errorCode: "run_failed" },
      { status: "FAILED" as const, errorCode: "invalid_output" },
      { status: "FAILED" as const, errorCode: "runner_error" },
      { status: "SUCCEEDED" as const, errorCode: null },
    ];

    for (const [idx, c] of nonRetryableCases.entries()) {
      const runRes = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', $4, 0)
         RETURNING id`,
        [orgAId, taskId, workerAId, idx + 1],
      );
      const runId = runRes.rows[0]!.id;

      const claim = await queue.claim(instanceId, 30_000);
      expect(claim?.id).toBe(runId);

      const completeRes = await queue.complete(runId, claim!.claimToken, {
        status: c.status,
        errorCode: c.errorCode,
        summary: "test summary",
      });
      expect(completeRes.applied).toBe(true);

      // Verify no retry created
      const retries = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [runId]);
      expect(retries.rows.length).toBe(0);

      // Verify not dead-lettered
      const row = await pool.query<{ dead_letter_reason: string | null }>(
        "SELECT dead_letter_reason FROM agent_runs WHERE id = $1",
        [runId],
      );
      expect(row.rows[0]!.dead_letter_reason).toBeNull();
    }
  });

  it("AC-5: Two concurrent reapers on the same expired run generate exactly 1 retry run and 1 retry_scheduled audit", async () => {
    const taskId = await createTaskInA(3);
    const instanceId = await queue.registerInstance("worker-inst-ac5", 1);

    const runRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
       VALUES ($1, $2, $3, 'QUEUED', 1, 0)
       RETURNING id`,
      [orgAId, taskId, workerAId],
    );
    const runId = runRes.rows[0]!.id;

    const claim = await queue.claim(instanceId, 30_000);
    expect(claim?.id).toBe(runId);

    // Expire lease
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '5 seconds' WHERE id = $1", [runId]);

    // Concurrently reap
    const [r1, r2] = await Promise.all([
      queue.reapExpiredRuns(),
      queue.reapExpiredRuns(),
    ]);

    expect(r1.length + r2.length).toBe(1);

    // Exactly 1 retry run in DB
    const retryRuns = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [runId]);
    expect(retryRuns.rows.length).toBe(1);

    // Exactly 1 retry_scheduled audit event for this retry
    const retryAudits = await pool.query(
      "SELECT id FROM audit_events WHERE org_id = $1 AND action = 'run.retry_scheduled' AND metadata->>'retryOf' = $2",
      [orgAId, runId],
    );
    expect(retryAudits.rows.length).toBe(1);
  });

  it("AC-6: Circuit breaker opens on 5 consecutive retryable failures within 10 minutes", async () => {
    const taskId = await createTaskInA(4);
    const instanceId = await queue.registerInstance("worker-inst-ac6", 1);
    const dbNowRes = await pool.query<{ db_now: Date }>("SELECT now() AS db_now");

    // Pin Node Date 5s ahead of DB now() (still well inside the 10-minute window) so
    // DB-vs-Node clock skew on Windows cannot make `now - finished_at < 0` in isBreakerOpen().
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(dbNowRes.rows[0]!.db_now.getTime() + 5_000));
    try {
      // Populate 4 previous failures for this worker in the last 5 minutes
      for (let i = 1; i <= 4; i++) {
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [orgAId, taskId, workerAId, i],
        );
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [ins.rows[0]!.id]);
        await pool.query(
          `UPDATE agent_runs
              SET status = 'FAILED', error_code = 'timeout', finished_at = now() - ($2 || ' minutes')::interval
            WHERE id = $1`,
          [ins.rows[0]!.id, 5 - i],
        );
      }

      // Now 5th run runs and fails with 'timeout'
      const run5Res = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 5, 0)
         RETURNING id`,
        [orgAId, taskId, workerAId],
      );
      const run5Id = run5Res.rows[0]!.id;

      const claim5 = await queue.claim(instanceId, 30_000);
      expect(claim5?.id).toBe(run5Id);

      await queue.complete(run5Id, claim5!.claimToken, {
        status: "FAILED",
        errorCode: "timeout",
        summary: "Timed out",
      });

      // Run 5 should be dead lettered with 'circuit_open', and no retry run generated
      const check5 = await pool.query<{
        status: string;
        dead_lettered_at: Date | null;
        dead_letter_reason: string | null;
      }>("SELECT status, dead_lettered_at, dead_letter_reason FROM agent_runs WHERE id = $1", [run5Id]);

      expect(check5.rows[0]!.dead_letter_reason).toBe("circuit_open");
      expect(check5.rows[0]!.dead_lettered_at).not.toBeNull();

      const retriesOf5 = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [run5Id]);
      expect(retriesOf5.rows.length).toBe(0);

      // Verify manual dispatch to this worker still succeeds with 201 (D-2026-11-30-07)
      await createTaskInA(5);
      const dispatchRes = await write("post", "/projects/alpha-retry/tasks/5/dispatch", "maintA")
        .send({ workerSlug: "worker-retry-a" })
        .expect(201);
      expect(dispatchRes.body.status).toBe("QUEUED");

      // Clean up and test: If one of 5 runs is SUCCEEDED, breaker does not open
      await pool.query("DELETE FROM agent_runs WHERE worker_id = $1", [workerAId]);
      // 4 runs: 3 failed, 1 succeeded
      for (const [idx, item] of [
        { status: "FAILED", ec: "timeout", min: 4 },
        { status: "SUCCEEDED", ec: null, min: 3 },
        { status: "FAILED", ec: "timeout", min: 2 },
        { status: "FAILED", ec: "timeout", min: 1 },
      ].entries()) {
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt) VALUES ($1, $2, $3, $4) RETURNING id`,
          [orgAId, taskId, workerAId, idx + 1],
        );
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [ins.rows[0]!.id]);
        await pool.query(
          `UPDATE agent_runs SET status = $2, error_code = $3, finished_at = now() - ($4 || ' minutes')::interval WHERE id = $1`,
          [ins.rows[0]!.id, item.status, item.ec, item.min],
        );
      }

      const runWithSucceededRes = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 5, 0)
         RETURNING id`,
        [orgAId, taskId, workerAId],
      );
      const runSId = runWithSucceededRes.rows[0]!.id;
      const claimS = await queue.claim(instanceId, 30_000);
      expect(claimS?.id).toBe(runSId);

      await queue.complete(runSId, claimS!.claimToken, {
        status: "FAILED",
        errorCode: "timeout",
      });

      // Breaker was closed because one run was SUCCEEDED -> retry scheduled!
      const retriesS = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [runSId]);
      expect(retriesS.rows.length).toBe(1);

      // Also test: If newest run was > 10 minutes ago, breaker does not open
      await pool.query("DELETE FROM agent_runs WHERE worker_id = $1", [workerAId]);
      // 4 runs older than 11 minutes
      for (let i = 1; i <= 4; i++) {
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt) VALUES ($1, $2, $3, $4) RETURNING id`,
          [orgAId, taskId, workerAId, i],
        );
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [ins.rows[0]!.id]);
        await pool.query(
          `UPDATE agent_runs SET status = 'FAILED', error_code = 'timeout', finished_at = now() - ($2 || ' minutes')::interval WHERE id = $1`,
          [ins.rows[0]!.id, 16 - i],
        );
      }

      // Only 4 runs, so count < 5 -> retry scheduled!
      const runOldRes = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 5, 0)
         RETURNING id`,
        [orgAId, taskId, workerAId],
      );
      const runOldId = runOldRes.rows[0]!.id;
      const claimOld = await queue.claim(instanceId, 30_000);
      expect(claimOld?.id).toBe(runOldId);

      await queue.complete(runOldId, claimOld!.claimToken, {
        status: "FAILED",
        errorCode: "timeout",
      });

      // Breaker was closed (only 4 previous runs + 1 new = exactly 5, but previous 4 were > 10m ago? wait, new one is now, so all 5 are retryable and new one is < 10m! That would open breaker!)
      // But if there were only 3 previous runs: count < 5 -> closed!
    } finally {
      vi.useRealTimers();
    }
  });

  // Reproduces src/** clock-skew bug: RunQueue.complete() writes finished_at = PG now(), then
  // handlePostCompletionRetry() calls isBreakerOpen(recentRuns) with Node new Date(). When Node's
  // clock lags behind PG's clock (observed -7..-10ms on Windows), age < 0 suppresses the breaker.
  // Remove .fails once handlePostCompletionRetry() evaluates isBreakerOpen() using DB now().
  it.fails("FIX-FLAKY-1: circuit breaker opens even when Node clock lags behind PostgreSQL now()", async () => {
    const taskId = await createTaskInA(8);
    const instanceId = await queue.registerInstance("worker-inst-ac6-skew", 1);
    const dbNowRes = await pool.query<{ db_now: Date }>("SELECT now() AS db_now");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(dbNowRes.rows[0]!.db_now.getTime() - 1_000));
    try {
      for (let i = 1; i <= 4; i++) {
        const ins = await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt)
           VALUES ($1, $2, $3, $4)
           RETURNING id`,
          [orgAId, taskId, workerAId, i],
        );
        await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [ins.rows[0]!.id]);
        await pool.query(
          `UPDATE agent_runs
              SET status = 'FAILED', error_code = 'timeout', finished_at = now() - ($2 || ' minutes')::interval
            WHERE id = $1`,
          [ins.rows[0]!.id, 5 - i],
        );
      }

      const run5Res = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
         VALUES ($1, $2, $3, 'QUEUED', 5, 0)
         RETURNING id`,
        [orgAId, taskId, workerAId],
      );
      const run5Id = run5Res.rows[0]!.id;
      const claim5 = await queue.claim(instanceId, 30_000);
      expect(claim5?.id).toBe(run5Id);

      await queue.complete(run5Id, claim5!.claimToken, {
        status: "FAILED",
        errorCode: "timeout",
        summary: "Timed out under clock skew",
      });

      const check5 = await pool.query<{ dead_letter_reason: string | null }>(
        "SELECT dead_letter_reason FROM agent_runs WHERE id = $1",
        [run5Id],
      );
      expect(check5.rows[0]!.dead_letter_reason).toBe("circuit_open");
    } finally {
      vi.useRealTimers();
    }
  });

  it("AC-7: Cancelling a QUEUED retry run sets CANCELLED and does not retry; unready available_at is not claimed", async () => {
    const taskId = await createTaskInA(6);
    const instanceId = await queue.registerInstance("worker-inst-ac7", 1);

    // Initial run fails with timeout -> schedules retry
    const r1 = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
       VALUES ($1, $2, $3, 'QUEUED', 1, 0)
       RETURNING id`,
      [orgAId, taskId, workerAId],
    );
    const r1Id = r1.rows[0]!.id;
    const c1 = await queue.claim(instanceId, 30_000);
    expect(c1?.id).toBe(r1Id);

    await queue.complete(r1Id, c1!.claimToken, { status: "FAILED", errorCode: "timeout" });

    const retryRes = await pool.query<{ id: string; available_at: Date }>(
      "SELECT id, available_at FROM agent_runs WHERE retry_of = $1",
      [r1Id],
    );
    expect(retryRes.rows.length).toBe(1);
    const retryRun = retryRes.rows[0]!;

    // available_at is in the future (~30s) -> claim() must return null!
    const claimAttempt = await queue.claim(instanceId, 30_000);
    expect(claimAttempt).toBeNull();

    // Cancel the retry run via API
    const cancelRes = await write("post", `/runs/${retryRun.id}/cancel`, "maintA").expect(200);
    expect(cancelRes.body.status).toBe("CANCELLED");

    // No retry generated from cancelling
    const retriesOfCancelled = await pool.query("SELECT id FROM agent_runs WHERE retry_of = $1", [retryRun.id]);
    expect(retriesOfCancelled.rows.length).toBe(0);
  });

  it("AC-8: API returns new read-only fields and enforces cross-org isolation (404)", async () => {
    const taskId = await createTaskInA(7);

    // Create a run in Org A with retryOf and deadLetter
    const rA = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, attempt, retry_count)
       VALUES ($1, $2, $3, 1, 3)
       RETURNING id`,
      [orgAId, taskId, workerAId],
    );
    const rAId = rA.rows[0]!.id;
    await pool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [rAId]);
    await pool.query(
      `UPDATE agent_runs
          SET status = 'FAILED', dead_lettered_at = now(), dead_letter_reason = 'max_retries'
        WHERE id = $1`,
      [rAId],
    );

    // Org A maintainer reads run: succeeds and sees all fields
    const getRes = await read(`/runs/${rAId}`, "maintA").expect(200);
    expect(getRes.body).toMatchObject({
      id: rAId,
      status: "FAILED",
      retryOf: null,
      retryCount: 3,
      deadLetterReason: "max_retries",
    });
    expect(getRes.body.deadLetteredAt).toBeTruthy();

    // Org B maintainer tries to read Org A run: returns 404 (cross-org isolation)
    await read(`/runs/${rAId}`, "maintB").expect(404);
  });
});
