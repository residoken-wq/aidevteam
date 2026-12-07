import type { INestApplication } from "@nestjs/common";
import { grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap";
import {
  ABUSE_ORIGIN,
  assertNoInfoLeak,
  createAbuseTestPool,
  createSessionToken,
  noopGithubClient,
  sessionCookieHeader,
} from "../abuse-helpers";
import { testConfig } from "../helpers";

/**
 * P10-01A Group 3 (Malicious Inputs across >= 12 routes) & Group 4 (Size & Payload flooding).
 */
const PAYLOAD_MAX_MS = 2000;

let pool: Pool;
let app: INestApplication;
let adminToken = "";
let supportProductId = "";
let projectSlug = "";

beforeAll(async () => {
  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  app = await createApp({
    config: testConfig({
      supportGateway: {
        enabled: true,
        rateLimit: {
          windowSeconds: 60,
          handshakePerIp: 1000,
          handshakePerKey: 1000,
          messagePerIp: 1000,
          messagePerConversation: 1000,
        },
      },
    }),
    pool,
    githubClient: noopGithubClient,
  });
  await app.init();

  adminToken = await createSessionToken(pool, 900000001, "org-test-a");
  projectSlug = "abuse-input-proj";

  await request(app.getHttpServer())
    .post("/projects")
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ slug: projectSlug, name: "Abuse Input Project" })
    .expect(201);

  const spRes = await request(app.getHttpServer())
    .post(`/projects/${projectSlug}/support-product`)
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ product_slug: "abuse-support", display_name: "Abuse Support" })
    .expect(201);
  supportProductId = spRes.body.id;
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM rate_limit_hits");
});

const SQLI_PAYLOADS = [
  "' OR '1'='1",
  "\"; DROP TABLE nonexistent_sqli_tbl; --",
  "1 UNION SELECT token_hash FROM nonexistent_sessions_tbl--",
];

const TRAVERSAL_PAYLOADS = [
  "../../etc/passwd",
  "%2e%2e%2f%2e%2e%2fetc%2fpasswd",
  "..\\..\\windows\\win.ini",
];

const UNICODE_PAYLOADS = [
  "\u202eadmin\u202c",
  "zero\u200bwidth\u200djoin",
  "a\u0301\u0302\u0303\uD83D\uDD25",
];

const LONG_STRING = "x".repeat(4000);

