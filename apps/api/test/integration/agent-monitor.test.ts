import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * P7-01 Agent Monitor integration tests. Fake data only:
 *   900000002 viewer     org-test-a
 *   900000003 maintainer org-test-a
 *   900000004 maintainer org-test-b
 *   900000005 allowlist only (no org role)
 */
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const INSTANCE_LABEL_MARKER = "TEST-INSTANCE-LABEL-MARKER";
const WORKSPACE_PATH_A = "/srv/workers/test-monitor-a";
const WORKSPACE_PATH_B = "/srv/workers/test-monitor-b";
const SECRET_CLAIM_MARKER = "claim-token-should-never-leak";
const LOG_MARKER = "LOG-MARKER-NEVER-LEAK";
const SUMMARY_MARKER = "SUMMARY-MARKER-NEVER-LEAK";

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};
let orgAId = "";
let orgBId = "";
let projAId = "";
let projBId = "";
let workerAId = "";
let workerBId = "";
let agentAId = "";
let agentBId = "";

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

let taskSeq = 1;
async function createTask(orgId: string, projectId: string, agentId: string | null): Promise<string> {
  const num = taskSeq++;
  const r = await pool.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title, agent_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [orgId, projectId, num, `Monitor task ${num}`, agentId],
  );
  return r.rows[0]!.id;
}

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
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");

  tokens.viewerA = await sessionFor(900000002);
  tokens.maintA = await sessionFor(900000003);
  tokens.maintB = await sessionFor(900000004);
  tokens.noRole = await sessionFor(900000005);

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  projAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-mon-a', 'Proj Mon A') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-mon-b', 'Proj Mon B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  workerAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-a', 'Worker A', 'mock', $2, true) RETURNING id",
      [orgAId, WORKSPACE_PATH_A],
    )
  ).rows[0]!.id;
  await pool.query(
    "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-a-disabled', 'Worker A Disabled', 'mock', '/srv/workers/test-monitor-a-dis', false)",
    [orgAId],
  );
  workerBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-b', 'Worker B', 'mock', $2, true) RETURNING id",
      [orgBId, WORKSPACE_PATH_B],
    )
  ).rows[0]!.id;

  agentAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, enabled) VALUES ($1, 'agent-a', 'Agent A', true) RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  agentBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, enabled) VALUES ($1, 'agent-b', 'Agent B', true) RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  app = await createApp({ config: testConfig({ agentMonitorStaleMs: 30_000 }), pool, githubClient: noGithub });
  await app.init();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM agent_runs");
  await pool.query("DELETE FROM worker_instances");
});

describe("Auth & RBAC (AC-3)", () => {
  it("returns 401 without session and 403 for user without org role", async () => {
    await api().get("/agents/monitor").expect(401);
    await api().get("/agents/monitor").set("Cookie", as("noRole")).expect(403);
  });

  it("allows viewer and maintainer to read /agents/monitor", async () => {
    await api().get("/agents/monitor").set("Cookie", as("viewerA")).expect(200);
    await api().get("/agents/monitor").set("Cookie", as("maintA")).expect(200);
  });
});

describe("No worker instances -> offline / disabled (AC-2)", () => {
  it("reports offline for enabled worker/agent and disabled for disabled worker when no instance exists", async () => {
    const taskA = await createTask(orgAId, projAId, agentAId);
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgAId, taskA, workerAId],
    );

    const res = await api().get("/agents/monitor").set("Cookie", as("viewerA")).expect(200);
    expect(res.body.live_instance_count).toBe(0);
    expect(res.body.stale_ms).toBe(30_000);

    const wA = res.body.workers.find((w: { slug: string }) => w.slug === "worker-a");
    expect(wA).toMatchObject({
      slug: "worker-a",
      name: "Worker A",
      status: "offline",
      disabled: false,
      running_confirmed: 0,
      running_unconfirmed: 0,
      queued: 1,
    });
    expect(wA.oldest_queued_at).toEqual(expect.any(String));

    const wDis = res.body.workers.find((w: { slug: string }) => w.slug === "worker-a-disabled");
    expect(wDis).toMatchObject({
      slug: "worker-a-disabled",
      status: "disabled",
      disabled: true,
      running_confirmed: 0,
      running_unconfirmed: 0,
      queued: 0,
    });

    const aA = res.body.agents.find((a: { slug: string }) => a.slug === "agent-a");
    expect(aA).toMatchObject({
      slug: "agent-a",
      status: "offline",
      disabled: false,
      queued: 1,
    });
  });
});

