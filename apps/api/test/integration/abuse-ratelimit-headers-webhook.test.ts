import { Controller, Get, type INestApplication } from "@nestjs/common";
import { grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap";
import { Public } from "../../src/rbac/decorators";
import { resolveSupportSecret } from "../../src/support/secret-resolver";
import {
  ABUSE_ORIGIN,
  assertNoInfoLeak,
  createAbuseTestPool,
  createSessionToken,
  noopGithubClient,
  sessionCookieHeader,
} from "../abuse-helpers";
import { testConfig } from "../helpers";

// Fake GitHub-style tokens assembled at runtime so secret scanners do not flag the fixtures (P10-01A).
const FAKE_GH_TOKEN_1 = ["ghp", "123456789012345678901234567890123456"].join("_");
const FAKE_GH_TOKEN_2 = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");

/**
 * P10-01A Groups 5 (Rate limit), 6 (API Security headers), 7 (Info leak), and 8 (Webhook gaps).
 */
const FAKE_WEBHOOK_SECRET = "fake-abuse-webhook-secret-at-least-32-chars";
const FAKE_SUPPORT_SECRET = "fake-abuse-support-secret-at-least-32-chars";
const FAKE_SUPPORT_ENV = "AIDEV_SECRET_SUPPORT_ABUSE_TEST_STG";

function signWebhook(raw: Buffer | string, secret = FAKE_WEBHOOK_SECRET): string {
  const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  return `sha256=${createHmac("sha256", secret).update(buf).digest("hex")}`;
}

@Public()
@Controller("__abuse_probe")
class AbuseProbeController {
  @Get("pg-like-boom")
  boom(): never {
    throw new Error(
      `relation "audit_events" error at postgres://app:Sup3rS3cretAbusePw@db.internal:5432/prod ${FAKE_GH_TOKEN_2}`,
    );
  }
}

let pool: Pool;
let app: INestApplication;
let adminToken = "";
let publishableKey = "";
let supportBearer = "";

beforeAll(async () => {
  process.env[FAKE_SUPPORT_ENV] = FAKE_SUPPORT_SECRET;

  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     SELECT id, 900001001, slug, 900000001 FROM orgs WHERE slug = 'org-test-a'`,
  );
  app = await createApp({
    config: testConfig({
      githubWebhook: { enabled: true, secret: FAKE_WEBHOOK_SECRET, appId: null },
      supportGateway: {
        enabled: true,
        rateLimit: {
          windowSeconds: 60,
          handshakePerIp: 4,
          handshakePerKey: 100,
          messagePerIp: 4,
          messagePerConversation: 100,
        },
      },
    }),
    pool,
    githubClient: noopGithubClient,
    extraControllers: [AbuseProbeController],
    supportSecretResolver: (ref) => resolveSupportSecret(ref),
  });
  await app.init();

  adminToken = await createSessionToken(pool, 900000001, "org-test-a");

  await request(app.getHttpServer())
    .post("/projects")
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ slug: "abuse-rl-proj", name: "Abuse RL Project" })
    .expect(201);

  await request(app.getHttpServer())
    .post("/projects/abuse-rl-proj/support-product")
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ product_slug: "abuse-rl-prod", display_name: "Abuse RL Support" })
    .expect(201);

  const envRes = await request(app.getHttpServer())
    .post("/projects/abuse-rl-proj/support-product/environments")
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({
      environment: "staging",
      allowed_origins: ["https://app.example.com"],
      identity_verification_secret_ref: `env:${FAKE_SUPPORT_ENV}`,
    })
    .expect(201);
  publishableKey = envRes.body.publishable_key_id;

  const hsRes = await request(app.getHttpServer())
    .post("/support/embed/handshake")
    .send({
      publishable_key_id: publishableKey,
      host_origin: "https://app.example.com",
      sdk_version: "1.0.0",
    })
    .expect(200);
  supportBearer = hsRes.body.conversation_token;
});

afterAll(async () => {
  delete process.env[FAKE_SUPPORT_ENV];
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM rate_limit_hits");
  await pool.query("DELETE FROM github_webhook_deliveries");
});

describe("Group 5: Rate limiting abuse & proxy header spoofing", () => {
  it("rate limits GET /support/embed/messages per IP (429 + Retry-After, no audit spam)", async () => {
    const beforeAudit = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events")).rows[0]!.n;

    for (let i = 0; i < 4; i++) {
      await request(app.getHttpServer())
        .get("/support/embed/messages")
        .set("Authorization", `Bearer ${supportBearer}`)
        .set("X-Forwarded-For", `198.51.100.${i}`)
        .set("X-Real-IP", `198.51.100.${i}`)
        .expect(200);
    }

    const res429 = await request(app.getHttpServer())
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${supportBearer}`)
      .set("X-Forwarded-For", "198.51.100.250")
      .set("X-Real-IP", "198.51.100.250")
      .expect(429);

    expect(Number(res429.headers["retry-after"])).toBeGreaterThan(0);
    expect(res429.body.message).toBe("rate_limited");
    assertNoInfoLeak(res429, [FAKE_SUPPORT_SECRET]);

    const afterAudit = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events")).rows[0]!.n;
    expect(afterAudit).toBe(beforeAudit);
  });

  it("ignores multi-hop X-Forwarded-For, X-Real-IP, and Forwarded headers on login rate limit when trustedProxies is empty", async () => {
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .get("/auth/github/login")
        .set("X-Forwarded-For", `203.0.113.${i}, 10.0.0.${i}`)
        .set("X-Real-IP", `203.0.113.${i}`)
        .set("Forwarded", `for=203.0.113.${i}`)
        .expect(302);
    }

    const res429 = await request(app.getHttpServer())
      .get("/auth/github/login")
      .set("X-Forwarded-For", "203.0.113.200, 10.0.0.200")
      .set("X-Real-IP", "203.0.113.200")
      .set("Forwarded", "for=203.0.113.200")
      .expect(429);

    expect(Number(res429.headers["retry-after"])).toBeGreaterThan(0);
    assertNoInfoLeak(res429);

    // Audit entry for auth.rate_limited must not store raw IP or forwarded headers
    const audit = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM audit_events WHERE action = 'auth.rate_limited' ORDER BY id DESC LIMIT 1",
    );
    expect(JSON.stringify(audit.rows[0]?.metadata ?? {})).not.toContain("203.0.113");
  });
});

