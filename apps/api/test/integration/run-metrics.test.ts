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
 * P7-02 Run Execution Metrics & Display-Only Alerts integration tests. Fake data only:
 *   900000002 viewer         org-test-a
 *   900000003 maintainer     org-test-a
 *   900000004 maintainer     org-test-b
 *   900000005 allowlist only (no org role)
 *   900000007 project_member org-test-a (no dashboard:read)
 */
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const INSTANCE_LABEL_MARKER = "TEST-INSTANCE-LABEL-METRICS";
const WORKSPACE_PATH_A = "/srv/workers/test-metrics-a";
const WORKSPACE_PATH_B = "/srv/workers/test-metrics-b";
const LOG_MARKER = "TEST-LOG-MARKER";
const SUMMARY_MARKER = "TEST-SUMMARY-MARKER";

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};
let orgAId = "";
let orgBId = "";
let projAId = "";
let projBId = "";
let workerAId = "";
let workerBId = "";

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
async function createTask(orgId: string, projectId: string): Promise<string> {
  const num = taskSeq++;
  const r = await pool.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [orgId, projectId, num, `Metrics task ${num}`],
  );
  return r.rows[0]!.id;
}

async function insertTerminalRun(opts: {
  orgId: string;
  taskId: string;
  workerId: string;
  status: "SUCCEEDED" | "FAILED" | "CANCELLED" | "INTERRUPTED";
  queuedOffsetSec: number;
  startedOffsetSec: number | null;
  finishedOffsetSec: number;
  errorCode?: string | null;
  log?: string | null;
  summary?: string | null;
}): Promise<string> {
  const ins = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
     VALUES ($1, $2, $3, 'QUEUED', now() - ($4::int * interval '1 second'), now() - ($4::int * interval '1 second'))
     RETURNING id`,
    [opts.orgId, opts.taskId, opts.workerId, opts.queuedOffsetSec],
  );
  const id = ins.rows[0]!.id;
  if (opts.startedOffsetSec !== null) {
    const waitSec = opts.queuedOffsetSec - opts.startedOffsetSec;
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = queued_at + ($2::int * interval '1 second')
        WHERE id = $1`,
      [id, waitSec],
    );
  }
  const finishDeltaSec = opts.queuedOffsetSec - opts.finishedOffsetSec;
  await pool.query(
    `UPDATE agent_runs
        SET status = $2,
            finished_at = queued_at + ($3::int * interval '1 second'),
            error_code = $4,
            log = $5,
            output_summary = $6
      WHERE id = $1`,
    [
      id,
      opts.status,
      finishDeltaSec,
      opts.errorCode ?? null,
      opts.log ?? null,
      opts.summary ?? null,
    ],
  );
  return id;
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

  for (const id of [900000003, 900000004, 900000005, 900000007]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");
  await grantRole(pool, 900000007, "org-test-a", "project_member");

  tokens.viewerA = await sessionFor(900000002);
  tokens.maintA = await sessionFor(900000003);
  tokens.maintB = await sessionFor(900000004);
  tokens.noRole = await sessionFor(900000005);
  tokens.pmA = await sessionFor(900000007);

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  projAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-met-a', 'Proj Met A') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-met-b', 'Proj Met B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  workerAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-met-a', 'Worker Met A', 'mock', $2, true) RETURNING id",
      [orgAId, WORKSPACE_PATH_A],
    )
  ).rows[0]!.id;
  workerBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-met-b', 'Worker Met B', 'mock', $2, true) RETURNING id",
      [orgBId, WORKSPACE_PATH_B],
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

describe("Auth, RBAC & query validation", () => {
  it("returns 401 without session, 403 for noRole/project_member, and 200 for viewer/maintainer", async () => {
    await api().get("/metrics/runs").expect(401);
    await api().get("/metrics/runs").set("Cookie", as("noRole")).expect(403);
    await api().get("/metrics/runs").set("Cookie", as("pmA")).expect(403);
    await api().get("/metrics/runs").set("Cookie", as("viewerA")).expect(200);
    await api().get("/metrics/runs").set("Cookie", as("maintA")).expect(200);
  });

  it("returns 400 when window is invalid (e.g. 30d or empty) and defaults to 24h", async () => {
    const def = await api().get("/metrics/runs").set("Cookie", as("viewerA")).expect(200);
    expect(def.body.window).toBe("24h");

    const w7 = await api().get("/metrics/runs?window=7d").set("Cookie", as("viewerA")).expect(200);
    expect(w7.body.window).toBe("7d");

    await api().get("/metrics/runs?window=30d").set("Cookie", as("viewerA")).expect(400);
    await api().get("/metrics/runs?window=").set("Cookie", as("viewerA")).expect(400);
  });
});

