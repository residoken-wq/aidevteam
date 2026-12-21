import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { MockRunner, MockRunnerInput } from "../../src/runs/mock-runner";
import { RunQueue } from "../../src/runs/run-queue.service";
import { RunWorker } from "../../src/runs/run-worker.service";
import type { AppConfig } from "../../src/config";
import { APP_CONFIG } from "../../src/tokens";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let runnerFn: (input: MockRunnerInput) => Promise<unknown>;
const mockRunner: MockRunner = {
  run: (input) => runnerFn(input),
};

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

  for (const id of [900000003, 900000004, 900000005]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, `test-user-${id}`]);
  }
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");
  await grantRole(pool, 900000005, "org-test-a", "project_member");
  tokens.viewer = await sessionFor(900000002);
  tokens.maintA = await sessionFor(900000003);
  tokens.maintB = await sessionFor(900000004);
  tokens.pmA = await sessionFor(900000005);

  runnerFn = async () => ({ status: "SUCCESS", summary: "mock run" });

  app = await createApp({
    config: testConfig({ runnerTimeoutMs: 200 }),
    pool,
    githubClient: noGithub,
    mockRunner,
  });
  await app.init();

  // Create projects
  await write("post", "/projects", "maintA").send({ slug: "alpha", name: "Project Alpha" }).expect(201);
  await write("post", "/projects", "maintB").send({ slug: "beta", name: "Project Beta" }).expect(201);

  // Create tasks and advance to TODO
  await write("post", "/projects/alpha/tasks", "maintA").send({ title: "Task 1" }).expect(201);
  await write("post", "/projects/alpha/tasks/1/transitions", "maintA")
    .send({ expectedFrom: "BACKLOG", to: "TODO" })
    .expect(200);

  await write("post", "/projects/alpha/tasks", "maintA").send({ title: "Task 2" }).expect(201);
  await write("post", "/projects/alpha/tasks/2/transitions", "maintA")
    .send({ expectedFrom: "BACKLOG", to: "TODO" })
    .expect(200);

  await write("post", "/projects/beta/tasks", "maintB").send({ title: "Beta Task 1" }).expect(201);
  await write("post", "/projects/beta/tasks/1/transitions", "maintB")
    .send({ expectedFrom: "BACKLOG", to: "TODO" })
    .expect(200);

  await write("post", "/projects", "maintA").send({ slug: "delta", name: "Project Delta" }).expect(201);
  await write("post", "/projects/delta/tasks", "maintA").send({ title: "Delta Task 1" }).expect(201);
  await write("post", "/projects/delta/tasks/1/transitions", "maintA")
    .send({ expectedFrom: "BACKLOG", to: "TODO" })
    .expect(200);

  // Create workers
  await write("post", "/workers", "maintA")
    .send({ slug: "mock-worker-a", name: "Worker A", type: "mock", workspacePath: "/tmp/mock-worker-a" })
    .expect(201);
  await write("post", "/workers", "maintB")
    .send({ slug: "mock-worker-b", name: "Worker B", type: "mock", workspacePath: "/tmp/mock-worker-b" })
    .expect(201);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM agent_runs");
  await pool.query("DELETE FROM project_assignments WHERE user_id = (SELECT id FROM users WHERE github_user_id = 900000005)");
  runnerFn = async () => ({ status: "SUCCESS", summary: "mock run" });
});

describe("AC-1: dispatch -> QUEUED -> tick -> SUCCEEDED", () => {
  it("walks the successful mock execution path and records audits", async () => {
    runnerFn = async () => ({ status: "SUCCESS", summary: "job completed cleanly" });

    // 1. Dispatch
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);

    expect(res.body).toMatchObject({
      projectSlug: "alpha",
      taskNumber: 1,
      workerSlug: "mock-worker-a",
      status: "QUEUED",
      attempt: 1,
      startedAt: null,
      finishedAt: null,
      outputSummary: null,
      log: null,
    });
    expect(res.body).not.toHaveProperty("orgId");
    expect(res.body).not.toHaveProperty("org_id");

    const runId = res.body.id;

    // Verify audit for dispatch
    const auditDisp = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE target_id = $1 AND action = 'run.dispatched'",
      [runId],
    );
    expect(auditDisp.rowCount).toBe(1);
    expect(auditDisp.rows[0]!.metadata).toMatchObject({ runId, taskNumber: 1, from: null, to: "QUEUED" });

    // 2. Tick worker
    const worker = app.get(RunWorker);
    const tickRes = await worker.tick();
    expect(tickRes).toEqual({ processed: true, runId, status: "SUCCEEDED" });

    // 3. Verify run in DB and API
    const runGet = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(runGet.body).toMatchObject({
      id: runId,
      status: "SUCCEEDED",
      outputSummary: "job completed cleanly",
    });
    expect(runGet.body.startedAt).not.toBeNull();
    expect(runGet.body.finishedAt).not.toBeNull();

    // Verify audit for finish
    const auditFin = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE target_id = $1 AND action = 'run.finished'",
      [runId],
    );
    expect(auditFin.rowCount).toBe(1);
    expect(auditFin.rows[0]!.metadata).toMatchObject({ runId, taskNumber: 1, from: "RUNNING", to: "SUCCEEDED" });
  });
});

describe("AC-2: invalid schema / exception / timeout -> FAILED", () => {
  it("fails closed when runner returns invalid output schema", async () => {
    runnerFn = async () => ({ status: "INVALID_STATUS", extra: 123 });

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    const worker = app.get(RunWorker);
    const tickRes = await worker.tick();
    expect(tickRes.status).toBe("FAILED");

    const run = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(run.body).toMatchObject({
      id: runId,
      status: "FAILED",
      errorCode: "invalid_output",
    });
  });

  it("fails closed when runner throws an exception", async () => {
    runnerFn = async () => {
      throw new Error("worker execution exploded");
    };

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    const worker = app.get(RunWorker);
    const tickRes = await worker.tick();
    expect(tickRes.status).toBe("FAILED");

    const run = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(run.body).toMatchObject({
      id: runId,
      status: "FAILED",
      errorCode: "runner_error",
    });
    expect(run.body.outputSummary).toContain("worker execution exploded");
  });

  it("fails closed when runner times out", async () => {
    runnerFn = async () =>
      new Promise((resolve) => {
        setTimeout(() => resolve({ status: "SUCCESS", summary: "slow" }), 400);
      });

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    const worker = app.get(RunWorker);
    const tickRes = await worker.tick();
    expect(tickRes.status).toBe("FAILED");

    const run = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(run.body).toMatchObject({
      id: runId,
      status: "FAILED",
      errorCode: "timeout",
    });
  });
});

