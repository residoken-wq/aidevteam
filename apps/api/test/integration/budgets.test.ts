import type { INestApplication } from "@nestjs/common";
import {
  createPool,
  grantRole,
  migrateUp,
  seed,
  setOrgBudget,
  setOrgTimezone,
  type Pool,
} from "@aidevteam/db";
import { MeResponseSchema, OrgBudgetsResponseSchema } from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { BudgetsService } from "../../src/budgets/budgets.service";
import { SESSION_COOKIE } from "../../src/cookies";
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

let orgAId: string;
let orgBId: string;
let acctA1Id: string;
let acctA2Id: string;
let acctB1Id: string;

async function sessionFor(githubUserId: number, activeOrgSlug?: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  let activeOrgId: string | null = null;
  if (activeOrgSlug) {
    const r = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
    activeOrgId = r.rows[0]?.id ?? null;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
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
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000003, 900000004, 900000005, 900000006]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      id,
      `test-user-${id}`,
    ]);
  }

  await pool.query("UPDATE orgs SET name = 'Alpha' WHERE slug = 'org-test-a'");
  await pool.query("UPDATE orgs SET name = 'Beta' WHERE slug = 'org-test-b'");

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  // Org A in Asia/Ho_Chi_Minh, Org B in UTC
  await setOrgTimezone(pool, "org-test-b", "UTC");

  // 900000001: org_admin in org-test-a ONLY
  // 900000002: viewer in org-test-a ONLY
  // 900000003: maintainer in BOTH org-test-a and org-test-b (multi-org)
  // 900000004: org_admin in org-test-b ONLY
  // 900000005: no role
  // 900000006: project_member in org-test-a ONLY
  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000003, "org-test-b", "viewer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");
  await grantRole(pool, 900000006, "org-test-a", "project_member");

  tokens.adminA = await sessionFor(900000001, "org-test-a");
  tokens.viewerA = await sessionFor(900000002, "org-test-a");
  tokens.multi = await sessionFor(900000003, "org-test-a");
  tokens.adminB = await sessionFor(900000004, "org-test-b");
  tokens.noRole = await sessionFor(900000005);
  tokens.pmA = await sessionFor(900000006, "org-test-a");

  await setOrgBudget(pool, {
    orgSlug: "org-test-a",
    provider: "anthropic",
    monthlyBudgetUsdMicros: 10_000_000n,
    githubUserId: 900000001,
  });
  await setOrgBudget(pool, {
    orgSlug: "org-test-a",
    provider: "openai",
    monthlyBudgetUsdMicros: 5_000_000n,
    githubUserId: 900000001,
  });
  await setOrgBudget(pool, {
    orgSlug: "org-test-b",
    provider: "anthropic",
    monthlyBudgetUsdMicros: 20_000_000n,
    githubUserId: 900000004,
  });

  acctA1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
       VALUES ($1, 'alpha-claude', 'Alpha Claude', 'anthropic', 'env:AIDEV_SECRET_ALPHA_BUDGET', 'approved', 5.0)
       RETURNING id`,
      [orgAId],
    )
  ).rows[0]!.id;

  acctA2Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
       VALUES ($1, 'alpha-claude-2', 'Alpha Claude Exceeded', 'anthropic', NULL, 'unverified', 2.0)
       RETURNING id`,
      [orgAId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
     VALUES ($1, 'alpha-claude-unbounded', 'Alpha Claude Unbounded', 'anthropic', NULL, 'approved', NULL)`,
    [orgAId],
  );

  acctB1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, monthly_budget_usd)
       VALUES ($1, 'beta-claude', 'Beta Claude', 'anthropic', 'env:AIDEV_SECRET_BETA_BUDGET', 'approved', 12.0)
       RETURNING id`,
      [orgBId],
    )
  ).rows[0]!.id;

  // Archived account in Org A must not appear
  await pool.query(
    `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status, monthly_budget_usd, archived_at)
     VALUES ($1, 'alpha-archived', 'Alpha Archived', 'anthropic', 'approved', 3.0, now())`,
    [orgAId],
  );

  app = await createApp({
    config: testConfig(),
    pool,
    githubClient: noGithub,
  });
  await app.init();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("GET /auth/me memberships & POST /auth/active-org (MO-15)", () => {
  it("returns memberships containing only the user's non-archived orgs with slug, name, roles", async () => {
    const resA = await api().get("/auth/me").set("Cookie", as("adminA")).expect(200);
    const parsedA = MeResponseSchema.parse(resA.body);
    expect(parsedA.memberships).toEqual([
      { slug: "org-test-a", name: "Alpha", roles: ["org_admin"] },
    ]);
    expect(JSON.stringify(resA.body)).not.toContain("org-test-b");
    expect(JSON.stringify(resA.body)).not.toContain("Beta");

    const resMulti = await api().get("/auth/me").set("Cookie", as("multi")).expect(200);
    const parsedMulti = MeResponseSchema.parse(resMulti.body);
    expect(parsedMulti.memberships).toEqual([
      { slug: "org-test-a", name: "Alpha", roles: ["maintainer"] },
      { slug: "org-test-b", name: "Beta", roles: ["viewer"] },
    ]);
  });

  it("rejects switching to an org the user is not a member of with 403 and records rbac.denied audit", async () => {
    const beforeDenied = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied' AND target_id = 'POST /auth/active-org'",
    );

    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ orgSlug: "org-test-b" })
      .expect(403);

    const afterDenied = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied' AND target_id = 'POST /auth/active-org'",
    );
    expect(afterDenied.rows[0]!.n).toBe(beforeDenied.rows[0]!.n + 1);

    // Active org for adminA remains org-test-a
    const meA = await api().get("/auth/me").set("Cookie", as("adminA")).expect(200);
    expect(meA.body.activeOrg.slug).toBe("org-test-a");
  });

  it("allows multi-org member to switch active org with audit and updates GET /budgets scope", async () => {
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", as("multi"))
      .send({ orgSlug: "org-test-b" })
      .expect(303);

    const meMulti = await api().get("/auth/me").set("Cookie", as("multi")).expect(200);
    expect(meMulti.body.activeOrg.slug).toBe("org-test-b");

    const budgetsMulti = await api().get("/budgets").set("Cookie", as("multi")).expect(200);
    expect(budgetsMulti.body.orgSlug).toBe("org-test-b");
    expect(budgetsMulti.body.accountBudgets.map((a: { slug: string }) => a.slug)).toEqual(["beta-claude"]);

    // Switch back to org-test-a
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", as("multi"))
      .send({ orgSlug: "org-test-a" })
      .expect(303);
  });
});