describe("Cross-org isolation, windowing & no secret/log leaks", () => {
  it("isolates org A from org B runs, filters 24h vs 7d windows, and omits log/output_summary/claim_token/workspace_path/label", async () => {
    const instRes = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, last_heartbeat_at)
       VALUES ($1, now() - interval '60 seconds') RETURNING id`,
      [INSTANCE_LABEL_MARKER],
    );
    const instId = instRes.rows[0]!.id;

    // Org A: 1 SUCCEEDED (1h ago), 1 FAILED (3 days ago -> only in 7d), 1 CANCELLED (2h ago), 1 QUEUED due, 1 QUEUED waiting retry
    const tA1 = await createTask(orgAId, projAId);
    await insertTerminalRun({
      orgId: orgAId,
      taskId: tA1,
      workerId: workerAId,
      status: "SUCCEEDED",
      queuedOffsetSec: 3610,
      startedOffsetSec: 3605,
      finishedOffsetSec: 3600,
      log: LOG_MARKER,
      summary: SUMMARY_MARKER,
    });

    const tA2 = await createTask(orgAId, projAId);
    await insertTerminalRun({
      orgId: orgAId,
      taskId: tA2,
      workerId: workerAId,
      status: "FAILED",
      queuedOffsetSec: 3 * 86400 + 20,
      startedOffsetSec: 3 * 86400 + 10,
      finishedOffsetSec: 3 * 86400,
      errorCode: "timeout_3d",
      log: LOG_MARKER,
      summary: SUMMARY_MARKER,
    });

    const tA3 = await createTask(orgAId, projAId);
    await insertTerminalRun({
      orgId: orgAId,
      taskId: tA3,
      workerId: workerAId,
      status: "CANCELLED",
      queuedOffsetSec: 7200,
      startedOffsetSec: null,
      finishedOffsetSec: 7190,
    });

    const tA4 = await createTask(orgAId, projAId);
    await pool.query(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
       VALUES ($1, $2, $3, 'QUEUED', now() - interval '45 seconds', now() - interval '45 seconds')`,
      [orgAId, tA4, workerAId],
    );

    const tA5 = await createTask(orgAId, projAId);
    await pool.query(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
       VALUES ($1, $2, $3, 'QUEUED', now() - interval '120 seconds', now() + interval '120 seconds')`,
      [orgAId, tA5, workerAId],
    );

    // Org B: FAILED run + unconfirmed RUNNING run (must NOT leak into Org A)
    const tB1 = await createTask(orgBId, projBId);
    await insertTerminalRun({
      orgId: orgBId,
      taskId: tB1,
      workerId: workerBId,
      status: "FAILED",
      queuedOffsetSec: 600,
      startedOffsetSec: 590,
      finishedOffsetSec: 580,
      errorCode: "org_b_only_error",
      log: LOG_MARKER,
      summary: SUMMARY_MARKER,
    });

    const tB2 = await createTask(orgBId, projBId);
    const runB2 = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED') RETURNING id`,
      [orgBId, tB2, workerBId],
    );
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = now(),
              lease_owner = $2,
              lease_expires_at = now() + interval '20 seconds',
              claim_token = gen_random_uuid()
        WHERE id = $1`,
      [runB2.rows[0]!.id, instId],
    );

    // Org A 24h
    const resA24 = await api().get("/metrics/runs?window=24h").set("Cookie", as("viewerA")).expect(200);
    expect(resA24.body.window).toBe("24h");
    expect(resA24.body.truncated).toBe(false);
    expect(resA24.body.counts).toEqual({
      QUEUED: 2,
      RUNNING: 0,
      SUCCEEDED: 1,
      FAILED: 0,
      CANCELLED: 1,
      INTERRUPTED: 0,
    });
    expect(resA24.body.failure_rate).toBe(0);
    expect(resA24.body.queue_wait_ms.count).toBe(1);
    expect(resA24.body.queue_wait_ms.p50).toBe(5_000);
    expect(resA24.body.run_duration_ms.count).toBe(1);
    expect(resA24.body.run_duration_ms.p50).toBe(5_000);
    expect(resA24.body.top_error_codes).toEqual([]);
    expect(resA24.body.backlog.due).toBe(1);
    expect(resA24.body.backlog.waiting_retry).toBe(1);
    expect(resA24.body.backlog.oldest_due_queued_at).toEqual(expect.any(String));
    expect(resA24.body.stuck).toEqual({ running_unconfirmed: 0, queued_over_threshold: null });
    expect(resA24.body.thresholds).toEqual({
      failure_rate_above: null,
      queue_wait_p95_above_ms: null,
      queued_max_age_ms: null,
      running_unconfirmed_above: null,
    });
    expect(resA24.body.alerts.every((a: { state: string }) => a.state === "not_configured")).toBe(true);

    // Org A 7d includes the 3-day-old FAILED run
    const resA7d = await api().get("/metrics/runs?window=7d").set("Cookie", as("viewerA")).expect(200);
    expect(resA7d.body.counts.FAILED).toBe(1);
    expect(resA7d.body.failure_rate).toBe(0.5);
    expect(resA7d.body.top_error_codes).toEqual([{ error_code: "timeout_3d", count: 1 }]);

    // Org B sees only its own FAILED + unconfirmed RUNNING
    const resB = await api().get("/metrics/runs").set("Cookie", as("maintB")).expect(200);
    expect(resB.body.counts).toEqual({
      QUEUED: 0,
      RUNNING: 1,
      SUCCEEDED: 0,
      FAILED: 1,
      CANCELLED: 0,
      INTERRUPTED: 0,
    });
    expect(resB.body.failure_rate).toBe(1);
    expect(resB.body.stuck.running_unconfirmed).toBe(1);
    expect(resB.body.top_error_codes).toEqual([{ error_code: "org_b_only_error", count: 1 }]);

    // No sensitive/forbidden fields leak in either response
    for (const body of [resA24.body, resA7d.body, resB.body]) {
      const json = JSON.stringify(body);
      expect(json).not.toContain(LOG_MARKER);
      expect(json).not.toContain(SUMMARY_MARKER);
      expect(json).not.toContain(INSTANCE_LABEL_MARKER);
      expect(json).not.toContain(WORKSPACE_PATH_A);
      expect(json).not.toContain(WORKSPACE_PATH_B);
      expect(json).not.toContain("claim_token");
      expect(json).not.toContain("output_summary");
    }
  });
});

describe("Configured thresholds & full-window SQL aggregation", () => {
  it("evaluates configured alert thresholds and marks truncated=false across all runs in window", async () => {
    const limitedApp = await createApp({
      config: testConfig({
        agentMonitorStaleMs: 30_000,
        runMetricsRowLimit: 3,
        runMetricsAlerts: {
          failureRateAbove: 0.2,
          queueWaitP95AboveMs: 2_000,
          queuedMaxAgeMs: 10_000,
          runningUnconfirmedAbove: 0,
        },
      }),
      pool,
      githubClient: noGithub,
    });
    await limitedApp.init();

    try {
      for (let i = 0; i < 4; i++) {
        const t = await createTask(orgAId, projAId);
        await insertTerminalRun({
          orgId: orgAId,
          taskId: t,
          workerId: workerAId,
          status: i === 0 ? "FAILED" : "SUCCEEDED",
          queuedOffsetSec: 120 + i,
          startedOffsetSec: 115 + i,
          finishedOffsetSec: 110 + i,
          errorCode: i === 0 ? "err_limit" : null,
        });
      }

      const res = await request(limitedApp.getHttpServer())
        .get("/metrics/runs")
        .set("Cookie", as("viewerA"))
        .expect(200);

      expect(res.body.truncated).toBe(false);
      expect(res.body.counts.SUCCEEDED).toBe(3);
      expect(res.body.counts.FAILED).toBe(1);
      expect(res.body.thresholds).toEqual({
        failure_rate_above: 0.2,
        queue_wait_p95_above_ms: 2_000,
        queued_max_age_ms: 10_000,
        running_unconfirmed_above: 0,
      });
      // Queue wait was 5_000 ms (> 2_000 ms) -> firing; no due queued runs -> no_data; running_unconfirmed = 0 -> ok
      const byRule = Object.fromEntries(
        res.body.alerts.map((a: { rule: string; state: string }) => [a.rule, a.state]),
      );
      expect(byRule.queue_wait_p95_above_ms).toBe("firing");
      expect(byRule.queued_max_age_ms).toBe("no_data");
      expect(byRule.running_unconfirmed_above).toBe("ok");
    } finally {
      await limitedApp.close();
    }
  });
});