describe("AC-3: concurrent cancel during execution keeps CANCELLED", () => {
  it("does not overwrite CANCELLED even when runner finishes successfully afterwards", async () => {
    // R-27: the shared app uses runnerTimeoutMs = 200 so timeout tests stay fast. Polling for RUNNING plus the
    // cancel request can exceed 200 ms on slow machines; the run then FAILS by timeout before the cancel arrives
    // and cancel returns 409. This test is about cancel vs. late success, so give the runner a long timeout.
    const config = app.get<AppConfig>(APP_CONFIG);
    const previousTimeout = config.runnerTimeoutMs;
    config.runnerTimeoutMs = 10_000;
    onTestFinished(() => {
      config.runnerTimeoutMs = previousTimeout;
    });

    let finishRunner: () => void;
    const slowExecution = new Promise((resolve) => {
      finishRunner = () => resolve({ status: "SUCCESS", summary: "finished late" });
    });
    runnerFn = () => slowExecution;

    // Dispatch job
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    const worker = app.get(RunWorker);
    // Start tick in background (picks job, sets status='RUNNING', calls mockRunner)
    const tickPromise = worker.tick();

    // Wait for tick to enter RUNNING and await runnerFn
    for (let i = 0; i < 40; i++) {
      const check = await api().get(`/runs/${runId}`).set("Cookie", as("maintA"));
      if (check.body.status === "RUNNING") break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // Verify it is RUNNING in DB
    const checkRunning = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(checkRunning.body.status).toBe("RUNNING");

    // Cancel while RUNNING
    const cancelRes = await write("post", `/runs/${runId}/cancel`, "maintA").expect(200);
    expect(cancelRes.body.status).toBe("CANCELLED");

    // Now let the slow runner finish
    finishRunner!();
    const tickResult = await tickPromise;
    expect(tickResult.status).toBe("CANCELLED");

    // Final state MUST remain CANCELLED
    const finalRun = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(finalRun.body.status).toBe("CANCELLED");

    // Cannot cancel again -> 409 run_not_cancellable
    await write("post", `/runs/${runId}/cancel`, "maintA").expect(409);
  });
});

describe("AC-4: queue limit > 20 -> 429; worker busy -> 409", () => {
  it("rejects second dispatch when worker is busy (QUEUED or RUNNING)", async () => {
    // 1. Dispatch first run
    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);

    // 2. Second dispatch while first is still QUEUED -> 409 worker_busy
    const busyRes = await write("post", "/projects/alpha/tasks/2/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(409);
    expect(busyRes.body.message).toBe("worker_busy");

    // Clear the queue
    const worker = app.get(RunWorker);
    await worker.tick();

    // Now worker is free, dispatch succeeds
    await write("post", "/projects/alpha/tasks/2/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    await worker.tick();
  });

  it("returns 429 when org queue has 20 QUEUED runs", async () => {
    // Get org A id
    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0]!.id;
    const projRes = await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 LIMIT 1", [orgId]);
    const projectId = projRes.rows[0]!.id;
    const workerRes = await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 LIMIT 1", [orgId]);
    const workerId = workerRes.rows[0]!.id;

    // Clear any existing runs in org A
    await pool.query("DELETE FROM agent_runs WHERE org_id = $1", [orgId]);

    // Insert 20 QUEUED runs across 20 distinct tasks (one active run per task)
    const createdTaskIds: string[] = [];
    for (let i = 0; i < 20; i++) {
      const tRes = await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id",
        [orgId, projectId, 9001 + i, `Queue Full Task ${i + 1}`],
      );
      const tId = tRes.rows[0]!.id;
      createdTaskIds.push(tId);
      await pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
        [orgId, tId, workerId],
      );
    }

    // 21st dispatch attempt gets 429
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(429);
    expect(res.body.message).toBe("queue_full");

    // Cleanup
    await pool.query("DELETE FROM agent_runs WHERE org_id = $1", [orgId]);
    await pool.query("DELETE FROM tasks WHERE id = ANY($1::uuid[])", [createdTaskIds]);
  });
});

describe("AC-5: cross-org isolation and RBAC", () => {
  it("rejects dispatch to worker of another org (404)", async () => {
    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-b" })
      .expect(404);
  });

  it("rejects dispatch on task of another org (404)", async () => {
    await write("post", "/projects/beta/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(404);
  });

  it("rejects GET /runs/:id for run of another org (404)", async () => {
    // Create run in org B
    const resB = await write("post", "/projects/beta/tasks/1/dispatch", "maintB")
      .send({ workerSlug: "mock-worker-b" })
      .expect(201);
    const runIdB = resB.body.id;

    // Org A maint cannot see org B run
    await api().get(`/runs/${runIdB}`).set("Cookie", as("maintA")).expect(404);
  });

  it("viewer gets 403 on dispatch and cancel", async () => {
    await write("post", "/projects/alpha/tasks/1/dispatch", "viewer")
      .send({ workerSlug: "mock-worker-a" })
      .expect(403);

    // Create a run with maintA
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    // Viewer gets 403 on cancel
    await write("post", `/runs/${runId}/cancel`, "viewer").expect(403);

    // Viewer CAN read runs
    await api().get(`/runs/${runId}`).set("Cookie", as("viewer")).expect(200);
    const listRes = await api().get("/projects/alpha/tasks/1/runs").set("Cookie", as("viewer")).expect(200);
    expect(listRes.body.items.length).toBeGreaterThan(0);

    // Cleanup run
    const worker = app.get(RunWorker);
    await worker.tick();
  });
});

describe("AC-6: app restart moves RUNNING to INTERRUPTED", () => {
  it("marks in-flight runs as INTERRUPTED upon application bootstrap", async () => {
    // 1. Dispatch a run
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    // Move to RUNNING directly in DB (simulating an in-flight worker run before crash)
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [runId]);

    // Close the current app
    await app.close();

    // 2. Create and init new app on the same database
    app = await createApp({
      config: testConfig({ runnerTimeoutMs: 200 }),
      pool,
      githubClient: noGithub,
      mockRunner,
    });
    await app.init();

    // 3. Verify status changed to INTERRUPTED
    const run = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(run.body).toMatchObject({
      id: runId,
      status: "INTERRUPTED",
      errorCode: "interrupted",
    });
    expect(run.body.finishedAt).not.toBeNull();

    // Verify audit
    const audit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE target_id = $1 AND action = 'run.finished' AND metadata->>'to' = 'INTERRUPTED'",
      [runId],
    );
    expect(audit.rowCount).toBe(1);
  });
});

