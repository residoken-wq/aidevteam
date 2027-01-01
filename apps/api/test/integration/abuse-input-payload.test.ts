import type { INestApplication } from "@nestjs/common";
import { grantPlatformAdmin, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHmac, randomBytes } from "node:crypto";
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
const FAKE_SUPPORT_HMAC_SECRET = ["fake", "abuse", "support", "hmac", "secret", "01"].join("-");
const FAKE_SUPPORT_SECRET_REF = "env:AIDEV_SECRET_SUPPORT_ABUSE_STG";
const SAMPLE_TENANT_HASH = "a1".repeat(32);

function signAbuseIdentityToken(payload: Record<string, unknown>, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

let pool: Pool;
let app: INestApplication;
let adminToken = "";
let supportProductId = "";
let supportConversationToken = "";
let projectSlug = "";

beforeAll(async () => {
  process.env.AIDEV_SECRET_SUPPORT_ABUSE_STG = FAKE_SUPPORT_HMAC_SECRET;
  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantPlatformAdmin(pool, 900000001, "test");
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

  const envRes = await request(app.getHttpServer())
    .post(`/projects/${projectSlug}/support-product/environments`)
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({
      environment: "staging",
      allowed_origins: ["https://app.example.com"],
      identity_verification_secret_ref: FAKE_SUPPORT_SECRET_REF,
    })
    .expect(201);

  const now = Math.floor(Date.now() / 1000);
  const idToken = signAbuseIdentityToken(
    {
      v: 1,
      product: "abuse-support",
      env: "staging",
      sub: "usr_pseudo_abuse_01",
      tenant: SAMPLE_TENANT_HASH,
      iat: now - 10,
      exp: now + 300,
      nonce: `nonce_${randomBytes(12).toString("hex")}`,
    },
    FAKE_SUPPORT_HMAC_SECRET,
  );
  const hsRes = await request(app.getHttpServer())
    .post("/support/embed/handshake")
    .send({
      publishable_key_id: envRes.body.publishable_key_id,
      host_origin: "https://app.example.com",
      sdk_version: "1.0.0",
      identity_token: idToken,
    })
    .expect(200);
  supportConversationToken = hsRes.body.conversation_token;
});

afterAll(async () => {
  delete process.env.AIDEV_SECRET_SUPPORT_ABUSE_STG;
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

  it("FIX-02: rejects null bytes with 422 (or 400 on embed message) and never 500 across agent, org, planning, KB, support embed, and audit routes", async () => {
    const cases: Array<{ name: string; expectedStatus: number; promise: Promise<request.Response> }> = [
      {
        name: "POST /agents (AgentTitleSchema)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post("/agents")
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ slug: "null-agent", name: "Valid Agent", title: "Lead\u0000Engineer" }),
      },
      {
        name: "POST /platform/orgs (OrgNameSchema)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post("/platform/orgs")
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ slug: "null-org", name: "Org\u0000Name" }),
      },
      {
        name: "POST /projects/:slug/epics (title)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post(`/projects/${projectSlug}/epics`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ slug: "null-epic-1", title: "Epic\u0000Title" }),
      },
      {
        name: "POST /projects/:slug/epics (description)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post(`/projects/${projectSlug}/epics`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ slug: "null-epic-2", title: "Valid Epic", description: "Desc\u0000Body" }),
      },
      {
        name: "POST /support/products/:id/kb/documents (title)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post(`/support/products/${supportProductId}/kb/documents`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ doc_key: "kb-null-1", title: "KB\u0000Title", body_markdown: "Valid body" }),
      },
      {
        name: "POST /support/products/:id/kb/documents (body_markdown)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post(`/support/products/${supportProductId}/kb/documents`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(adminToken))
          .send({ doc_key: "kb-null-2", title: "Valid KB", body_markdown: "Body\u0000Markdown" }),
      },
      {
        name: "GET /support/products/:id/kb/search (q)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .get(`/support/products/${supportProductId}/kb/search?q=foo%00bar`)
          .set("Cookie", sessionCookieHeader(adminToken)),
      },
      {
        name: "POST /support/embed/messages (body)",
        expectedStatus: 400,
        promise: request(app.getHttpServer())
          .post("/support/embed/messages")
          .set("Authorization", `Bearer ${supportConversationToken}`)
          .send({ body: "Hello\u0000Support" }),
      },
      {
        name: "POST /support/embed/tickets (description)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${supportConversationToken}`)
          .send({ kind: "bug", title: "Valid Ticket", description: "Broken\u0000Flow" }),
      },
      {
        name: "POST /support/embed/tickets (evidence nested string)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${supportConversationToken}`)
          .send({
            kind: "bug",
            title: "Valid Ticket",
            description: "Valid description",
            evidence: { trace: ["ok", "bad\u0000value"] },
            evidence_consent: true,
          }),
      },
      {
        name: "GET /audit/search (target_type)",
        expectedStatus: 422,
        promise: request(app.getHttpServer())
          .get("/audit/search?target_type=epic%00x")
          .set("Cookie", sessionCookieHeader(adminToken)),
      },
    ];

    const results = await Promise.all(
      cases.map(async (c) => ({ name: c.name, expectedStatus: c.expectedStatus, res: await c.promise })),
    );
    for (const { name, expectedStatus, res } of results) {
      expect(res.status, name).toBe(expectedStatus);
      assertNoInfoLeak(res);
    }
  });

  it("P10-01C: GET /agents/:id/versions rejects null bytes, invalid pagination, extra query fields, SQLi/traversal with 4xx and no info leak", async () => {
    await request(app.getHttpServer())
      .post("/agents")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ slug: "ab-ver-agent", name: "Abuse Version Agent" })
      .expect(201);

    // Unauthenticated -> 401
    const unauth = await request(app.getHttpServer()).get("/agents/ab-ver-agent/versions");
    expect(unauth.status).toBe(401);
    assertNoInfoLeak(unauth);

    // Malformed :id (null byte, traversal, SQLi, non-existent UUID) -> 404
    for (const badId of [
      "foo%00bar",
      encodeURIComponent("../../etc/passwd"),
      encodeURIComponent("' OR '1'='1"),
      "00000000-0000-4000-8000-000000000099",
    ]) {
      const r = await request(app.getHttpServer())
        .get(`/agents/${badId}/versions`)
        .set("Cookie", sessionCookieHeader(adminToken));
      expect(r.status, `badId=${badId}`).toBe(404);
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      assertNoInfoLeak(r);
    }

    // Invalid pagination & unexpected query params -> 422
    for (const qs of [
      "limit=0",
      "limit=-1",
      "limit=101",
      "limit=abc",
      "offset=-1",
      "offset=100001",
      "limit=10%00",
      "org_id=00000000-0000-4000-8000-000000000001",
    ]) {
      const r = await request(app.getHttpServer())
        .get(`/agents/ab-ver-agent/versions?${qs}`)
        .set("Cookie", sessionCookieHeader(adminToken));
      expect(r.status, `qs=${qs}`).toBe(422);
      assertNoInfoLeak(r);
    }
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
