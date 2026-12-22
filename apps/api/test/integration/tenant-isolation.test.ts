import { createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { reserveProviderBudget } from "../../src/providers/budget";
import { testConfig } from "../helpers";
import {
  BETA_ORG,
  createSessionCookie,
  SHARED_PROJECT_SLUG,
  setupTwoOrgFixtures,
  type TwoOrgFixtures,
} from "../two-org-fixtures";

const ORIGIN = "https://cc.example.com";
const WORKER_TOKEN = "wkr_FAKE_two_org_worker_token_0001";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

let pool: Pool;
let app: INestApplication;
let fixtures: TwoOrgFixtures;
let alphaCookie = "";
let betaCookie = "";
let betaRunId = "";

const api = () => request(app.getHttpServer());

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);

  fixtures = await setupTwoOrgFixtures(pool);
  alphaCookie = await createSessionCookie(pool, fixtures.alpha.userId, fixtures.alpha.orgId);
  betaCookie = await createSessionCookie(pool, fixtures.beta.userId, fixtures.beta.orgId);

  app = await createApp({
    config: testConfig({
      workerApi: {
        enabled: true,
        tokenSha256: [sha256(WORKER_TOKEN)],
        leaseMs: 120_000,
        heartbeatMs: 40_000,
        coding: {
          enabled: true,
          publishEnabled: false,
          appId: null,
          installationId: null,
          privateKeyFile: null,
        },
      },
    }),
    pool,
    githubClient: noGithub,
    workerRunDeps: null,
  });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("F-01: worker claim chéo org", () => {
  let claimRes: request.Response | null = null;

  it("setup: Beta dispatches run and Alpha runner claims it (proves cross-org bug)", async () => {
    const dispatchRes = await api()
      .post(`/projects/${fixtures.beta.projectSlug}/tasks/${fixtures.beta.taskNumber}/dispatch`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ workerSlug: fixtures.beta.workerSlug })
      .expect(201);
    betaRunId = dispatchRes.body.id as string;

    const regRes = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${WORKER_TOKEN}`)
      .send({ label: "alpha-runner-1", maxConcurrency: 1 })
      .expect(201);
    const instanceId = regRes.body.instanceId as string;

    claimRes = await api()
      .post(`/worker-api/v1/instances/${instanceId}/claim`)
      .set("Authorization", `Bearer ${WORKER_TOKEN}`)
      .expect(200);

    // MO-04: khi sửa xong, assertion này đổi thành run === null
    expect(claimRes.body.run.runId).toBe(betaRunId);
  });

  // FIXED BY MO-04: đổi it.fails → it
  // Depends on `claimRes` populated by the preceding setup test (vitest runs tests in a file sequentially).
  it.fails("Alpha runner must NOT claim a remote_coding run dispatched for Beta", () => {
    expect(claimRes?.body).toEqual({ run: null });
  });
});

describe("E04: ngân sách provider cô lập theo org", () => {
  let reservation: Awaited<ReturnType<typeof reserveProviderBudget>> | null = null;

  it("setup: Alpha usage near its org limit does NOT block Beta budget reservation", async () => {
    await pool.query(
      `INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros)
       VALUES ($1, 'anthropic', 10000000), ($2, 'anthropic', 10000000)
       ON CONFLICT (org_id, provider) DO UPDATE SET monthly_budget_usd_micros = EXCLUDED.monthly_budget_usd_micros`,
      [fixtures.alpha.orgId, fixtures.beta.orgId],
    );

    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, finished_at
       ) VALUES ($1, 'anthropic', 'claude-sonnet-4-20250514', 'manager_plan', 'completed', 9900000, 9900000, now())`,
      [fixtures.alpha.orgId],
    );

    reservation = await reserveProviderBudget(pool, {
      orgId: fixtures.beta.orgId,
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      purpose: "manager_plan",
      reserveUsdMicros: 500_000,
      monthlyBudgetUsd: 100,
    });

    expect(reservation.budgetExceeded).toBe(false);
    expect(reservation.usageId).not.toBeNull();
    const betaUsage = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM provider_usage WHERE org_id = $1",
      [fixtures.beta.orgId],
    );
    expect(betaUsage.rows[0]?.count).toBe(1);
  });

  // Depends on `reservation` populated by the preceding setup test (vitest runs tests in a file sequentially).
  it("Alpha near monthly budget limit must NOT block Beta from reserving provider budget", () => {
    expect(reservation?.budgetExceeded).toBe(false);
  });
});