describe("AC-7: redaction of tokens and emails in output", () => {
  it("redacts planted secrets from DB, API response, and audit log", async () => {
    const fakeToken = "ghp_123456789012345678901234567890";
    const fakeEmail = "secret.user@example.com";
    runnerFn = async () => ({
      status: "SUCCESS",
      summary: `Found secret ${fakeToken} for ${fakeEmail}`,
    });

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = res.body.id;

    const worker = app.get(RunWorker);
    await worker.tick();

    // Check DB
    const dbRes = await pool.query<{ output_summary: string; log: string }>(
      "SELECT output_summary, log FROM agent_runs WHERE id = $1",
      [runId],
    );
    expect(dbRes.rows[0]!.output_summary).not.toContain(fakeToken);
    expect(dbRes.rows[0]!.output_summary).not.toContain(fakeEmail);
    expect(dbRes.rows[0]!.output_summary).toContain("[REDACTED]");

    // Check API response
    const apiRes = await api().get(`/runs/${runId}`).set("Cookie", as("maintA")).expect(200);
    expect(JSON.stringify(apiRes.body)).not.toContain(fakeToken);
    expect(JSON.stringify(apiRes.body)).not.toContain(fakeEmail);

    // Check audit log
    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE target_id = $1",
      [runId],
    );
    for (const a of auditRes.rows) {
      expect(JSON.stringify(a.metadata)).not.toContain(fakeToken);
      expect(JSON.stringify(a.metadata)).not.toContain(fakeEmail);
    }
  });
});