describe("Group 6 & Group 7: API security headers & zero info-leak across 200/4xx/500", () => {
  it("omits x-powered-by and enforces Cache-Control: no-store on sensitive auth and embed endpoints", async () => {
    const rLive = await request(app.getHttpServer()).get("/health/live").expect(200);
    expect(rLive.headers["x-powered-by"]).toBeUndefined();

    const rMe = await request(app.getHttpServer())
      .get("/auth/me")
      .set("Cookie", sessionCookieHeader(adminToken))
      .expect(200);
    expect(rMe.headers["x-powered-by"]).toBeUndefined();
    expect(rMe.headers["cache-control"]).toBe("no-store");

    const r404 = await request(app.getHttpServer()).get("/route-does-not-exist").expect(404);
    assertNoInfoLeak(r404);

    const rBadJson = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .set("Content-Type", "application/json")
      .send('{"broken":')
      .expect(400);
    assertNoInfoLeak(rBadJson);

    const r422Project = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({ slug: "INVALID SLUG!", name: "Bad Slug Project" })
      .expect(422);
    assertNoInfoLeak(r422Project, ["INVALID SLUG!"]);

    const leakedSecret = FAKE_GH_TOKEN_1;
    const r422Secret = await request(app.getHttpServer())
      .post("/provider-accounts")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .send({
        slug: "abuse-pa-secret",
        name: "Abuse PA",
        provider: "anthropic",
        authType: "api_key",
        secretRef: leakedSecret,
      })
      .expect(422);
    assertNoInfoLeak(r422Secret, [leakedSecret]);

    const r500 = await request(app.getHttpServer()).get("/__abuse_probe/pg-like-boom").expect(500);
    expect(r500.body).toEqual({ statusCode: 500, message: "Internal server error" });
    assertNoInfoLeak(r500, ["Sup3rS3cretAbusePw", FAKE_GH_TOKEN_2]);
  });

  // Finding P10-01A / FIX-03: NestJS API emits baseline defense-in-depth security headers directly
  it(
    "P10-01A: API responses (200/404/500) emit X-Content-Type-Options, X-Frame-Options, and CSP directly from NestJS",
    async () => {
      for (const path of ["/health/live", "/route-does-not-exist", "/__abuse_probe/pg-like-boom"]) {
        const res = await request(app.getHttpServer()).get(path);
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["x-frame-options"]).toBe("DENY");
        expect(res.headers["referrer-policy"]).toBe("no-referrer");
        expect(res.headers["content-security-policy"]).toBe(
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        );
        expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
        expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.headers["strict-transport-security"]).toBeUndefined();
      }
    },
  );

  it("attaches baseline security headers on early parser errors (400/413), OAuth redirects (302/303), webhook, and embed routes", async () => {
    const expectedCsp = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    const assertHeaders = (res: request.Response) => {
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["content-security-policy"]).toBe(expectedCsp);
      expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers["strict-transport-security"]).toBeUndefined();
    };

    const rBadJson = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .set("Content-Type", "application/json")
      .send('{"broken":')
      .expect(400);
    assertHeaders(rBadJson);

    const rTooLarge = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(adminToken))
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ name: "x".repeat(120 * 1024) }))
      .expect(413);
    assertHeaders(rTooLarge);

    const rLogin = await request(app.getHttpServer()).get("/auth/github/login").expect(302);
    assertHeaders(rLogin);

    const rCallback = await request(app.getHttpServer()).get("/auth/github/callback?error=access_denied").expect(303);
    assertHeaders(rCallback);

    const rEmbed = await request(app.getHttpServer())
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${supportBearer}`)
      .expect(200);
    assertHeaders(rEmbed);

    const rWebhook = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .send('{"zen":"headers"}')
      .expect(400);
    assertHeaders(rWebhook);
  });
});

describe("Group 8: GitHub webhook abuse cases not already in github-webhook.test.ts", () => {
  it("rejects wrong signature algorithms, uppercase hex/prefix, and legacy X-Hub-Signature (SHA-1) without 500", async () => {
    const body = '{"zen":"algo-check"}';
    const sha1Hex = createHmac("sha1", FAKE_WEBHOOK_SECRET).update(body).digest("hex");
    const sha512Hex = createHmac("sha512", FAKE_WEBHOOK_SECRET).update(body).digest("hex");
    const validSha256 = createHmac("sha256", FAKE_WEBHOOK_SECRET).update(body).digest("hex");

    const badSigHeaders = [
      `sha1=${sha1Hex}`,
      `sha512=${sha512Hex}`,
      `md5=${createHash("md5").update(body).digest("hex")}`,
      `SHA256=${validSha256}`,
      `sha256=${validSha256.toUpperCase()}`,
      `sha256=${validSha256.slice(0, 62)}`,
    ];

    for (const sigHeader of badSigHeaders) {
      const res = await request(app.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "ping")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-Hub-Signature-256", sigHeader)
        .send(body)
        .expect(400);
      assertNoInfoLeak(res, [FAKE_WEBHOOK_SECRET]);
    }

    // Legacy SHA-1 header only (missing X-Hub-Signature-256)
    const legacyRes = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-GitHub-Delivery", randomUUID())
      .set("X-Hub-Signature", `sha1=${sha1Hex}`)
      .send(body)
      .expect(400);
    assertNoInfoLeak(legacyRes, [FAKE_WEBHOOK_SECRET]);
  });

  it("rejects empty body and non-object JSON payloads (array/primitive/null) even with valid signature", async () => {
    for (const payload of ["", "[]", '"string"', "123", "true", "null"]) {
      const res = await request(app.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "ping")
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-Hub-Signature-256", signWebhook(payload))
        .send(payload)
        .expect(400);
      assertNoInfoLeak(res, [FAKE_WEBHOOK_SECRET]);
    }

    const rows = await pool.query("SELECT id FROM github_webhook_deliveries");
    expect(rows.rows).toHaveLength(0);
  });

  it("rejects malicious X-GitHub-Event and X-GitHub-Delivery headers (SQLi, traversal, null byte)", async () => {
    const body = '{"zen":"header-fuzz"}';
    const sig = signWebhook(body);

    for (const badEvent of ["../ping", "ping' OR 1=1", "ping;drop", "a".repeat(65)]) {
      const res = await request(app.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", badEvent)
        .set("X-GitHub-Delivery", randomUUID())
        .set("X-Hub-Signature-256", sig)
        .send(body)
        .expect(400);
      assertNoInfoLeak(res, [FAKE_WEBHOOK_SECRET]);
    }

    for (const badDelivery of ["' OR '1'='1", "../../etc/passwd", "00000000-0000-0000-0000-000000000000-extra"]) {
      const res = await request(app.getHttpServer())
        .post("/webhooks/github")
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "ping")
        .set("X-GitHub-Delivery", badDelivery)
        .set("X-Hub-Signature-256", sig)
        .send(body)
        .expect(400);
      assertNoInfoLeak(res, [FAKE_WEBHOOK_SECRET]);
    }
  });

  it("does not overwrite an existing delivery when replayed with same delivery ID and a different signed body", async () => {
    const deliveryId = randomUUID();
    const originalBody = '{"action":"opened","number":10,"installation":{"id":900001001}}';
    const modifiedBody = '{"action":"opened","number":99,"installation":{"id":900001001}}';

    await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issues")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", signWebhook(originalBody))
      .send(originalBody)
      .expect(202);

    const replay = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "issues")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", signWebhook(modifiedBody))
      .send(modifiedBody)
      .expect(200);

    expect(replay.body).toEqual({ status: "duplicate" });
    const row = await pool.query<{ payload: { number: number } }>(
      "SELECT payload FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]!.payload.number).toBe(10);
  });
});