describe("Đối chứng: session user Alpha không thấy dữ liệu Beta", () => {
  it("Alpha cannot list or get Beta's project, task, or run even with matching slugs", async () => {
    // Ensure Alpha has its own run and Beta has a run (reuse from F-01 if already created).
    const existingBetaRun = await pool.query<{ id: string }>(
      "SELECT id FROM agent_runs WHERE org_id = $1 LIMIT 1",
      [fixtures.beta.orgId],
    );
    if (existingBetaRun.rows[0]) {
      betaRunId = existingBetaRun.rows[0].id;
    } else {
      const dispatchBeta = await api()
        .post(`/projects/${fixtures.beta.projectSlug}/tasks/${fixtures.beta.taskNumber}/dispatch`)
        .set("Origin", ORIGIN)
        .set("Cookie", betaCookie)
        .send({ workerSlug: fixtures.beta.workerSlug })
        .expect(201);
      betaRunId = dispatchBeta.body.id as string;
    }

    const dispatchAlpha = await api()
      .post(`/projects/${fixtures.alpha.projectSlug}/tasks/${fixtures.alpha.taskNumber}/dispatch`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ workerSlug: fixtures.alpha.workerSlug })
      .expect(201);
    const alphaRunId = dispatchAlpha.body.id as string;

    // 1. Projects list & get by shared slug
    const projectsList = await api().get("/projects").set("Cookie", alphaCookie).expect(200);
    expect(projectsList.body.items).toHaveLength(1);
    expect(projectsList.body.items[0].name).toBe("Project Alpha Test Org");
    expect(JSON.stringify(projectsList.body)).not.toContain("Beta Test Org");

    const projectGet = await api()
      .get(`/projects/${SHARED_PROJECT_SLUG}`)
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(projectGet.body.name).toBe("Project Alpha Test Org");

    // 2. Tasks list, get, & search
    const tasksList = await api()
      .get(`/projects/${SHARED_PROJECT_SLUG}/tasks`)
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(tasksList.body.items.map((t: { number: number }) => t.number)).toEqual([
      fixtures.alpha.taskNumber,
    ]);
    expect(JSON.stringify(tasksList.body)).not.toContain("Beta fake task");

    await api()
      .get(`/projects/${SHARED_PROJECT_SLUG}/tasks/${fixtures.beta.taskNumber}`)
      .set("Cookie", alphaCookie)
      .expect(404);

    const taskSearch = await api()
      .get("/tasks/search")
      .query({ q: "Beta fake task" })
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(taskSearch.body.items).toEqual([]);

    // 3. Runs list & get
    const runsList = await api()
      .get("/runs")
      .query({ project: SHARED_PROJECT_SLUG, limit: "100" })
      .set("Cookie", alphaCookie)
      .expect(200);
    const runIds = runsList.body.items.map((r: { id: string }) => r.id);
    expect(runIds).toContain(alphaRunId);
    expect(runIds).not.toContain(betaRunId);

    await api().get(`/runs/${betaRunId}`).set("Cookie", alphaCookie).expect(404);
    await api()
      .get(`/projects/${SHARED_PROJECT_SLUG}/tasks/${fixtures.beta.taskNumber}/runs`)
      .set("Cookie", alphaCookie)
      .expect(404);

    // 4. Switching active org to Beta is forbidden
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ orgSlug: BETA_ORG.slug })
      .expect(403);
  });
});