describe("P2-09 AC-5 dispatch binding & license rules", () => {
  it("AC-5a: worker bound to another project -> 409 worker_project_mismatch, no run created", async () => {
    // Create project gamma in org A and a worker attached to project gamma
    await write("post", "/projects", "maintA").send({ slug: "gamma", name: "Project Gamma" }).expect(201);
    const gammaProj = (await pool.query<{ id: string }>("SELECT id FROM projects WHERE slug = 'gamma'")).rows[0]!.id;
    await pool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, project_id, enabled)
       SELECT id, 'worker-gamma-bound', 'Worker Gamma', 'mock', '/tmp/worker-gamma-bound', $1, true
         FROM orgs WHERE slug = 'org-test-a'`,
      [gammaProj],
    );

    const countBefore = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;

    // Dispatch on project alpha with worker bound to project gamma -> 409 worker_project_mismatch
    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "worker-gamma-bound" })
      .expect(409);
    expect(res.body.message).toBe("worker_project_mismatch");

    const countAfter = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;
    expect(countAfter).toBe(countBefore);
  });

  it("AC-5b: task with disabled or archived agent -> 409 agent_not_dispatchable, no run created", async () => {
    const orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const task1Id = (await pool.query<{ id: string }>("SELECT id FROM tasks WHERE number = 1 AND project_id = (SELECT id FROM projects WHERE slug = 'alpha')")).rows[0]!.id;

    // Create disabled agent
    const agentRes = await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, enabled) VALUES ($1, 'agent-disabled-dispatch', 'Disabled Agent', false) RETURNING id",
      [orgAId],
    );
    const agentId = agentRes.rows[0]!.id;

    // Attach agent to task 1
    await pool.query("UPDATE tasks SET agent_id = $1 WHERE id = $2", [agentId, task1Id]);

    const countBefore = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(409);
    expect(res.body.message).toBe("agent_not_dispatchable");

    const countAfter = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;
    expect(countAfter).toBe(countBefore);

    // If agent is enabled but archived -> also 409 agent_not_dispatchable
    await pool.query("UPDATE agents SET enabled = true, archived_at = now() WHERE id = $1", [agentId]);
    const resArchived = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(409);
    expect(resArchived.body.message).toBe("agent_not_dispatchable");

    // Reset task 1
    await pool.query("UPDATE tasks SET agent_id = NULL WHERE id = $1", [task1Id]);
  });

  it("AC-5c: agent's provider account demoted to prohibited -> 409 provider_account_not_licensed, no run created", async () => {
    const orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const task1Id = (await pool.query<{ id: string }>("SELECT id FROM tasks WHERE number = 1 AND project_id = (SELECT id FROM projects WHERE slug = 'alpha')")).rows[0]!.id;

    // Create provider account with approved status
    const paRes = await pool.query<{ id: string }>(
      "INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status) VALUES ($1, 'pa-for-dispatch', 'PA Dispatch', 'anthropic', 'env:AIDEV_SECRET_DISPATCH', 'approved') RETURNING id",
      [orgAId],
    );
    const paId = paRes.rows[0]!.id;

    // Create agent with this account
    const agentRes = await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, enabled, provider_account_id) VALUES ($1, 'agent-licensed-dispatch', 'Licensed Agent', true, $2) RETURNING id",
      [orgAId, paId],
    );
    const agentId = agentRes.rows[0]!.id;

    await pool.query("UPDATE tasks SET agent_id = $1 WHERE id = $2", [agentId, task1Id]);

    // First: dispatch works when approved
    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    await pool.query("DELETE FROM agent_runs");

    // Demote account to prohibited
    await pool.query("UPDATE provider_accounts SET license_status = 'prohibited' WHERE id = $1", [paId]);

    const countBefore = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(409);
    expect(res.body.message).toBe("provider_account_not_licensed");

    const countAfter = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;
    expect(countAfter).toBe(countBefore);

    // Reset task 1
    await pool.query("UPDATE tasks SET agent_id = NULL WHERE id = $1", [task1Id]);
  });

  it("AC-5d: task without agent + worker without project -> 201 as before", async () => {
    const task1Id = (await pool.query<{ id: string }>("SELECT id FROM tasks WHERE number = 1 AND project_id = (SELECT id FROM projects WHERE slug = 'alpha')")).rows[0]!.id;
    await pool.query("UPDATE tasks SET agent_id = NULL WHERE id = $1", [task1Id]);
    await pool.query("DELETE FROM agent_runs");

    const res = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    expect(res.body.status).toBe("QUEUED");
  });

  it("D6-6a + D6-8: remote_coding dispatch gate blocks when disabled and queues when Worker API + coding are enabled", async () => {
    await pool.query("DELETE FROM agent_runs");
    await pool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       SELECT id, 'remote-coding-a', 'Remote Coding A', 'remote_coding', '/srv/workers/remote-coding-a', true
         FROM orgs WHERE slug = 'org-test-a'`,
    );

    const tokenSha256 = [createHash("sha256").update("fake-worker-token-for-d6-8-tests").digest("hex")];
    const runsCountBefore = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;
    const auditsCountBefore = (
      await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched'")
    ).rows[0]!.count;

    try {
      // (a) Default config (Worker API off) + remote_coding worker -> 409 remote_worker_disabled, no run, no audit
      const blockedDefault = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .send({ workerSlug: "remote-coding-a" })
        .expect(409);
      expect(blockedDefault.body.message).toBe("remote_worker_disabled");
      expect((await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count).toBe(
        runsCountBefore,
      );
      expect(
        (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched'"))
          .rows[0]!.count,
      ).toBe(auditsCountBefore);

      // Gate order: disabled remote_coding -> worker_not_dispatchable (before remote_worker_disabled)
      await pool.query("UPDATE workers SET enabled = false WHERE slug = 'remote-coding-a'");
      const disabledRemote = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .send({ workerSlug: "remote-coding-a" })
        .expect(409);
      expect(disabledRemote.body.message).toBe("worker_not_dispatchable");
      await pool.query("UPDATE workers SET enabled = true WHERE slug = 'remote-coding-a'");

      // Gate order: project-mismatched remote_coding when disabled -> remote_worker_disabled (before worker_project_mismatch)
      await pool.query(
        `UPDATE workers SET project_id = (SELECT id FROM projects WHERE slug = 'delta')
          WHERE slug = 'remote-coding-a'`,
      );
      const mismatchWhenDisabled = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .send({ workerSlug: "remote-coding-a" })
        .expect(409);
      expect(mismatchWhenDisabled.body.message).toBe("remote_worker_disabled");
      await pool.query("UPDATE workers SET project_id = NULL WHERE slug = 'remote-coding-a'");

      // (b) Same default config + mock worker -> still 201 (no regression)
      const mockRes = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .send({ workerSlug: "mock-worker-a" })
        .expect(201);
      expect(mockRes.body.status).toBe("QUEUED");
      await pool.query("DELETE FROM agent_runs");

      // (d) Worker API enabled + coding disabled -> 409 remote_worker_disabled, no run, no audit
      const apiOnlyApp = await createApp({
        config: testConfig({
          runnerTimeoutMs: 200,
          workerApi: {
            enabled: true,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
            coding: { enabled: false, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
          },
        }),
        pool,
        githubClient: noGithub,
        mockRunner,
      });
      await apiOnlyApp.init();
      try {
        const blockedApiOnly = await request(apiOnlyApp.getHttpServer())
          .post("/projects/alpha/tasks/1/dispatch")
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintA"))
          .send({ workerSlug: "remote-coding-a" })
          .expect(409);
        expect(blockedApiOnly.body.message).toBe("remote_worker_disabled");
        expect((await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count).toBe(0);
        expect(
          (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched'"))
            .rows[0]!.count,
        ).toBe(auditsCountBefore + 1);
      } finally {
        await apiOnlyApp.close();
      }

      // (c) Worker API + coding enabled (workerRunDeps: null like worker-api-coding.test.ts) -> 201 QUEUED, mock loop never claims
      const codingApp = await createApp({
        config: testConfig({
          runnerTimeoutMs: 200,
          workerApi: {
            enabled: true,
            tokenSha256,
            leaseMs: 120_000,
            heartbeatMs: 40_000,
            coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
          },
        }),
        pool,
        githubClient: noGithub,
        mockRunner,
        workerRunDeps: null,
      });
      await codingApp.init();
      try {
        await request(codingApp.getHttpServer())
          .put("/projects/alpha/tasks/1/contract")
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintA"))
          .send({
            version: 1,
            objective: "D6-8 remote dispatch test",
            acceptanceCriteria: [{ id: "AC-1", text: "Dispatch queues" }],
            allowedPaths: ["apps/api/**"],
            forbiddenPaths: ["packages/db/migrations/**"],
            testCommands: [["pnpm", "test"]],
            outOfScope: [],
            notes: null,
          })
          .expect(200);
        await request(codingApp.getHttpServer())
          .post("/projects/alpha/tasks/1/contract/approve")
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintA"))
          .expect(200);

        const res = await request(codingApp.getHttpServer())
          .post("/projects/alpha/tasks/1/dispatch")
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintA"))
          .send({ workerSlug: "remote-coding-a" })
          .expect(201);
        expect(res.body.status).toBe("QUEUED");

        const worker = codingApp.get(RunWorker);
        const tickRes = await worker.tick();
        expect(tickRes.processed).toBe(false);
        const run = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [res.body.id]);
        expect(run.rows[0]!.status).toBe("QUEUED");
      } finally {
        await pool.query(
          `UPDATE tasks
              SET contract = NULL,
                  contract_approved_at = NULL,
                  contract_approved_by = NULL,
                  contract_approved_sha256 = NULL
            WHERE number = 1
              AND project_id = (SELECT id FROM projects WHERE slug = 'alpha')`,
        );
        await codingApp.close();
      }
    } finally {
      await pool.query("DELETE FROM agent_runs");
      await pool.query("UPDATE workers SET archived_at = now(), enabled = false WHERE slug = 'remote-coding-a'");
    }
  });

  it("FIX-04: remote_coding dispatch requires an approved contract (422 contract_not_approved)", async () => {
    await pool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       SELECT id, 'remote-coding-contract', 'Remote Coding Contract', 'remote_coding', '/srv/workers/remote-coding-contract', true
         FROM orgs WHERE slug = 'org-test-a'`,
    );
    const tokenSha256 = [createHash("sha256").update("fake-worker-token-for-fix-02").digest("hex")];
    const codingApp = await createApp({
      config: testConfig({
        runnerTimeoutMs: 200,
        workerApi: {
          enabled: true,
          tokenSha256,
          leaseMs: 120_000,
          heartbeatMs: 40_000,
          coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
        },
      }),
      pool,
      githubClient: noGithub,
      mockRunner,
      workerRunDeps: null,
    });
    await codingApp.init();

    const validContract = {
      version: 1,
      objective: "Fix dispatch contract gate",
      acceptanceCriteria: [{ id: "AC-1", text: "Require approved contract" }],
      allowedPaths: ["apps/api/**"],
      forbiddenPaths: ["packages/db/migrations/**"],
      testCommands: [["pnpm", "test"]],
      outOfScope: [],
      notes: null,
    };

    try {
      const runsBefore = (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count;
      const auditsBefore = (
        await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched'")
      ).rows[0]!.count;

      // 1. No contract -> 422 contract_not_approved, no run, no audit
      const noContract = await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/dispatch")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ workerSlug: "remote-coding-contract" })
        .expect(422);
      expect(noContract.body.message).toBe("contract_not_approved");
      expect((await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count).toBe(runsBefore);
      expect(
        (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched'"))
          .rows[0]!.count,
      ).toBe(auditsBefore);

      // 2. Mock worker on task without contract -> still 201 QUEUED
      const mockNoContract = await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/dispatch")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ workerSlug: "mock-worker-a" })
        .expect(201);
      expect(mockNoContract.body.status).toBe("QUEUED");
      await pool.query("DELETE FROM agent_runs");

      // 3. Contract present but not approved -> 422 contract_not_approved
      await request(codingApp.getHttpServer())
        .put("/projects/alpha/tasks/1/contract")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send(validContract)
        .expect(200);
      const unapproved = await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/dispatch")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ workerSlug: "remote-coding-contract" })
        .expect(422);
      expect(unapproved.body.message).toBe("contract_not_approved");
      expect((await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count).toBe(0);

      // 4. Contract approved -> 201 QUEUED
      await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/contract/approve")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .expect(200);
      const approved = await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/dispatch")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ workerSlug: "remote-coding-contract" })
        .expect(201);
      expect(approved.body.status).toBe("QUEUED");
      await pool.query("DELETE FROM agent_runs");

      // 5. Contract edited after approval (trigger 0026 clears approval) -> 422 contract_not_approved
      await request(codingApp.getHttpServer())
        .put("/projects/alpha/tasks/1/contract")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ ...validContract, objective: "Edited objective after approval" })
        .expect(200);
      const editedAfterApprove = await request(codingApp.getHttpServer())
        .post("/projects/alpha/tasks/1/dispatch")
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA"))
        .send({ workerSlug: "remote-coding-contract" })
        .expect(422);
      expect(editedAfterApprove.body.message).toBe("contract_not_approved");
      expect((await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs")).rows[0]!.count).toBe(0);
    } finally {
      await codingApp.close();
      await pool.query("DELETE FROM agent_runs");
      await pool.query(
        `UPDATE tasks
            SET contract = NULL,
                contract_approved_at = NULL,
                contract_approved_by = NULL,
                contract_approved_sha256 = NULL
          WHERE number = 1
            AND project_id = (SELECT id FROM projects WHERE slug = 'alpha')`,
      );
      await pool.query("UPDATE workers SET archived_at = now(), enabled = false WHERE slug = 'remote-coding-contract'");
    }
  });
});

describe("P3-09: GET /runs (AC-1, AC-2, project-scoping, cross-org)", () => {
  it("AC-1: filters correctly, paginates with total, and validates query schema (422)", async () => {
    // 1. Dispatch two runs in org-test-a
    const d1 = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const run1Id = d1.body.id;

    // Tick run 1 to SUCCEEDED
    const worker = app.get(RunWorker);
    await worker.tick();

    const d2 = await write("post", "/projects/alpha/tasks/2/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const run2Id = d2.body.id;

    // List all runs (no filters) -> returns both, sorted by queued_at DESC, id
    const resAll = await api().get("/runs").set("Cookie", as("maintA")).expect(200);
    expect(resAll.body.total).toBe(2);
    expect(resAll.body.limit).toBe(50);
    expect(resAll.body.offset).toBe(0);
    expect(resAll.body.items).toHaveLength(2);
    expect(resAll.body.items[0].id).toBe(run2Id);
    expect(resAll.body.items[1].id).toBe(run1Id);

    // Filter by single status
    const resQueued = await api().get("/runs?status=QUEUED").set("Cookie", as("maintA")).expect(200);
    expect(resQueued.body.total).toBe(1);
    expect(resQueued.body.items[0].id).toBe(run2Id);
    expect(resQueued.body.items[0].status).toBe("QUEUED");

    const resSucceeded = await api().get("/runs?status=SUCCEEDED").set("Cookie", as("maintA")).expect(200);
    expect(resSucceeded.body.total).toBe(1);
    expect(resSucceeded.body.items[0].id).toBe(run1Id);
    expect(resSucceeded.body.items[0].status).toBe("SUCCEEDED");

    // Filter by comma-separated statuses
    const resMultiComma = await api().get("/runs?status=QUEUED,SUCCEEDED").set("Cookie", as("maintA")).expect(200);
    expect(resMultiComma.body.total).toBe(2);
    expect(resMultiComma.body.items).toHaveLength(2);

    // Filter by repeated status query params
    const resMultiArray = await api().get("/runs?status=QUEUED&status=SUCCEEDED").set("Cookie", as("maintA")).expect(200);
    expect(resMultiArray.body.total).toBe(2);

    // Filter by status with no matches
    const resFailed = await api().get("/runs?status=FAILED").set("Cookie", as("maintA")).expect(200);
    expect(resFailed.body.total).toBe(0);
    expect(resFailed.body.items).toHaveLength(0);

    // Filter by project
    const resProjAlpha = await api().get("/runs?project=alpha").set("Cookie", as("maintA")).expect(200);
    expect(resProjAlpha.body.total).toBe(2);

    const resProjDelta = await api().get("/runs?project=delta").set("Cookie", as("maintA")).expect(200);
    expect(resProjDelta.body.total).toBe(0);

    // Filter by worker
    const resWorkerA = await api().get("/runs?worker=mock-worker-a").set("Cookie", as("maintA")).expect(200);
    expect(resWorkerA.body.total).toBe(2);

    const resWorkerB = await api().get("/runs?worker=mock-worker-b").set("Cookie", as("maintA")).expect(200);
    expect(resWorkerB.body.total).toBe(0);

    // Pagination (limit, offset)
    const resPage1 = await api().get("/runs?limit=1&offset=0").set("Cookie", as("maintA")).expect(200);
    expect(resPage1.body.total).toBe(2);
    expect(resPage1.body.limit).toBe(1);
    expect(resPage1.body.offset).toBe(0);
    expect(resPage1.body.items).toHaveLength(1);
    expect(resPage1.body.items[0].id).toBe(run2Id);

    const resPage2 = await api().get("/runs?limit=1&offset=1").set("Cookie", as("maintA")).expect(200);
    expect(resPage2.body.total).toBe(2);
    expect(resPage2.body.limit).toBe(1);
    expect(resPage2.body.offset).toBe(1);
    expect(resPage2.body.items).toHaveLength(1);
    expect(resPage2.body.items[0].id).toBe(run1Id);

    // Query validation errors (422)
    await api().get("/runs?status=INVALID_STATUS").set("Cookie", as("maintA")).expect(422);
    await api().get("/runs?limit=101").set("Cookie", as("maintA")).expect(422);
    await api().get("/runs?limit=0").set("Cookie", as("maintA")).expect(422);
    await api().get("/runs?offset=-1").set("Cookie", as("maintA")).expect(422);
    await api().get("/runs?project=INVALID_SLUG").set("Cookie", as("maintA")).expect(422);
    await api().get("/runs?unknown=foo").set("Cookie", as("maintA")).expect(422);
  });

  it("AC-1: cross-org isolation: runs in org-test-b never leak into org-test-a", async () => {
    // Dispatch in org-test-a
    const dA = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);

    // Dispatch in org-test-b
    const dB = await write("post", "/projects/beta/tasks/1/dispatch", "maintB")
      .send({ workerSlug: "mock-worker-b" })
      .expect(201);

    // maintA (org-test-a) sees only dA
    const resA = await api().get("/runs").set("Cookie", as("maintA")).expect(200);
    expect(resA.body.items.some((r: { id: string }) => r.id === dA.body.id)).toBe(true);
    expect(resA.body.items.some((r: { id: string }) => r.id === dB.body.id)).toBe(false);

    // maintB (org-test-b) sees only dB
    const resB = await api().get("/runs").set("Cookie", as("maintB")).expect(200);
    expect(resB.body.items.some((r: { id: string }) => r.id === dB.body.id)).toBe(true);
    expect(resB.body.items.some((r: { id: string }) => r.id === dA.body.id)).toBe(false);
  });

  it("AC-1: project_member only sees runs of assigned projects", async () => {
    // 1. Dispatch a run in project alpha, advance to SUCCEEDED to free worker, then dispatch in project delta
    const dAlpha = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);

    const worker = app.get(RunWorker);
    await worker.tick();

    const dDelta = await write("post", "/projects/delta/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);

    // 2. User pmA has project_member role but NO assignments -> sees 0 runs
    const resUnassigned = await api().get("/runs").set("Cookie", as("pmA")).expect(200);
    expect(resUnassigned.body.total).toBe(0);
    expect(resUnassigned.body.items).toHaveLength(0);

    // 3. Assign pmA to project alpha
    const orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const alphaId = (await pool.query<{ id: string }>("SELECT id FROM projects WHERE slug = 'alpha'")).rows[0]!.id;
    const deltaId = (await pool.query<{ id: string }>("SELECT id FROM projects WHERE slug = 'delta'")).rows[0]!.id;
    const pmUserId = (await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000005")).rows[0]!.id;

    await pool.query(
      "INSERT INTO project_assignments (org_id, project_id, user_id, access, created_by_user_id) VALUES ($1, $2, $3, 'read', $3)",
      [orgAId, alphaId, pmUserId],
    );

    // pmA now sees only run from project alpha
    const resAlphaOnly = await api().get("/runs").set("Cookie", as("pmA")).expect(200);
    expect(resAlphaOnly.body.total).toBe(1);
    expect(resAlphaOnly.body.items).toHaveLength(1);
    expect(resAlphaOnly.body.items[0].id).toBe(dAlpha.body.id);
    expect(resAlphaOnly.body.items[0].projectSlug).toBe("alpha");

    // 4. Assign pmA to project delta as well
    await pool.query(
      "INSERT INTO project_assignments (org_id, project_id, user_id, access, created_by_user_id) VALUES ($1, $2, $3, 'read', $3)",
      [orgAId, deltaId, pmUserId],
    );

    // pmA now sees runs from both alpha and delta
    const resBoth = await api().get("/runs").set("Cookie", as("pmA")).expect(200);
    expect(resBoth.body.total).toBe(2);
    expect(resBoth.body.items).toHaveLength(2);
    expect(resBoth.body.items.some((r: { id: string }) => r.id === dDelta.body.id)).toBe(true);
    const slugs = resBoth.body.items.map((r: { projectSlug: string }) => r.projectSlug);
    expect(slugs).toContain("alpha");
    expect(slugs).toContain("delta");
  });

  it("AC-2: viewer can access GET /runs (200), but POST /runs/:id/cancel returns 403", async () => {
    const d = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = d.body.id;

    // Viewer can view runs
    const resViewer = await api().get("/runs").set("Cookie", as("viewer")).expect(200);
    expect(resViewer.body.total).toBeGreaterThanOrEqual(1);

    // Viewer attempts to cancel -> 403 Forbidden
    await api().post(`/runs/${runId}/cancel`).set("Origin", ORIGIN).set("Cookie", as("viewer")).expect(403);
  });
});

describe("P4-02 AC-2: RunQueue available_at scheduling and ordering", () => {
  it("does not claim run with future available_at; claims when due; orders by available_at, queued_at", async () => {
    const queue = app.get(RunQueue);

    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0]!.id;
    const taskRes = await pool.query<{ id: string }>("SELECT id FROM tasks WHERE org_id = $1 AND number = 1", [orgId]);
    const taskId = taskRes.rows[0]!.id;
    const workerRes = await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = 'mock-worker-a'", [orgId]);
    const workerId = workerRes.rows[0]!.id;

    // 1. Future available_at is NOT claimed
    const futureRunRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, available_at)
       VALUES ($1, $2, $3, 'QUEUED', now() + interval '10 minutes')
       RETURNING id`,
      [orgId, taskId, workerId],
    );
    const futureRunId = futureRunRes.rows[0]!.id;

    const noClaim = await queue.claim();
    expect(noClaim).toBeNull();

    // Update to now() - 1 second -> should be claimed
    await pool.query("UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE id = $1", [futureRunId]);
    const claimedFuture = await queue.claim();
    expect(claimedFuture).not.toBeNull();
    expect(claimedFuture!.id).toBe(futureRunId);

    // Clean up
    await pool.query("DELETE FROM agent_runs");

    // 2. Ordering by available_at, queued_at, id
    // Use 3 distinct tasks (one active run per task).
    const projRes = await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 LIMIT 1", [orgId]);
    const projectId = projRes.rows[0]!.id;
    const extraTask2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 9101, 'Order Task 2') RETURNING id",
        [orgId, projectId],
      )
    ).rows[0]!.id;
    const extraTask3 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, 9102, 'Order Task 3') RETURNING id",
        [orgId, projectId],
      )
    ).rows[0]!.id;

    // In a single multi-row INSERT, now() evaluates to the exact same transaction timestamp
    const insertMulti = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, available_at, queued_at)
       VALUES
         ($1, $2, $5, 'QUEUED', now() - interval '5 minutes', now() - interval '10 minutes'),
         ($1, $3, $5, 'QUEUED', now() - interval '10 minutes', now() - interval '5 minutes'),
         ($1, $4, $5, 'QUEUED', now() - interval '5 minutes', now() - interval '20 minutes')
       RETURNING id`,
      [orgId, taskId, extraTask2, extraTask3, workerId],
    );
    const runA = insertMulti.rows[0]!.id;
    const runB = insertMulti.rows[1]!.id;
    const runC = insertMulti.rows[2]!.id;

    // First claimed should be Run B (earliest available_at: -10m)
    const claim1 = await queue.claim();
    expect(claim1?.id).toBe(runB);

    // Second claimed should be Run C (available_at: -5m, queued_at: -20m earlier than -10m)
    const claim2 = await queue.claim();
    expect(claim2?.id).toBe(runC);

    // Third claimed should be Run A (available_at: -5m, queued_at: -10m)
    const claim3 = await queue.claim();
    expect(claim3?.id).toBe(runA);

    const claim4 = await queue.claim();
    expect(claim4).toBeNull();

    await pool.query("DELETE FROM agent_runs WHERE task_id = ANY($1::uuid[])", [[extraTask2, extraTask3]]);
    await pool.query("DELETE FROM tasks WHERE id = ANY($1::uuid[])", [[extraTask2, extraTask3]]);
  });
});

describe("P4-02 AC-3: Concurrent claim() on 1 QUEUED run", () => {
  it("exactly one claim succeeds and acquires claim_token; second returns null", async () => {
    const queue = app.get(RunQueue);

    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0]!.id;
    const taskRes = await pool.query<{ id: string }>("SELECT id FROM tasks WHERE org_id = $1 AND number = 1", [orgId]);
    const taskId = taskRes.rows[0]!.id;
    const workerRes = await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = 'mock-worker-a'", [orgId]);
    const workerId = workerRes.rows[0]!.id;

    const rRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED')
       RETURNING id`,
      [orgId, taskId, workerId],
    );
    const runId = rRes.rows[0]!.id;

    // Concurrent claim() calls
    const [c1, c2] = await Promise.all([queue.claim(), queue.claim()]);

    const winner = c1 ?? c2;
    const loser = c1 ? c2 : c1;

    expect(winner).not.toBeNull();
    expect(winner!.id).toBe(runId);
    expect(winner!.claimToken).toBeDefined();
    expect(winner!.claimToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(loser).toBeNull();

    // Verify DB state
    const dbRun = await pool.query<{ status: string; claim_token: string }>(
      "SELECT status, claim_token FROM agent_runs WHERE id = $1",
      [runId],
    );
    expect(dbRun.rows[0]!.status).toBe("RUNNING");
    expect(dbRun.rows[0]!.claim_token).toBe(winner!.claimToken);
  });
});