describe("Heartbeat & lease confirmation vs unknown (AC-2)", () => {
  it("reports unknown when RUNNING run has stale instance heartbeat", async () => {
    const instRes = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, last_heartbeat_at)
       VALUES ($1, now() - interval '60 seconds') RETURNING id`,
      [INSTANCE_LABEL_MARKER],
    );
    const instId = instRes.rows[0]!.id;

    const taskA = await createTask(orgAId, projAId, agentAId);
    const runRes = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgAId, taskA, workerAId],
    );
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = now(),
              lease_owner = $2,
              lease_expires_at = now() + interval '20 seconds'
        WHERE id = $1`,
      [runRes.rows[0]!.id, instId],
    );

    const res = await api().get("/agents/monitor").set("Cookie", as("viewerA")).expect(200);
    expect(res.body.live_instance_count).toBe(0);

    const wA = res.body.workers.find((w: { slug: string }) => w.slug === "worker-a");
    expect(wA).toMatchObject({
      status: "unknown",
      running_confirmed: 0,
      running_unconfirmed: 1,
      queued: 0,
    });

    const aA = res.body.agents.find((a: { slug: string }) => a.slug === "agent-a");
    expect(aA).toMatchObject({
      status: "unknown",
      running_confirmed: 0,
      running_unconfirmed: 1,
      queued: 0,
    });
  });

  it("reports running when RUNNING run has valid lease and fresh heartbeat, and tracks last_run_finished_at", async () => {
    const instRes = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, last_heartbeat_at)
       VALUES ($1, now()) RETURNING id`,
      [INSTANCE_LABEL_MARKER],
    );
    const instId = instRes.rows[0]!.id;

    const taskFinished = await createTask(orgAId, projAId, agentAId);
    const finishedRun = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgAId, taskFinished, workerAId],
    );
    await pool.query(
      "UPDATE agent_runs SET status = 'RUNNING', started_at = now() - interval '2 minutes' WHERE id = $1",
      [finishedRun.rows[0]!.id],
    );
    await pool.query(
      `UPDATE agent_runs
          SET status = 'SUCCEEDED',
              finished_at = now() - interval '1 minute',
              output_summary = $2,
              log = $3
        WHERE id = $1`,
      [finishedRun.rows[0]!.id, SUMMARY_MARKER, LOG_MARKER],
    );

    const taskActive = await createTask(orgAId, projAId, agentAId);
    const activeRun = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgAId, taskActive, workerAId],
    );
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = now(),
              lease_owner = $2,
              lease_expires_at = now() + interval '20 seconds',
              claim_token = gen_random_uuid()
        WHERE id = $1`,
      [activeRun.rows[0]!.id, instId],
    );

    const res = await api().get("/agents/monitor").set("Cookie", as("viewerA")).expect(200);
    expect(res.body.live_instance_count).toBe(1);

    const wA = res.body.workers.find((w: { slug: string }) => w.slug === "worker-a");
    expect(wA).toMatchObject({
      status: "running",
      running_confirmed: 1,
      running_unconfirmed: 0,
      queued: 0,
      oldest_queued_at: null,
    });
    expect(wA.last_run_finished_at).toEqual(expect.any(String));

    const aA = res.body.agents.find((a: { slug: string }) => a.slug === "agent-a");
    expect(aA).toMatchObject({
      status: "running",
      running_confirmed: 1,
      running_unconfirmed: 0,
      queued: 0,
    });
  });
});

describe("Cross-org isolation & no secret/instance leak (AC-3)", () => {
  it("isolates org A from org B runs/workers/agents on shared instance and omits label/workspace_path/secrets", async () => {
    const instRes = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, last_heartbeat_at)
       VALUES ($1, now()) RETURNING id`,
      [INSTANCE_LABEL_MARKER],
    );
    const instId = instRes.rows[0]!.id;

    const taskB1 = await createTask(orgBId, projBId, agentBId);
    const runB1 = await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgBId, taskB1, workerBId],
    );
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = now(),
              lease_owner = $2,
              lease_expires_at = now() + interval '20 seconds',
              output_summary = $3,
              log = $4
        WHERE id = $1`,
      [runB1.rows[0]!.id, instId, SUMMARY_MARKER, LOG_MARKER],
    );

    const taskB2 = await createTask(orgBId, projBId, agentBId);
    await pool.query(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')",
      [orgBId, taskB2, workerBId],
    );

    // Org A has no active runs, only idle worker-a and disabled worker-a-disabled
    const resA = await api().get("/agents/monitor").set("Cookie", as("viewerA")).expect(200);
    expect(resA.body.live_instance_count).toBe(1);
    expect(resA.body.workers.map((w: { slug: string }) => w.slug).sort()).toEqual([
      "worker-a",
      "worker-a-disabled",
    ]);
    expect(resA.body.agents.map((a: { slug: string }) => a.slug)).toEqual(["agent-a"]);
    expect(resA.body.workers.find((w: { slug: string }) => w.slug === "worker-a")).toMatchObject({
      status: "idle",
      running_confirmed: 0,
      running_unconfirmed: 0,
      queued: 0,
    });
    expect(resA.body.agents[0]).toMatchObject({
      slug: "agent-a",
      status: "idle",
      running_confirmed: 0,
      running_unconfirmed: 0,
      queued: 0,
    });

    // Org B sees its own worker-b & agent-b running + queued
    const resB = await api().get("/agents/monitor").set("Cookie", as("maintB")).expect(200);
    expect(resB.body.workers.map((w: { slug: string }) => w.slug)).toEqual(["worker-b"]);
    expect(resB.body.workers[0]).toMatchObject({
      slug: "worker-b",
      status: "running",
      running_confirmed: 1,
      running_unconfirmed: 0,
      queued: 1,
    });
    expect(resB.body.agents.map((a: { slug: string }) => a.slug)).toEqual(["agent-b"]);
    expect(resB.body.agents[0]).toMatchObject({
      slug: "agent-b",
      status: "running",
      running_confirmed: 1,
      running_unconfirmed: 0,
      queued: 1,
    });

    // Neither response leaks instance label, workspace_path, id, claim_token, log, or output_summary
    for (const body of [resA.body, resB.body]) {
      const json = JSON.stringify(body);
      expect(json).not.toContain(INSTANCE_LABEL_MARKER);
      expect(json).not.toContain(WORKSPACE_PATH_A);
      expect(json).not.toContain(WORKSPACE_PATH_B);
      expect(json).not.toContain(LOG_MARKER);
      expect(json).not.toContain(SUMMARY_MARKER);
      expect(json).not.toContain(SECRET_CLAIM_MARKER);
      for (const w of body.workers) {
        expect(w).not.toHaveProperty("id");
        expect(w).not.toHaveProperty("workspace_path");
        expect(w).not.toHaveProperty("workspacePath");
      }
      for (const a of body.agents) {
        expect(a).not.toHaveProperty("id");
      }
    }
  });
});
