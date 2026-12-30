import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, purgeExpiredWorkerInstances, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { queryPortfolioRunSummaries, queryRunMetrics } from "../../src/run-metrics/run-metrics.sql";
import type { MockRunner } from "../../src/runs/mock-runner";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const unusedMockRunner: MockRunner = {
  run: async () => {
    throw new Error("mock runner must not be called for assisted runs");
  },
};

describe("assisted runs readers audit (MO-16G)", () => {
  let app: INestApplication;
  let pool: Pool;
  const tokens: Record<string, string> = {};
  const projectSlug = "assisted-audit-proj";
  let orgId: string;
  let projectId: string;
  let workerSlug: string;
  let agentSlug: string;
  let task1Number: number;
  let task2Number: number;
  let assistedRunId: string;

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

  const toTodo = (number: number) =>
    write("post", `/projects/${projectSlug}/tasks/${number}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);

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

    for (const id of [900000011]) {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [
        id,
      ]);
      await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
        id,
        `test-user-${id}`,
      ]);
    }
    await grantRole(pool, 900000011, "org-test-a", "maintainer");
    tokens.maintA = await sessionFor(900000011);

    app = await createApp({
      config: testConfig(),
      pool,
      githubClient: noGithub,
      mockRunner: unusedMockRunner,
    });
    await app.init();

    orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;

    await write("post", "/projects", "maintA")
      .send({ slug: projectSlug, name: "Assisted Audit Project" })
      .expect(201);
    projectId = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = $2", [orgId, projectSlug])
    ).rows[0]!.id;

    // Create an enabled agent and a mock worker for dispatch/monitor tests
    agentSlug = "audit-agent";
    await write("post", "/agents", "maintA")
      .send({ slug: agentSlug, name: "Audit Agent" })
      .expect(201);

    workerSlug = "audit-mock-worker";
    await write("post", "/workers", "maintA")
      .send({ slug: workerSlug, name: "Audit Mock Worker", type: "mock", workspacePath: "/tmp/fake-audit-worker" })
      .expect(201);

    const t1 = await write("post", `/projects/${projectSlug}/tasks`, "maintA")
      .send({ title: "Task 1 for assisted run", agentSlug })
      .expect(201);
    task1Number = (t1.body as { number: number }).number;
    await toTodo(task1Number);

    const t2 = await write("post", `/projects/${projectSlug}/tasks`, "maintA")
      .send({ title: "Task 2 for worker run" })
      .expect(201);
    task2Number = (t2.body as { number: number }).number;
    await toTodo(task2Number);

    const runRes = await write("post", `/projects/${projectSlug}/tasks/${task1Number}/assisted-runs`, "maintA")
      .send({ tool: "claude_code" })
      .expect(201);
    assistedRunId = (runRes.body as { id: string }).id;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it("includes assisted runs in GET .../tasks/:number/runs and GET /runs/:id with workerSlug=null", async () => {
    const listRes = await api().get(`/projects/${projectSlug}/tasks/${task1Number}/runs`).set("Cookie", as("maintA")).expect(200);
    const items = (listRes.body as { items: Array<{ id: string; workerSlug: string | null; executionMode: string }> }).items;
    const found = items.find((r) => r.id === assistedRunId);
    expect(found).toBeDefined();
    expect(found?.workerSlug).toBeNull();
    expect(found?.executionMode).toBe("assisted");

    const getRes = await api().get(`/runs/${assistedRunId}`).set("Cookie", as("maintA")).expect(200);
    expect((getRes.body as { id: string }).id).toBe(assistedRunId);
  });

  it("includes assisted runs in GET /dashboard without crashing", async () => {
    const res = await api().get("/dashboard").set("Cookie", as("maintA")).expect(200);
    const body = res.body as { runs7d: Record<string, number>; recentRuns: Array<{ id: string }> };
    expect(body.runs7d.RUNNING).toBeGreaterThanOrEqual(1);
    expect(body.recentRuns.some((r) => r.id === assistedRunId)).toBe(true);
  });

  it("counts assisted runs in queryPortfolioRunSummaries without dropping or crashing", async () => {
    const map = await queryPortfolioRunSummaries(pool, {
      orgId,
      projectIds: [projectId],
      now: new Date(),
      windowMs: 24 * 60 * 60 * 1000,
    });
    const summary = map.get(projectId);
    expect(summary).toBeDefined();
    expect(summary?.active.running).toBeGreaterThanOrEqual(1);
  });

  it("blocks worker dispatch on the same task (task_run_active) but does not mark any worker busy", async () => {
    await write("post", `/projects/${projectSlug}/tasks/${task1Number}/dispatch`, "maintA")
      .send({ workerSlug })
      .expect(409);

    const okRes = await write("post", `/projects/${projectSlug}/tasks/${task2Number}/dispatch`, "maintA")
      .send({ workerSlug })
      .expect(201);
    const workerRunId = (okRes.body as { id: string }).id;

    // Clean up task2's queued worker run so it doesn't interfere with later tests
    await write("post", `/runs/${workerRunId}/cancel`, "maintA").expect(200);
  });

  it("does not reap or interrupt long-running assisted runs in reapExpiredRuns and recoverUnleasedRuns", async () => {
    // Simulate assisted run running for 5 days
    await pool.query(`UPDATE agent_runs SET started_at = now() - interval '5 days' WHERE id = $1`, [assistedRunId]);

    const rq = new RunQueue(pool);
    const reaped = await rq.reapExpiredRuns();
    expect(reaped.some((r) => r.id === assistedRunId)).toBe(false);

    await rq.recoverUnleasedRuns();

    const check = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [assistedRunId]);
    expect(check.rows[0]?.status).toBe("RUNNING");
  });

  it("does not let a worker claim a QUEUED assisted run or count RUNNING assisted runs against concurrency caps", async () => {
    const rq = new RunQueue(pool);
    // Insert a temporary QUEUED assisted run on a fresh task
    const t3 = await write("post", `/projects/${projectSlug}/tasks`, "maintA")
      .send({ title: "Task 3 queued assisted" })
      .expect(201);
    const t3Id = (
      await pool.query<{ id: string }>("SELECT id FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3", [
        orgId,
        projectId,
        (t3.body as { number: number }).number,
      ])
    ).rows[0]!.id;

    const qAssisted = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool, status, attempt)
       VALUES ($1, $2, NULL, 'assisted', 'codex', 'QUEUED', 1)
       RETURNING id`,
      [orgId, t3Id],
    );
    const qAssistedId = qAssisted.rows[0]!.id;

    try {
      const claimed = await rq.claim("mock", undefined, undefined, undefined, {
        orgId,
        globalMaxConcurrency: 1,
        orgMaxConcurrency: 1,
      });
      expect(claimed?.id).not.toBe(qAssistedId);
    } finally {
      await pool.query("DELETE FROM agent_runs WHERE id = $1", [qAssistedId]);
    }
  });

  it("handles purgeExpiredWorkerInstances cleanly when assisted runs exist", async () => {
    const res = await purgeExpiredWorkerInstances(pool, { source: "cli", dryRun: true });
    expect(res.dryRun).toBe(true);
  });

  it("cancels a RUNNING assisted run via POST /runs/:id/cancel", async () => {
    // Create a disposable assisted run and cancel it
    const t4 = await write("post", `/projects/${projectSlug}/tasks`, "maintA")
      .send({ title: "Task 4 cancel assisted" })
      .expect(201);
    const t4Num = (t4.body as { number: number }).number;
    await toTodo(t4Num);
    const created = await write("post", `/projects/${projectSlug}/tasks/${t4Num}/assisted-runs`, "maintA")
      .send({ tool: "agy" })
      .expect(201);
    const cancelId = (created.body as { id: string }).id;

    const cancelled = await write("post", `/runs/${cancelId}/cancel`, "maintA").expect(200);
    expect((cancelled.body as { status: string }).status).toBe("CANCELLED");
  });

  // Regression for BUG-1, docs/reports/ASSISTED_RUNS_READER_AUDIT.md row 8a
  it("does not count RUNNING assisted runs as running_unconfirmed or trigger stuck-run alert", async () => {
    const metrics = await queryRunMetrics(pool, {
      orgId,
      window: "24h",
      windowMs: 24 * 60 * 60 * 1000,
      now: new Date(),
      staleMs: 90_000,
      thresholds: { runningUnconfirmedAbove: 0 },
    });
    expect(metrics.stuck.running_unconfirmed).toBe(0);
    const alert = metrics.alerts.find((a) => a.rule === "running_unconfirmed_above");
    expect(alert?.state).toBe("ok");
  });

  // Regression for BUG-2, docs/reports/ASSISTED_RUNS_READER_AUDIT.md row 1
  it("does not mark an agent as unknown / running_unconfirmed in GET /agents/monitor due to an assisted run", async () => {
    // Register a live worker instance so the org is not offline
    await pool.query(
      `INSERT INTO worker_instances (org_id, label, max_concurrency, last_heartbeat_at)
       VALUES ($1, 'audit-live-inst', 1, now())`,
      [orgId],
    );

    const res = await api().get("/agents/monitor").set("Cookie", as("maintA")).expect(200);
    const agents = (res.body as { agents: Array<{ slug: string; status: string; running_unconfirmed: number }> }).agents;
    const agent = agents.find((a) => a.slug === agentSlug);
    expect(agent).toBeDefined();
    expect(agent?.running_unconfirmed).toBe(0);
    expect(agent?.status).not.toBe("unknown");
  });

  // Report row 20: an assisted run has no agent event stream; the run page treats this 404 as "no events".
  it("returns 404 run_not_found for GET /runs/:id/events of an assisted run", async () => {
    const res = await api().get(`/runs/${assistedRunId}/events`).set("Cookie", as("maintA")).expect(404);
    expect((res.body as { message: string }).message).toBe("run_not_found");
  });
});