describe("P4-02 AC-4: complete() with token check & audit dedupe", () => {
  it("rejects wrong claim_token, applies valid once with 1 audit, cannot overwrite CANCELLED", async () => {
    const queue = app.get(RunQueue);

    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0]!.id;
    const taskRes = await pool.query<{ id: string }>("SELECT id FROM tasks WHERE org_id = $1 AND number = 1", [orgId]);
    const taskId = taskRes.rows[0]!.id;
    const workerRes = await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = 'mock-worker-a'", [orgId]);
    const workerId = workerRes.rows[0]!.id;

    const rRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED')
       RETURNING id`,
      [orgId, taskId, workerId],
    );
    const runId = rRes.rows[0]!.id;

    const claimed = await queue.claim();
    expect(claimed).not.toBeNull();
    const token = claimed!.claimToken;

    // 1. Wrong token (random UUID) -> { applied: false }
    const wrongUuid = "00000000-0000-0000-0000-000000000000";
    const resWrong = await queue.complete(runId, wrongUuid, { status: "SUCCEEDED", summary: "wrong" });
    expect(resWrong).toEqual({ applied: false });

    // Verify still RUNNING, 0 audit events
    const check1 = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
    expect(check1.rows[0]!.status).toBe("RUNNING");
    const audits1 = await pool.query("SELECT * FROM audit_events WHERE action = 'run.finished' AND target_id = $1", [runId]);
    expect(audits1.rowCount).toBe(0);

    // 2. Correct token -> { applied: true, status: 'SUCCEEDED' }
    const resGood = await queue.complete(runId, token, { status: "SUCCEEDED", summary: "good" });
    expect(resGood).toEqual({ applied: true, status: "SUCCEEDED" });

    // Verify SUCCEEDED, exactly 1 audit event
    const check2 = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
    expect(check2.rows[0]!.status).toBe("SUCCEEDED");
    const audits2 = await pool.query("SELECT * FROM audit_events WHERE action = 'run.finished' AND target_id = $1", [runId]);
    expect(audits2.rowCount).toBe(1);

    // 3. Repeated call with same token -> { applied: false }, audit count remains 1
    const resRepeat = await queue.complete(runId, token, { status: "SUCCEEDED", summary: "repeat" });
    expect(resRepeat).toEqual({ applied: false });
    const audits3 = await pool.query("SELECT * FROM audit_events WHERE action = 'run.finished' AND target_id = $1", [runId]);
    expect(audits3.rowCount).toBe(1);

    // 4. Cancelled then complete -> remains CANCELLED
    const r2Res = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED')
       RETURNING id`,
      [orgId, taskId, workerId],
    );
    const runId2 = r2Res.rows[0]!.id;
    const claimed2 = await queue.claim();
    expect(claimed2).not.toBeNull();
    const token2 = claimed2!.claimToken;

    // Cancel the run
    await write("post", `/runs/${runId2}/cancel`, "maintA").expect(200);

    // Attempt complete -> { applied: false }
    const resCancelComplete = await queue.complete(runId2, token2, { status: "SUCCEEDED", summary: "after cancel" });
    expect(resCancelComplete).toEqual({ applied: false });

    // Status remains CANCELLED
    const check4 = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId2]);
    expect(check4.rows[0]!.status).toBe("CANCELLED");
  });
});

