import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import {
  USAGE_COST_BASIS,
  USAGE_INVOICE_STATUS,
  USAGE_TIMEZONE,
  UsageAnalyticsResponseSchema,
} from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { RbacService } from "../../src/rbac/rbac.service";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let app: INestApplication;
let budgetedApp: INestApplication;
const tokens: Record<string, string> = {};

let orgAId: string;
let orgBId: string;
let dashboardOnlyUserId: string;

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

  for (const id of [900000003, 900000004, 900000005, 900000006, 900000007]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      id,
      `test-user-${id}`,
    ]);
  }

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  dashboardOnlyUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000007")
  ).rows[0]!.id;

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");
  await grantRole(pool, 900000006, "org-test-a", "project_member");
  await grantRole(pool, 900000007, "org-test-a", "viewer");

  tokens.adminA = await sessionFor(900000001, "org-test-a");
  tokens.viewerA = await sessionFor(900000002, "org-test-a");
  tokens.maintA = await sessionFor(900000003, "org-test-a");
  tokens.maintB = await sessionFor(900000004, "org-test-b");
  tokens.noRole = await sessionFor(900000005);
  tokens.projectMemberA = await sessionFor(900000006, "org-test-a");
  tokens.dashboardOnlyA = await sessionFor(900000007, "org-test-a");

  app = await createApp({
    config: testConfig(),
    pool,
    githubClient: noGithub,
  });
  await app.init();

  budgetedApp = await createApp({
    config: testConfig({
      claudeManager: {
        enabled: false,
        apiKey: null,
        monthlyBudgetUsd: 25,
      },
    }),
    pool,
    githubClient: noGithub,
  });
  await budgetedApp.init();

  // Seed provider_usage rows for org-test-a and org-test-b
  // 1) org-test-a boundary row in 2026-12 (00:30 Dec 01 VN time)
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, request_id, created_at, finished_at
     ) VALUES (
       $1, 'anthropic', 'test-model-a', 'manager_plan', 'completed', 5000, 12000,
       1000, 250, 100, 25, 'TEST-REQUEST-ID-MARKER', '2026-11-30T17:30:00Z', '2026-11-30T17:30:02Z'
     )`,
    [orgAId],
  );

  // 2) org-test-a failed row missing tokens in 2026-12
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, request_id, created_at, finished_at
     ) VALUES (
       $1, 'anthropic', 'test-model-a', 'coding_patch', 'failed', 8000, 3000,
       NULL, NULL, NULL, NULL, 'TEST-REQUEST-ID-MARKER', '2026-12-05T10:00:00Z', '2026-12-05T10:00:03Z'
     )`,
    [orgAId],
  );

  // 3) org-test-a open reserved row in 2026-12
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, created_at
     ) VALUES (
       $1, 'anthropic', 'test-model-a', 'pr_review', 'reserved', 4500, '2026-12-06T02:00:00Z'
     )`,
    [orgAId],
  );

  // 4) org-test-a boundary row in 2026-11 (23:30 Nov 30 VN time) - must NOT appear in 2026-12
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, request_id, created_at, finished_at
     ) VALUES (
       $1, 'anthropic', 'test-model-a', 'manager_review', 'completed', 9000, 99000,
       4000, 500, 0, 0, 'TEST-REQUEST-ID-MARKER', '2026-11-30T16:30:00Z', '2026-11-30T16:30:05Z'
     )`,
    [orgAId],
  );

  // 5) org-test-b usage in 2026-12 - must NEVER leak into org-test-a
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, request_id, created_at, finished_at
     ) VALUES (
       $1, 'anthropic', 'test-model-b', 'manager_plan', 'completed', 100000, 777000,
       50000, 9000, 1000, 500, 'TEST-REQUEST-ID-MARKER', '2026-12-03T09:00:00Z', '2026-12-03T09:00:04Z'
     )`,
    [orgBId],
  );
});

afterAll(async () => {
  vi.restoreAllMocks();
  await budgetedApp?.close();
  await app?.close();
  await pool?.end();
});

describe("RBAC and Auth (P7-03)", () => {
  it("returns 401 when unauthenticated", async () => {
    await api().get("/usage").expect(401);
  });

  it("returns 403 for user without role and project_member lacking provider_account:read", async () => {
    await api().get("/usage").set("Cookie", as("noRole")).expect(403);
    await api().get("/usage").set("Cookie", as("projectMemberA")).expect(403);
  });

  it("returns 403 for user who has dashboard:read but lacks provider_account:read", async () => {
    const rbacService = app.get(RbacService);
    const originalResolveOrg = rbacService.resolveOrg.bind(rbacService);
    const membershipsSpy = vi.spyOn(rbacService, "memberships").mockImplementation(async (userId) => {
      const list = await RbacService.prototype.memberships.call(rbacService, userId);
      return list;
    });
    const resolveSpy = vi.spyOn(rbacService, "resolveOrg").mockImplementation((memberships, activeOrgId) => {
      const ctx = originalResolveOrg(memberships, activeOrgId);
      if (!ctx) return null;
      // Only downgrade when caller has active viewer role for our test probe by checking current request via call count?
      // Better: check if memberships came from dashboardOnlyUserId via spy on memberships!
      return ctx;
    });
    membershipsSpy.mockRestore();
    resolveSpy.mockRestore();

    // Clean deterministic spy: tag membership for dashboardOnlyUserId
    vi.spyOn(rbacService, "memberships").mockImplementation(async (userId) => {
      const res = await RbacService.prototype.memberships.call(rbacService, userId);
      if (userId === dashboardOnlyUserId) {
        return res.map((m) => ({ ...m, roles: ["dashboard_only_probe"] }));
      }
      return res;
    });
    vi.spyOn(rbacService, "resolveOrg").mockImplementation((memberships, activeOrgId) => {
      if (memberships.some((m) => m.roles.includes("dashboard_only_probe"))) {
        const active = activeOrgId ? memberships.find((m) => m.orgId === activeOrgId) : memberships[0];
        if (!active) return null;
        return {
          orgId: active.orgId,
          orgSlug: active.orgSlug,
          timezone: active.timezone,
          roles: ["dashboard_only_probe"],
          permissions: new Set(["dashboard:read"]),
        };
      }
      return originalResolveOrg(memberships, activeOrgId);
    });

    try {
      // Confirm caller CAN access /dashboard
      await api().get("/dashboard").set("Cookie", as("dashboardOnlyA")).expect(200);
      // Confirm caller CANNOT access /usage (needs provider_account:read)
      await api().get("/usage").set("Cookie", as("dashboardOnlyA")).expect(403);

      const denied = await pool.query<{ metadata: { reason?: string; permission?: string } }>(
        "SELECT metadata FROM audit_events WHERE action = 'rbac.denied' AND actor_user_id = $1 ORDER BY id DESC LIMIT 1",
        [dashboardOnlyUserId],
      );
      expect(denied.rows[0]?.metadata).toEqual({
        reason: "missing_permission",
        permission: "provider_account:read",
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("allows viewer, maintainer, and org_admin with provider_account:read", async () => {
    await api().get("/usage").set("Cookie", as("viewerA")).expect(200);
    await api().get("/usage").set("Cookie", as("maintA")).expect(200);
    await api().get("/usage").set("Cookie", as("adminA")).expect(200);
  });
});

describe("Query validation (P7-03)", () => {
  it("returns 400 for month=2026-13, malformed month, out-of-range months, and extra query keys", async () => {
    await api().get("/usage?month=2026-13").set("Cookie", as("viewerA")).expect(400);
    await api().get("/usage?month=2026-00").set("Cookie", as("viewerA")).expect(400);
    await api().get("/usage?month=invalid").set("Cookie", as("viewerA")).expect(400);
    await api().get("/usage?month=2020-01").set("Cookie", as("viewerA")).expect(400);
    await api().get("/usage?month=2099-01").set("Cookie", as("viewerA")).expect(400);
    await api().get(`/usage?month=2026-12&org_id=${orgBId}`).set("Cookie", as("viewerA")).expect(400);
  });
});

describe("Cross-org isolation, Asia/Ho_Chi_Minh month slicing, and invoice separation (P7-03)", () => {
  it("isolates org A from org B, applies Asia/Ho_Chi_Minh boundaries, and never exposes request_id", async () => {
    const resA = await api().get("/usage?month=2026-12").set("Cookie", as("viewerA")).expect(200);
    const parsedA = UsageAnalyticsResponseSchema.parse(resA.body);

    expect(parsedA.basis).toBe(USAGE_COST_BASIS);
    expect(parsedA.invoice.status).toBe(USAGE_INVOICE_STATUS);
    expect(parsedA.invoice).not.toHaveProperty("amount");
    expect(parsedA.timezone).toBe(USAGE_TIMEZONE);
    expect(parsedA.month).toBe("2026-12");
    expect(parsedA.range_utc).toEqual({
      from: "2026-11-30T17:00:00.000Z",
      to: "2026-12-31T17:00:00.000Z",
    });

    // Org A Dec totals: completed (12000) + failed (3000) = 15000; reserved open = 4500
    expect(parsedA.totals).toEqual({
      requests: { total: 3, reserved: 1, completed: 1, failed: 1 },
      tokens: {
        input_tokens: 1000,
        output_tokens: 250,
        cache_read_tokens: 100,
        cache_write_tokens: 25,
        rows_missing_tokens: 2,
      },
      estimated_cost_usd_micros: "15000",
      reserved_open_usd_micros: "4500",
    });

    // Org B's test-model-b and 777000 cost must NOT appear in Org A
    expect(parsedA.by_model.map((m) => m.model)).toEqual(["test-model-a"]);
    expect(parsedA.daily).toEqual([
      {
        date: "2026-12-01",
        requests: { total: 1, reserved: 0, completed: 1, failed: 0 },
        estimated_cost_usd_micros: "12000",
      },
      {
        date: "2026-12-05",
        requests: { total: 1, reserved: 0, completed: 0, failed: 1 },
        estimated_cost_usd_micros: "3000",
      },
      {
        date: "2026-12-06",
        requests: { total: 1, reserved: 1, completed: 0, failed: 0 },
        estimated_cost_usd_micros: "0",
      },
    ]);

    expect(parsedA.budget).toEqual({
      monthly_usd: null,
      scope: "all_orgs",
      used_estimated_usd_micros: "15000",
      reserved_open_usd_micros: "4500",
      remaining_usd_micros: null,
    });

    // request_id must NEVER appear in response
    const serialized = JSON.stringify(resA.body);
    expect(serialized).not.toContain("TEST-REQUEST-ID-MARKER");
    expect(serialized).not.toContain("request_id");

    // Boundary check: Nov 30 16:30 UTC (23:30 VN) must be in 2026-11, not 2026-12
    const resNovA = await api().get("/usage?month=2026-11").set("Cookie", as("viewerA")).expect(200);
    expect(resNovA.body.totals.requests.total).toBe(1);
    expect(resNovA.body.totals.estimated_cost_usd_micros).toBe("99000");
    expect(resNovA.body.daily).toEqual([
      {
        date: "2026-11-30",
        requests: { total: 1, reserved: 0, completed: 1, failed: 0 },
        estimated_cost_usd_micros: "99000",
      },
    ]);

    // Org B sees only Org B
    const resB = await api().get("/usage?month=2026-12").set("Cookie", as("maintB")).expect(200);
    expect(resB.body.totals.estimated_cost_usd_micros).toBe("777000");
    expect(resB.body.by_model.map((m: { model: string }) => m.model)).toEqual(["test-model-b"]);
  });

  it("reports the shared cap but never a per-org remaining amount when the cap is configured", async () => {
    const res = await request(budgetedApp.getHttpServer())
      .get("/usage?month=2026-12")
      .set("Cookie", as("viewerA"))
      .expect(200);

    // The cap is enforced on all orgs' spend together; one org's share must not yield a remaining amount.
    expect(res.body.budget).toEqual({
      monthly_usd: 25,
      scope: "all_orgs",
      used_estimated_usd_micros: "15000",
      reserved_open_usd_micros: "4500",
      remaining_usd_micros: null,
    });
  });
});