describe("Group 3: Malicious inputs across >= 12 routes (4xx controlled, never 500, no info leak)", () => {
  it("handles SQLi, path traversal, strange Unicode, and overlong strings in path/query/body across 14 routes", async () => {
    const vectors = [...SQLI_PAYLOADS, ...TRAVERSAL_PAYLOADS, ...UNICODE_PAYLOADS, LONG_STRING];

    for (const v of vectors) {
      const enc = encodeURIComponent(v);
      const checks: Array<{ route: string; promise: Promise<request.Response> }> = [
        // 1. GET /projects/:slug
        {
          route: "GET /projects/:slug",
          promise: request(app.getHttpServer()).get(`/projects/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 2. GET /projects/:slug/tasks
        {
          route: "GET /projects/:slug/tasks",
          promise: request(app.getHttpServer())
            .get(`/projects/${projectSlug}/tasks?epic=${enc}&status=${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 3. GET /projects/:slug/tasks/:number
        {
          route: "GET /projects/:slug/tasks/:number",
          promise: request(app.getHttpServer())
            .get(`/projects/${projectSlug}/tasks/${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 4. GET /tasks/search
        {
          route: "GET /tasks/search",
          promise: request(app.getHttpServer())
            .get(`/tasks/search?q=${enc}&project=${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 5. GET /audit/events/:id
        {
          route: "GET /audit/events/:id",
          promise: request(app.getHttpServer()).get(`/audit/events/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 6. GET /audit/search
        {
          route: "GET /audit/search",
          promise: request(app.getHttpServer())
            .get(`/audit/search?action=${enc}&actor=${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 7. GET /runs/:id
        {
          route: "GET /runs/:id",
          promise: request(app.getHttpServer()).get(`/runs/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 8. GET /approvals/:id
        {
          route: "GET /approvals/:id",
          promise: request(app.getHttpServer()).get(`/approvals/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 9. GET /workers/:slug
        {
          route: "GET /workers/:slug",
          promise: request(app.getHttpServer()).get(`/workers/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 10. GET /agents/:slug
        {
          route: "GET /agents/:slug",
          promise: request(app.getHttpServer()).get(`/agents/${enc}`).set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 11. GET /provider-accounts/:slug
        {
          route: "GET /provider-accounts/:slug",
          promise: request(app.getHttpServer())
            .get(`/provider-accounts/${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 12. GET /support/products/:id/kb/search
        {
          route: "GET /support/products/:id/kb/search",
          promise: request(app.getHttpServer())
            .get(`/support/products/${supportProductId}/kb/search?q=${enc}&release_version=${enc}`)
            .set("Cookie", sessionCookieHeader(adminToken)),
        },
        // 13. GET /support/embed/frame-policy
        {
          route: "GET /support/embed/frame-policy",
          promise: request(app.getHttpServer()).get(`/support/embed/frame-policy?publishable_key_id=${enc}`),
        },
        // 14. POST /projects
        {
          route: "POST /projects",
          promise: request(app.getHttpServer())
            .post("/projects")
            .set("Origin", ABUSE_ORIGIN)
            .set("Cookie", sessionCookieHeader(adminToken))
            .send({ slug: v, name: v, description: v }),
        },
        // 15. POST /support/embed/handshake
        {
          route: "POST /support/embed/handshake",
          promise: request(app.getHttpServer())
            .post("/support/embed/handshake")
            .send({ publishable_key_id: v, identity_token: v, sdk_version: v }),
        },
      ];

      const responses = await Promise.all(checks.map(async (c) => ({ route: c.route, res: await c.promise })));
      for (const { route, res } of responses) {
        // Expect controlled 4xx (or 200 on search when Unicode/SQLi is safely parameterized as a literal string, e.g. /tasks/search?q=unicode)
        expect(res.status, `vector=${v.slice(0, 30)} route=${route}`).not.toBe(500);
        expect(res.status, `vector=${v.slice(0, 30)} route=${route}`).toBeLessThan(500);
        assertNoInfoLeak(res);
      }
    }
  });

  it("handles null bytes in validated path/query parameters cleanly with 4xx (never 500)", async () => {
    const nullPaths = [
      `/projects/${projectSlug}/tasks/1%00`,
      `/audit/events/1%00`,
      `/runs/00000000-0000-0000-0000-000000000000%00`,
      `/approvals/00000000-0000-0000-0000-000000000000%00`,
      `/workers/foo%00bar`,
      `/agents/foo%00bar`,
      `/provider-accounts/foo%00bar`,
      `/support/embed/frame-policy?publishable_key_id=pk_foo%00bar`,
    ];

    for (const path of nullPaths) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set("Cookie", sessionCookieHeader(adminToken));
      expect(res.status, `path=${path}`).toBeGreaterThanOrEqual(400);
      expect(res.status, `path=${path}`).toBeLessThan(500);
      assertNoInfoLeak(res);
    }
  });

  // Fixed in FIX-01 (F-01): verifyProjectScope validates projectSlug with SlugSchema before querying PostgreSQL -> 404 matching unknown slug
  it("FIX-01 (F-01): GET /projects/foo%00bar returns 404 matching unknown slug without hitting DB", async () => {
    const [res, unknownRes] = await Promise.all([
      request(app.getHttpServer()).get("/projects/foo%00bar").set("Cookie", sessionCookieHeader(adminToken)),
      request(app.getHttpServer())
        .get("/projects/nonexistent-project-slug")
        .set("Cookie", sessionCookieHeader(adminToken)),
    ]);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBe(unknownRes.status);
    expect(res.body).toEqual(unknownRes.body);
    assertNoInfoLeak(res);
  });

  // Fixed in FIX-01 (F-02): TaskSearchQuerySchema.q rejects \u0000 with 422 before PostgreSQL ILIKE
  it("FIX-01 (F-02): GET /tasks/search?q=foo%00bar returns 422 without hitting PostgreSQL", async () => {
    const res = await request(app.getHttpServer())
      .get("/tasks/search?q=foo%00bar")
      .set("Cookie", sessionCookieHeader(adminToken));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.status).toBe(422);
    assertNoInfoLeak(res);
  });

  // Fixed in FIX-01 (F-03): NameSchema / DescriptionSchema reject \u0000 with 422 before PostgreSQL INSERT
  it("FIX-01 (F-03): POST /projects with null byte in name or description returns 422 without hitting PostgreSQL", async () => {
    const resName = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ slug: "null-byte-proj", name: "proj\u0000name" });
    expect(resName.status).toBeGreaterThanOrEqual(400);
    expect(resName.status).toBeLessThan(500);
    expect(resName.status).toBe(422);
    assertNoInfoLeak(resName);

    const resDesc = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ slug: "null-byte-proj", name: "Valid Name", description: "desc\u0000text" });
    expect(resDesc.status).toBe(422);
    assertNoInfoLeak(resDesc);
  });

  it("rejects null byte in GET /audit/search?action=foo%00bar with 4xx without hitting PostgreSQL 22021 (P10-01A)", async () => {
    const res = await request(app.getHttpServer())
      .get("/audit/search?action=foo%00bar")
      .set("Cookie", sessionCookieHeader(adminToken));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    assertNoInfoLeak(res);
  });
});

describe("Group 4: Size limits, deeply nested JSON, and oversized arrays (no hang, bounded time)", () => {
  it(`rejects JSON bodies > 100 KiB with 413 within ${PAYLOAD_MAX_MS}ms across API endpoints`, async () => {
    const oversized = JSON.stringify({ slug: "big-proj", name: "a".repeat(150 * 1024) });
    const targets: Array<{ path: string; cookie?: string; origin?: string }> = [
      { path: "/projects", cookie: sessionCookieHeader(adminToken), origin: ABUSE_ORIGIN },
      { path: `/projects/${projectSlug}/tasks`, cookie: sessionCookieHeader(adminToken), origin: ABUSE_ORIGIN },
      { path: "/support/embed/handshake" },
    ];

    for (const t of targets) {
      const start = Date.now();
      let req = request(app.getHttpServer())
        .post(t.path)
        .set("Content-Type", "application/json")
        .send(oversized);
      if (t.origin) req = req.set("Origin", t.origin);
      if (t.cookie) req = req.set("Cookie", t.cookie);
      const res = await req;
      const elapsed = Date.now() - start;
      expect(res.status, `path=${t.path}`).toBe(413);
      expect(elapsed, `path=${t.path} took ${elapsed}ms`).toBeLessThan(PAYLOAD_MAX_MS);
      assertNoInfoLeak(res);
    }
  });

  it(`rejects deeply nested JSON (1500 levels) cleanly with 4xx within ${PAYLOAD_MAX_MS}ms (no stack overflow / 500)`, async () => {
    let nested = '{"a":1}';
    for (let i = 0; i < 1500; i++) {
      nested = `{"a":${nested}}`;
    }
    expect(Buffer.byteLength(nested, "utf8")).toBeLessThan(100 * 1024);

    const start = Date.now();
    const res1 = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .set("Content-Type", "application/json")
      .send(nested);
    expect(Date.now() - start).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res1.status).toBeGreaterThanOrEqual(400);
    expect(res1.status).toBeLessThan(500);
    assertNoInfoLeak(res1);

    const start2 = Date.now();
    const res2 = await request(app.getHttpServer())
      .post("/support/embed/handshake")
      .set("Content-Type", "application/json")
      .send(nested);
    expect(Date.now() - start2).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res2.status).toBeGreaterThanOrEqual(400);
    expect(res2.status).toBeLessThan(500);
    assertNoInfoLeak(res2);
  });

  it(`rejects huge JSON arrays (5,000 elements under 100 KiB limit) with 422 within ${PAYLOAD_MAX_MS}ms (no hang / 500)`, async () => {
    const bigArray = Array.from({ length: 5_000 }, () => "a");

    const start1 = Date.now();
    const res1 = await request(app.getHttpServer())
      .post(`/projects/${projectSlug}/tasks`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ title: "Array flood", requiredCapabilities: bigArray });
    expect(Date.now() - start1).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res1.status).toBe(422);
    assertNoInfoLeak(res1);

    const start2 = Date.now();
    const res2 = await request(app.getHttpServer())
      .post("/agents")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ slug: "flood-agent", name: "Flood Agent", capabilities: bigArray });
    expect(Date.now() - start2).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res2.status).toBe(422);
    assertNoInfoLeak(res2);

    const start3 = Date.now();
    const res3 = await request(app.getHttpServer())
      .post(`/projects/${projectSlug}/support-product/environments`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({
        environment: "staging",
        allowed_origins: Array.from({ length: 2000 }, (_, i) => `https://a${i}.example.com`),
        identity_verification_secret_ref: "env:AIDEV_SECRET_UNUSED",
      });
    expect(Date.now() - start3).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res3.status).toBe(422);
    assertNoInfoLeak(res3);
  });

  it(`handles oversized query strings (12 KiB) cleanly with 4xx within ${PAYLOAD_MAX_MS}ms`, async () => {
    const hugeQ = "a".repeat(12 * 1024);
    const start = Date.now();
    const res = await request(app.getHttpServer())
      .get(`/tasks/search?q=${hugeQ}`)
      .set("Cookie", sessionCookieHeader(adminToken));
    expect(Date.now() - start).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    assertNoInfoLeak(res);
  });
});