describe("P4-02 AC-5: Dispatch Idempotency", () => {
  it("same key returns same run (200), single audit, handles concurrent and error conditions", async () => {
    const key = ["disp", "key", Date.now().toString(36)].join("-"); // built at runtime (secret scanners)

    // 1. Initial dispatch with Idempotency-Key -> 201 Created
    const d1 = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", key)
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId1 = d1.body.id;

    // Audit count for run.dispatched is 1
    const audits1 = await pool.query("SELECT * FROM audit_events WHERE action = 'run.dispatched' AND target_id = $1", [runId1]);
    expect(audits1.rowCount).toBe(1);

    // 2. Replay with SAME key, task, worker -> 200 OK, returns same run, NO new audit
    const d2 = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", key)
      .send({ workerSlug: "mock-worker-a" })
      .expect(200);
    expect(d2.body.id).toBe(runId1);

    // Still exactly 1 run in DB for task 1
    const totalRuns = await pool.query("SELECT count(*)::int AS count FROM agent_runs WHERE idempotency_key = $1", [key]);
    expect(totalRuns.rows[0]!.count).toBe(1);
    const audits2 = await pool.query("SELECT * FROM audit_events WHERE action = 'run.dispatched' AND target_id = $1", [runId1]);
    expect(audits2.rowCount).toBe(1);

    // 3. Same key with DIFFERENT task -> 409 idempotency_key_reused
    const dDiffTask = await write("post", "/projects/alpha/tasks/2/dispatch", "maintA")
      .set("Idempotency-Key", key)
      .send({ workerSlug: "mock-worker-a" })
      .expect(409);
    expect(dDiffTask.body.message).toBe("idempotency_key_reused");

    // 4. Same key with DIFFERENT worker -> 409 idempotency_key_reused
    await write("post", "/workers", "maintA")
      .send({ slug: "mock-worker-a2", name: "Worker A2", type: "mock", workspacePath: "/tmp/mock-worker-a2" })
      .expect(201);
    const dDiffWorker = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", key)
      .send({ workerSlug: "mock-worker-a2" })
      .expect(409);
    expect(dDiffWorker.body.message).toBe("idempotency_key_reused");

    // 5. Invalid key format -> 422 idempotency_key_invalid
    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", "short")
      .send({ workerSlug: "mock-worker-a" })
      .expect(422)
      .expect((res) => {
        expect(res.body.message).toBe("idempotency_key_invalid");
      });

    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", "key with space")
      .send({ workerSlug: "mock-worker-a" })
      .expect(422);

    await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .set("Idempotency-Key", "a".repeat(101))
      .send({ workerSlug: "mock-worker-a" })
      .expect(422);

    // 6. Viewer cannot dispatch even with valid key -> 403 Forbidden
    await write("post", "/projects/alpha/tasks/1/dispatch", "viewer")
      .set("Idempotency-Key", "viewer-key-12345")
      .send({ workerSlug: "mock-worker-a" })
      .expect(403);

    // 7. Project member not assigned to delta project cannot dispatch -> 404 (does not leak key)
    await write("post", "/projects/delta/tasks/1/dispatch", "pmA")
      .set("Idempotency-Key", key)
      .send({ workerSlug: "mock-worker-a" })
      .expect(404);

    // 8. Concurrent requests with same key -> exactly 1 run created, both get run
    const concurrentKey = "concurrent-key-99999";
    // Clear queue so worker is not busy
    await pool.query("DELETE FROM agent_runs");

    const [req1, req2] = await Promise.all([
      write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .set("Idempotency-Key", concurrentKey)
        .send({ workerSlug: "mock-worker-a" }),
      write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
        .set("Idempotency-Key", concurrentKey)
        .send({ workerSlug: "mock-worker-a" }),
    ]);

    expect([200, 201]).toContain(req1.status);
    expect([200, 201]).toContain(req2.status);
    expect(req1.body.id).toBe(req2.body.id);

    const cRuns = await pool.query("SELECT count(*)::int AS count FROM agent_runs WHERE idempotency_key = $1", [concurrentKey]);
    expect(cRuns.rows[0]!.count).toBe(1);
    const cAudits = await pool.query("SELECT count(*)::int AS count FROM audit_events WHERE action = 'run.dispatched' AND target_id = $1", [req1.body.id]);
    expect(cAudits.rows[0]!.count).toBe(1);
  });
});