describe("GET /budgets RBAC, isolation, timezone, and thresholds (MO-15)", () => {
  it("enforces RBAC: 401 unauthenticated, 403 for noRole/project_member, 200 for viewer/maintainer/admin", async () => {
    await api().get("/budgets").expect(401);
    await api().get("/budgets").set("Cookie", as("noRole")).expect(403);
    await api().get("/budgets").set("Cookie", as("pmA")).expect(403);

    await api().get("/budgets").set("Cookie", as("viewerA")).expect(200);
    await api().get("/budgets").set("Cookie", as("multi")).expect(200);
    await api().get("/budgets").set("Cookie", as("adminA")).expect(200);
  });

  it("scopes budgets strictly to active org, ignores orgId in query, slices month by org timezone, and never exposes secrets", async () => {
    // The month comes from PostgreSQL now(), which fake timers do not change: pass a fixed instant instead.
    const service = app.get(BudgetsService);
    const getOrgBudgets = service.getOrgBudgets.bind(service);
    const clock = vi
      .spyOn(service, "getOrgBudgets")
      .mockImplementation((orgId) => getOrgBudgets(orgId, new Date("2026-12-10T12:00:00.000Z")));
    try {
      // Usage in Org A at 2026-11-30T17:30:00Z = 2026-12-01 00:30 VN (counts in Dec 2026 for Org A)
      await pool.query(
        `INSERT INTO provider_usage (
           org_id, provider, provider_account_id, model, purpose, status,
           reserved_usd_micros, cost_usd_micros, created_at, finished_at
         ) VALUES
           ($1, 'anthropic', $2, 'claude-opus-5-5', 'manager_plan', 'completed', 500000, 3500000, '2026-11-30T17:30:00.000Z', '2026-11-30T17:30:05.000Z'),
           ($1, 'anthropic', $2, 'claude-opus-5-5', 'coding_patch', 'reserved', 750000, NULL, '2026-12-05T10:00:00.000Z', NULL),
           ($1, 'anthropic', NULL, 'claude-opus-5-5', 'pr_review', 'completed', 1000000, 2000000, '2026-12-06T08:00:00.000Z', '2026-12-06T08:00:03.000Z'),
           ($1, 'anthropic', $3, 'claude-opus-5-5', 'coding_patch', 'completed', 1000000, 2200000, '2026-12-07T08:00:00.000Z', '2026-12-07T08:00:03.000Z'),
           -- Org A Nov row (23:30 Nov 30 VN) must NOT be counted in Dec
           ($1, 'anthropic', $2, 'claude-opus-5-5', 'manager_plan', 'completed', 900000, 900000, '2026-11-30T16:30:00.000Z', '2026-11-30T16:30:05.000Z'),
           -- Org B usage at 2026-11-30T17:30:00Z = Nov 30 UTC (must NOT count in Dec UTC) + Dec usage in Org B
           ($4, 'anthropic', $5, 'claude-opus-5-5', 'manager_plan', 'completed', 1000000, 9999000, '2026-11-30T17:30:00.000Z', '2026-11-30T17:30:05.000Z'),
           ($4, 'anthropic', $5, 'claude-opus-5-5', 'manager_plan', 'completed', 500000, 1000000, '2026-12-02T10:00:00.000Z', '2026-12-02T10:00:05.000Z')`,
        [orgAId, acctA1Id, acctA2Id, orgBId, acctB1Id],
      );

      // Pass orgId and org_id targeting Org B in query — MUST be ignored
      const resA = await api()
        .get(`/budgets?orgId=${orgBId}&org_id=${orgBId}`)
        .set("Cookie", as("adminA"))
        .expect(200);
      const parsedA = OrgBudgetsResponseSchema.parse(resA.body);

      expect(parsedA.orgSlug).toBe("org-test-a");
      expect(parsedA.timezone).toBe("Asia/Ho_Chi_Minh");
      expect(parsedA.month).toBe("2026-12");

      // Org A anthropic: used = 3.5 + 2.0 + 2.2 = 7.7M, reserved = 0.75M, total = 8.45M / 10M = 84.5% -> warning
      // Org A openai: configured $5.00, usage = 0 -> 0% -> ok
      expect(parsedA.orgBudgets).toEqual([
        expect.objectContaining({
          provider: "anthropic",
          limitUsdMicros: "10000000",
          usedUsdMicros: "7700000",
          reservedUsdMicros: "750000",
          totalUsdMicros: "8450000",
          remainingUsdMicros: "1550000",
          percentUsed: 84.5,
          alertLevel: "warning",
          source: "org_budget",
        }),
        expect.objectContaining({
          provider: "openai",
          limitUsdMicros: "5000000",
          usedUsdMicros: "0",
          reservedUsdMicros: "0",
          totalUsdMicros: "0",
          remainingUsdMicros: "5000000",
          percentUsed: 0,
          alertLevel: "ok",
          source: "org_budget",
        }),
      ]);

      // Account budgets:
      // alpha-claude = (3.5 + 0.75) / 5.0 = 4.25 / 5.0 = 85% -> warning
      // alpha-claude-2 = 2.2 / 2.0 = 110% -> exceeded
      // alpha-claude-unbounded = limit null -> unconfigured
      expect(parsedA.accountBudgets).toEqual([
        expect.objectContaining({
          slug: "alpha-claude",
          provider: "anthropic",
          limitUsdMicros: "5000000",
          usedUsdMicros: "3500000",
          reservedUsdMicros: "750000",
          totalUsdMicros: "4250000",
          remainingUsdMicros: "750000",
          percentUsed: 85,
          alertLevel: "warning",
        }),
        expect.objectContaining({
          slug: "alpha-claude-2",
          provider: "anthropic",
          limitUsdMicros: "2000000",
          usedUsdMicros: "2200000",
          reservedUsdMicros: "0",
          totalUsdMicros: "2200000",
          remainingUsdMicros: "0",
          percentUsed: 110,
          alertLevel: "exceeded",
        }),
        expect.objectContaining({
          slug: "alpha-claude-unbounded",
          provider: "anthropic",
          limitUsdMicros: null,
          usedUsdMicros: "0",
          reservedUsdMicros: "0",
          totalUsdMicros: "0",
          remainingUsdMicros: null,
          percentUsed: null,
          alertLevel: "unconfigured",
        }),
      ]);

      const serializedA = JSON.stringify(resA.body);
      expect(serializedA).not.toContain("beta-claude");
      expect(serializedA).not.toContain("Beta Claude");
      expect(serializedA).not.toContain("alpha-archived");
      expect(serializedA).not.toContain("AIDEV_SECRET");
      expect(serializedA).not.toContain("secret_ref");
      expect(serializedA).not.toContain("secretRef");

      // Org B (UTC): 2026-11-30T17:30Z was Nov in UTC, so Dec total is only 1,000,000
      const resB = await api().get("/budgets").set("Cookie", as("adminB")).expect(200);
      const parsedB = OrgBudgetsResponseSchema.parse(resB.body);
      expect(parsedB.orgSlug).toBe("org-test-b");
      expect(parsedB.timezone).toBe("UTC");
      expect(parsedB.orgBudgets).toEqual([
        expect.objectContaining({
          provider: "anthropic",
          limitUsdMicros: "20000000",
          usedUsdMicros: "1000000",
          reservedUsdMicros: "0",
          totalUsdMicros: "1000000",
          percentUsed: 5,
          alertLevel: "ok",
        }),
      ]);
      expect(JSON.stringify(resB.body)).not.toContain("alpha-claude");
    } finally {
      clock.mockRestore();
    }
  });
});
