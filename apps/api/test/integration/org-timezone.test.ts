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
import {
  MeResponseSchema,
  ReleaseCalendarResponseSchema,
  UsageAnalyticsResponseSchema,
} from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { NotificationRulesService } from "../../src/notifications/rules/notification-rules.service";
import { reserveProviderBudget } from "../../src/providers/budget";
import { testConfig } from "../helpers";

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

async function sessionFor(githubUserId: number, activeOrgSlug: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const r = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), r.rows[0]!.id],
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

  for (const id of [900000004]) {
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
      [id],
    );
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");

  // Org A stays Asia/Ho_Chi_Minh; Org B switches to UTC
  await setOrgTimezone(pool, "org-test-b", "UTC");

  tokens.adminA = await sessionFor(900000001, "org-test-a");
  tokens.adminB = await sessionFor(900000004, "org-test-b");

  app = await createApp({ config: testConfig(), pool, githubClient: noGithub });
  await app.init();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("Per-org timezone isolation across usage, budget, release calendar, and notifications (MO-09)", () => {
  it("slices usage analytics month and daily date by each org's timezone", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    try {
      // 2026-11-30T17:30:00Z = 2026-12-01 00:30 Asia/Ho_Chi_Minh (Dec) = 2026-11-30 17:30 UTC (Nov)
      for (const orgId of [orgAId, orgBId]) {
        await pool.query(
          `INSERT INTO provider_usage (
             org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
             input_tokens, output_tokens, created_at, finished_at
           ) VALUES (
             $1, 'anthropic', 'claude-sonnet-4-5', 'manager_plan', 'completed',
             1000, 1000, 100, 50, '2026-11-30T17:30:00.000Z', '2026-11-30T17:30:05.000Z'
           )`,
          [orgId],
        );
      }

      const resADec = await api().get("/usage?month=2026-12").set("Cookie", as("adminA")).expect(200);
      const parsedADec = UsageAnalyticsResponseSchema.parse(resADec.body);
      expect(parsedADec.timezone).toBe("Asia/Ho_Chi_Minh");
      expect(parsedADec.totals.requests.total).toBe(1);
      expect(parsedADec.daily.map((d) => d.date)).toEqual(["2026-12-01"]);

      const resBDec = await api().get("/usage?month=2026-12").set("Cookie", as("adminB")).expect(200);
      const parsedBDec = UsageAnalyticsResponseSchema.parse(resBDec.body);
      expect(parsedBDec.timezone).toBe("UTC");
      expect(parsedBDec.totals.requests.total).toBe(0);

      const resBNov = await api().get("/usage?month=2026-11").set("Cookie", as("adminB")).expect(200);
      const parsedBNov = UsageAnalyticsResponseSchema.parse(resBNov.body);
      expect(parsedBNov.timezone).toBe("UTC");
      expect(parsedBNov.totals.requests.total).toBe(1);
      expect(parsedBNov.daily.map((d) => d.date)).toEqual(["2026-11-30"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("slices release calendar month and day buckets by each org's timezone", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    try {
      const projA = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'tz-cal-a', 'TZ Cal A') RETURNING id",
          [orgAId],
        )
      ).rows[0]!.id;
      const projB = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'tz-cal-b', 'TZ Cal B') RETURNING id",
          [orgBId],
        )
      ).rows[0]!.id;

      await pool.query(
        `INSERT INTO release_manifests (
           org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
         ) VALUES
           ($1, $2, $3, $4, '1.0.0', 'release_train', '{}', 900000001, '2026-11-30T17:30:00.000Z'),
           ($5, $6, $7, $8, '1.0.0', 'release_train', '{}', 900000004, '2026-11-30T17:30:00.000Z')`,
        [
          orgAId,
          projA,
          `sha256:${"a".repeat(64)}`,
          "a".repeat(40),
          orgBId,
          projB,
          `sha256:${"b".repeat(64)}`,
          "b".repeat(40),
        ],
      );

      const calADec = await api().get("/releases/calendar?month=2026-12").set("Cookie", as("adminA")).expect(200);
      const parsedADec = ReleaseCalendarResponseSchema.parse(calADec.body);
      expect(parsedADec.timezone).toBe("Asia/Ho_Chi_Minh");
      expect(parsedADec.days.map((d) => d.date)).toEqual(["2026-12-01"]);

      const calBDec = await api().get("/releases/calendar?month=2026-12").set("Cookie", as("adminB")).expect(200);
      const parsedBDec = ReleaseCalendarResponseSchema.parse(calBDec.body);
      expect(parsedBDec.timezone).toBe("UTC");
      expect(parsedBDec.days).toHaveLength(0);

      const calBNov = await api().get("/releases/calendar?month=2026-11").set("Cookie", as("adminB")).expect(200);
      const parsedBNov = ReleaseCalendarResponseSchema.parse(calBNov.body);
      expect(parsedBNov.timezone).toBe("UTC");
      expect(parsedBNov.days.map((d) => d.date)).toEqual(["2026-11-30"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("inherits org timezone in setOrgBudget and enforces monthly budget boundaries per org", async () => {
    // setOrgBudget without explicit timezone inherits orgs.timezone
    const budgetA = await setOrgBudget(pool, {
      orgSlug: "org-test-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n,
      githubUserId: 900000001,
    });
    const budgetB = await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 1_000_000n,
      githubUserId: 900000004,
    });
    expect(budgetA.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(budgetB.timezone).toBe("UTC");

    // Usage at 2026-11-30T17:30:00Z ($0.80) is in Dec for Org A (VN), but in Nov for Org B (UTC)
    for (const orgId of [orgAId, orgBId]) {
      await pool.query(
        `INSERT INTO provider_usage (
           org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros, created_at, finished_at
         ) VALUES ($1, 'anthropic', 'claude-sonnet-4-5', 'manager_plan', 'completed', 800000, 800000, '2026-11-30T17:30:00.000Z', '2026-11-30T17:30:05.000Z')`,
        [orgId],
      );
    }

    const nowDec = new Date("2026-12-01T01:00:00.000Z");
    const resA = await reserveProviderBudget(pool, {
      orgId: orgAId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 100,
      now: nowDec,
    });
    expect(resA.budgetExceeded).toBe(true);
    expect(resA.reason).toBe("org_budget_exceeded");

    const resB = await reserveProviderBudget(pool, {
      orgId: orgBId,
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      purpose: "manager_plan",
      reserveUsdMicros: 300_000,
      monthlyBudgetUsd: 100,
      now: nowDec,
    });
    expect(resB.budgetExceeded).toBe(false);
  });

  it("evaluates daily digest dates and dedupe keys using each org's timezone", async () => {
    const errors: string[] = [];
    const svc = new NotificationRulesService(pool, {
      thresholds: {
        failureRateAbove: 0.2,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: null,
        runningUnconfirmedAbove: null,
      },
      digestTimeLocal: "00:00",
      logError: (msg) => errors.push(msg),
    });

    // 2026-12-01T17:00:00Z = 2026-12-02 00:00 Asia/Ho_Chi_Minh, 2026-12-01 17:00 UTC
    const summary = await svc.evaluateAll(new Date("2026-12-01T17:00:00.000Z"));
    expect(errors).toEqual([]);
    expect(summary.digestsEnqueued).toBe(2);

    const outbox = await pool.query<{
      org_id: string;
      dedupe_key: string;
      payload: { date: string; timezone?: string };
    }>(
      `SELECT org_id, dedupe_key, payload
         FROM notification_outbox
        WHERE event_kind = 'daily_digest'
        ORDER BY dedupe_key`,
    );

    const rowA = outbox.rows.find((r) => r.org_id === orgAId);
    const rowB = outbox.rows.find((r) => r.org_id === orgBId);
    expect(rowA).toMatchObject({
      dedupe_key: `digest:${orgAId}:2026-12-02`,
      payload: { date: "2026-12-02", timezone: "Asia/Ho_Chi_Minh" },
    });
    expect(rowB).toMatchObject({
      dedupe_key: `digest:${orgBId}:2026-12-01`,
      payload: { date: "2026-12-01", timezone: "UTC" },
    });
  });

  it("returns activeOrg.timezone from DB on GET /auth/me without leaking other org timezones or accepting request overrides (MO-09B)", async () => {
    const meA = await api()
      .get("/auth/me?timezone=America/New_York&org=org-test-b")
      .set("X-Org-Id", orgBId)
      .set("Cookie", as("adminA"))
      .expect(200);
    const parsedA = MeResponseSchema.parse(meA.body);
    expect(parsedA.activeOrg?.slug).toBe("org-test-a");
    expect(parsedA.activeOrg?.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(JSON.stringify(parsedA)).not.toContain("org-test-b");

    const meB = await api()
      .get("/auth/me?timezone=Asia/Tokyo")
      .set("Cookie", as("adminB"))
      .expect(200);
    const parsedB = MeResponseSchema.parse(meB.body);
    expect(parsedB.activeOrg?.slug).toBe("org-test-b");
    expect(parsedB.activeOrg?.timezone).toBe("UTC");
    expect(JSON.stringify(parsedB)).not.toContain("Asia/Ho_Chi_Minh");

    // Multi-org user: orgs list does not expose other orgs' timezones; only activeOrg has timezone
    await grantRole(pool, 900000001, "org-test-b", "viewer");
    const multiA = await api().get("/auth/me").set("Cookie", as("adminA")).expect(200);
    const parsedMultiA = MeResponseSchema.parse(multiA.body);
    expect(parsedMultiA.activeOrg?.slug).toBe("org-test-a");
    expect(parsedMultiA.activeOrg?.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(parsedMultiA.orgs.map((o) => Object.keys(o).sort())).toEqual([
      ["roles", "slug"],
      ["roles", "slug"],
    ]);
  });
});