describe("AC-9: one active (QUEUED/RUNNING) run per task (P10-03B)", () => {
  async function ensureSecondWorker(): Promise<string> {
    const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0]!.id;
    await pool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path)
       VALUES ($1, 'mock-worker-a-2', 'Mock Worker A 2', 'mock', '/srv/workers/mock-a-2')
       ON CONFLICT (org_id, slug) DO NOTHING`,
      [orgId],
    );
    return orgId;
  }

  it("rejects second dispatch with 409 task_run_active when task has QUEUED or RUNNING run, allows after FAILED", async () => {
    const orgId = await ensureSecondWorker();
    await pool.query("DELETE FROM agent_runs WHERE org_id = $1", [orgId]);

    // 1. First dispatch succeeds
    const first = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a" })
      .expect(201);
    const runId = first.body.id as string;

    // 2. Second dispatch on a different worker while QUEUED -> 409 task_run_active
    const secondQueued = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a-2" })
      .expect(409);
    expect(secondQueued.body.message).toBe("task_run_active");
    expect(JSON.stringify(secondQueued.body)).not.toMatch(/agent_runs|agent_runs_one_active_per_task_uniq/);

    // 3. Transition to RUNNING; dispatch on different worker -> 409 task_run_active
    await pool.query("UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1", [runId]);
    const secondRunning = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a-2" })
      .expect(409);
    expect(secondRunning.body.message).toBe("task_run_active");

    const countBeforeFail = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM agent_runs WHERE org_id = $1",
      [orgId],
    );
    expect(countBeforeFail.rows[0]!.count).toBe(1);

    // 4. Transition to FAILED; dispatch now succeeds
    await pool.query(
      "UPDATE agent_runs SET status = 'FAILED', finished_at = now(), error_code = 'failed' WHERE id = $1",
      [runId],
    );
    const afterFail = await write("post", "/projects/alpha/tasks/1/dispatch", "maintA")
      .send({ workerSlug: "mock-worker-a-2" })
      .expect(201);
    expect(afterFail.body.id).not.toBe(runId);
  });

  it("allows exactly one 201 and returns 409 task_run_active for concurrent dispatches on same task", async () => {
    const orgId = await ensureSecondWorker();
    await pool.query("DELETE FROM agent_runs WHERE org_id = $1", [orgId]);

    const [r1, r2] = await Promise.all([
      write("post", "/projects/alpha/tasks/1/dispatch", "maintA").send({ workerSlug: "mock-worker-a" }),
      write("post", "/projects/alpha/tasks/1/dispatch", "maintA").send({ workerSlug: "mock-worker-a-2" }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failed = r1.status === 409 ? r1 : r2;
    expect(failed.body.message).toBe("task_run_active");

    const countRes = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM agent_runs WHERE org_id = $1 AND status IN ('QUEUED', 'RUNNING')",
      [orgId],
    );
    expect(countRes.rows[0]!.count).toBe(1);
  });
});

describe("AC-8: static checks (no child_process, no agy/antigravity)", () => {
  it("apps/api/src contains no child_process imports and no agy or antigravity strings", () => {
    const srcDir = path.resolve(__dirname, "../../src");

    function getFiles(dir: string): string[] {
      const entries = readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) files.push(...getFiles(full));
        else if (/\.(ts|js)$/.test(e.name)) files.push(full);
      }
      return files;
    }

    const files = getFiles(srcDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `child_process found in ${file}`).not.toMatch(/child_process/);
      expect(content, `forbidden string found in ${file}`).not.toMatch(/\b(agy|antigravity)\b/i);
    }
  });
});
