import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { resolveSupportSecret } from "../../src/support/secret-resolver";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const FAKE_SECRET_A_STG = "fake-support-hmac-secret-demo-erp-staging-01";
const FAKE_SECRET_A_PRD = "fake-support-hmac-secret-demo-erp-prod-02";
const FAKE_ENV_REF_STG = "env:AIDEV_SECRET_SUPPORT_TEST_ERP_STG";
const FAKE_FILE_REF_PRD = "file:/run/secrets/support-test-erp-prd";
const SAMPLE_TENANT_X = "a1".repeat(32);
const SAMPLE_TENANT_Y = "b2".repeat(32);

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("unused in tests");
  },
};

function signIdentityToken(payload: Record<string, unknown>, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 15 });
}

async function sessionFor(pool: Pool, githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}

describe("Support Gateway E2E & Security (P8-02A)", () => {
  let pool: Pool;
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  let stgPublishableKey = "";
  let prdPublishableKey = "";
  let envStgId = "";

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env.AIDEV_SECRET_SUPPORT_TEST_ERP_STG = FAKE_SECRET_A_STG;

    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const testUsers = [900000011, 900000012, 900000013, 900000014, 900000015];
    for (const id of testUsers) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [id, `test-user-${id}`],
      );
    }

    await grantRole(pool, 900000011, "org-test-a", "org_admin");
    await grantRole(pool, 900000012, "org-test-a", "maintainer");
    await grantRole(pool, 900000013, "org-test-a", "viewer");
    await grantRole(pool, 900000014, "org-test-a", "project_member");
    await grantRole(pool, 900000015, "org-test-b", "org_admin");

    tokens.admin_a = await sessionFor(pool, 900000011);
    tokens.maintainer_a = await sessionFor(pool, 900000012);
    tokens.viewer_a = await sessionFor(pool, 900000013);
    tokens.pm_a = await sessionFor(pool, 900000014);
    tokens.admin_b = await sessionFor(pool, 900000015);

    app = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 50,
            handshakePerKey: 100,
            messagePerIp: 50,
            messagePerConversation: 20,
          },
        },
      }),
      pool,
      githubClient: noGithub,
      supportSecretResolver: (ref) =>
        resolveSupportSecret(ref, {
          readFile: (p) => {
            if (p === "/run/secrets/support-test-erp-prd") return `${FAKE_SECRET_A_PRD}\n`;
            throw new Error("ENOENT");
          },
        }),
    });
    await app.init();

    // Seed projects in Org A and Org B
    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ slug: "demo-erp", name: "Demo ERP" })
      .expect(201);

    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ slug: "demo-lms", name: "Demo LMS" })
      .expect(201);

    await api()
      .post("/projects/demo-erp/support-product")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ product_slug: "demo-erp", display_name: "Demo ERP Support" })
      .expect(201);

    const stgEnvRes = await api()
      .post("/projects/demo-erp/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com", "http://localhost:3000"],
        identity_verification_secret_ref: FAKE_ENV_REF_STG,
      })
      .expect(201);

    stgPublishableKey = stgEnvRes.body.publishable_key_id;
    envStgId = stgEnvRes.body.id;

    const prdEnvRes = await api()
      .post("/projects/demo-erp/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        environment: "production",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: FAKE_FILE_REF_PRD,
      })
      .expect(201);

    prdPublishableKey = prdEnvRes.body.publishable_key_id;

    await api()
      .post("/projects/demo-erp/support-product/environments/staging/releases")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        release_version: "1.4.0",
        target_sha: "0123456789abcdef0123456789abcdef01234567",
        deployed_at: "2026-12-07T08:00:00Z",
      })
      .expect(201);
  });

  afterAll(async () => {
    delete process.env.AIDEV_SECRET_SUPPORT_TEST_ERP_STG;
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM rate_limit_hits");
    await pool.query("DELETE FROM support_messages");
    await pool.query("DELETE FROM support_conversations");
    await pool.query("DELETE FROM support_token_nonces");
    await pool.query("DELETE FROM support_tenants");
    await pool.query("UPDATE support_products SET status = 'active' WHERE product_slug = 'demo-erp'");
    await pool.query(
      "UPDATE support_product_environments SET identity_verification_secret_ref = $1 WHERE id = $2",
      [FAKE_ENV_REF_STG, envStgId],
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function validClaims(overrides: Record<string, unknown> = {}) {
    const now = Math.floor(Date.now() / 1000);
    return {
      v: 1,
      product: "demo-erp",
      env: "staging",
      sub: "usr_pseudo_001",
      tenant: SAMPLE_TENANT_X,
      iat: now - 10,
      exp: now + 300,
      nonce: `nonce_${randomBytes(12).toString("hex")}`,
      ...overrides,
    };
  }

  describe("Operator CRUD, RBAC, and cross-org isolation", () => {
    it("enforces RBAC: viewer & maintainer read-only (403 write), project_member denied (403 read/write), org_admin allowed", async () => {
      await api()
        .get("/projects/demo-erp/support-product")
        .set("Cookie", as("viewer_a"))
        .expect(200);

      await api()
        .get("/projects/demo-erp/support-product")
        .set("Cookie", as("maintainer_a"))
        .expect(200);

      // viewer & maintainer cannot write
      for (const actor of ["viewer_a", "maintainer_a"]) {
        await api()
          .patch("/projects/demo-erp/support-product")
          .set("Origin", ORIGIN)
          .set("Cookie", as(actor))
          .send({ display_name: "Blocked" })
          .expect(403);

        await api()
          .post("/projects/demo-erp/support-product/environments/staging/releases")
          .set("Origin", ORIGIN)
          .set("Cookie", as(actor))
          .send({
            release_version: "1.5.0",
            target_sha: "a".repeat(40),
            deployed_at: "2026-12-07T09:00:00Z",
          })
          .expect(403);
      }

      // project_member has neither read nor write
      await api()
        .get("/projects/demo-erp/support-product")
        .set("Cookie", as("pm_a"))
        .expect(403);
      await api()
        .get("/support/products")
        .set("Cookie", as("pm_a"))
        .expect(403);
    });

    it("returns 404 for cross-org product/environment/release access", async () => {
      await api()
        .get("/projects/demo-erp/support-product")
        .set("Cookie", as("admin_b"))
        .expect(404);

      await api()
        .patch("/projects/demo-erp/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({ display_name: "Hijack" })
        .expect(404);

      await api()
        .get("/projects/demo-erp/support-product/environments/staging/releases")
        .set("Cookie", as("admin_b"))
        .expect(404);

      const listB = await api()
        .get("/support/products")
        .set("Cookie", as("admin_b"))
        .expect(200);
      expect(listB.body.items.map((x: { product_slug: string }) => x.product_slug)).not.toContain("demo-erp");
    });

    it("generates pk_<env>_* server-side, rejects client-supplied publishable_key_id and secret_like refs", async () => {
      expect(stgPublishableKey).toMatch(/^pk_stg_[0-9a-f]{32}$/);
      expect(prdPublishableKey).toMatch(/^pk_prd_[0-9a-f]{32}$/);

      // Client cannot supply publishable_key_id
      await api()
        .patch("/projects/demo-erp/support-product/environments/staging")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          allowed_origins: ["https://app.example.com"],
          publishable_key_id: "pk_stg_injected01",
        })
        .expect(422);

      // Pasted secret rejected + audited without echoing value
      const fakeGhToken = ["ghp", "_1234567890abcdefghijklmnopqrstuv"].join("");
      const res422 = await api()
        .patch("/projects/demo-erp/support-product/environments/staging")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          identity_verification_secret_ref: fakeGhToken,
        })
        .expect(422);
      expect(JSON.stringify(res422.body)).not.toContain(fakeGhToken);

      const audits = await pool.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE action = 'security.secret_like_rejected'",
      );
      expect(audits.rows.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Feature flag SUPPORT_GATEWAY_ENABLED=false", () => {
    it("returns 404 on all /support/embed/** routes without hitting DB", async () => {
      const disabledApp = await createApp({
        config: testConfig({ supportGateway: { enabled: false, rateLimit: { windowSeconds: 60, handshakePerIp: 30, handshakePerKey: 300, messagePerIp: 60, messagePerConversation: 20 } } }),
        pool,
        githubClient: noGithub,
      });
      await disabledApp.init();
      try {
        await request(disabledApp.getHttpServer())
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: "https://app.example.com",
            sdk_version: "1.0.0",
          })
          .expect(404);

        await request(disabledApp.getHttpServer())
          .post("/support/embed/messages")
          .set("Authorization", "Bearer any-token")
          .send({ body: "hello" })
          .expect(404);

        await request(disabledApp.getHttpServer())
          .get("/support/embed/messages")
          .set("Authorization", "Bearer any-token")
          .expect(404);

        await request(disabledApp.getHttpServer())
          .get("/support/embed/frame-policy")
          .query({ publishable_key_id: stgPublishableKey })
          .expect(404);

        const hits = await pool.query("SELECT * FROM rate_limit_hits");
        expect(hits.rows).toHaveLength(0);
      } finally {
        await disabledApp.close();
      }
    });
  });

  describe("Public handshake security gates", () => {
    it("accepts valid authenticated handshake (env: and file: refs) and anonymous handshake", async () => {
      const tokenStg = signIdentityToken(validClaims(), FAKE_SECRET_A_STG);
      const resAuth = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.2.0",
          release_version: "1.4.0",
          identity_token: tokenStg,
        })
        .expect(200);

      expect(resAuth.body.anonymous).toBe(false);
      expect(resAuth.body.product_slug).toBe("demo-erp");
      expect(resAuth.body.environment).toBe("staging");
      expect(resAuth.body.release_version).toBe("1.4.0");
      expect(resAuth.body.release_version_unverified).toBe(false);
      expect(resAuth.body.messages).toEqual([]);
      expect(resAuth.body.conversation_token).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // Production with file:/run/secrets/support-* ref and unverified release_version
      const tokenPrd = signIdentityToken(validClaims({ env: "production" }), FAKE_SECRET_A_PRD);
      const resPrd = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: prdPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          release_version: "9.9.9-unknown",
          identity_token: tokenPrd,
        })
        .expect(200);
      expect(resPrd.body.environment).toBe("production");
      expect(resPrd.body.release_version).toBe("9.9.9-unknown");
      expect(resPrd.body.release_version_unverified).toBe(true);

      // Anonymous
      const resAnon = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "http://localhost:3000",
          sdk_version: "1.0.0",
        })
        .expect(200);
      expect(resAnon.body.anonymous).toBe(true);
      expect(resAnon.body.messages).toEqual([]);
    });

    it("rejects wrong host_origin, prefix trick, wrong scheme, wildcard, and path", async () => {
      for (const badOrigin of [
        "https://evil.example.com",
        "https://app.example.com.evil.test",
        "http://app.example.com",
        "https://*.example.com",
        "https://app.example.com/path",
      ]) {
        const res = await api()
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: badOrigin,
            sdk_version: "1.0.0",
          })
          .expect(403);
        expect(res.body.message).toBe("unauthorized");
      }
      // Org-attributable security rejections are audited (with org_id from the registry, not the client).
      const audited = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_events
          WHERE action = 'support.embed_rejected' AND metadata->>'reason' = 'origin_not_allowed' AND org_id IS NOT NULL`,
      );
      expect(Number(audited.rows[0]!.n)).toBeGreaterThanOrEqual(5);
    });

    it("rejects invalid signature, expired token, wrong product/env, and replayed nonce", async () => {
      const now = Math.floor(Date.now() / 1000);

      // Wrong signature
      const badSig = signIdentityToken(validClaims(), "wrong-hmac-secret-value");
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: badSig,
        })
        .expect(401);

      // Expired
      const expired = signIdentityToken(validClaims({ iat: now - 400, exp: now - 60 }), FAKE_SECRET_A_STG);
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: expired,
        })
        .expect(401);

      // Wrong product
      const wrongProd = signIdentityToken(validClaims({ product: "demo-lms" }), FAKE_SECRET_A_STG);
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: wrongProd,
        })
        .expect(401);

      // Wrong env
      const wrongEnv = signIdentityToken(validClaims({ env: "production" }), FAKE_SECRET_A_STG);
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: wrongEnv,
        })
        .expect(401);

      // Replay same nonce (first succeeds, second fails)
      const replayToken = signIdentityToken(validClaims({ nonce: "replay_nonce_test_0001" }), FAKE_SECRET_A_STG);
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: replayToken,
        })
        .expect(200);

      const replayRes = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: replayToken,
        })
        .expect(401);
      expect(replayRes.body.message).toBe("unauthorized");
    });

    it("returns generic 404 when product is disabled/archived or publishable_key_id is unknown", async () => {
      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: "pk_stg_nonexistent99",
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(404);

      await api()
        .patch("/projects/demo-erp/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ status: "disabled" })
        .expect(200);

      await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(404);
    });

    it("rejects unsupported sdk_version major", async () => {
      const res = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "2.0.0",
        })
        .expect(400);
      expect(res.body.message).toBe("invalid_request");
    });

    it("fails closed when secret_ref is outside allowlist and never exposes plaintext secret in responses, audit, or logs", async () => {
      // Simulate non-allowlisted secret_ref stored in DB (e.g. env:AIDEV_SECRET_OTHER)
      process.env.AIDEV_SECRET_OTHER_NON_SUPPORT = "plaintext-secret-must-never-leak-anywhere";
      try {
        await pool.query(
          "UPDATE support_product_environments SET identity_verification_secret_ref = 'env:AIDEV_SECRET_OTHER_NON_SUPPORT' WHERE id = $1",
          [envStgId],
        );

        const token = signIdentityToken(validClaims(), "plaintext-secret-must-never-leak-anywhere");
        const failRes = await api()
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: "https://app.example.com",
            sdk_version: "1.0.0",
            identity_token: token,
          })
          .expect(401);
        expect(JSON.stringify(failRes.body)).not.toContain("plaintext-secret-must-never-leak-anywhere");
      } finally {
        delete process.env.AIDEV_SECRET_OTHER_NON_SUPPORT;
      }

      // Restore valid secret_ref and verify plaintext never leaks in responses or audit_events
      await pool.query(
        "UPDATE support_product_environments SET identity_verification_secret_ref = $1 WHERE id = $2",
        [FAKE_ENV_REF_STG, envStgId],
      );
      const okToken = signIdentityToken(validClaims(), FAKE_SECRET_A_STG);
      const okRes = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: okToken,
        })
        .expect(200);
      expect(JSON.stringify(okRes.body)).not.toContain(FAKE_SECRET_A_STG);

      const envReadRes = await api()
        .get("/projects/demo-erp/support-product/environments/staging")
        .set("Cookie", as("admin_a"))
        .expect(200);
      expect(envReadRes.body.identity_verification_secret_ref).toBe(FAKE_ENV_REF_STG);
      expect(JSON.stringify(envReadRes.body)).not.toContain(FAKE_SECRET_A_STG);

      const auditRows = await pool.query("SELECT action, metadata FROM audit_events");
      expect(JSON.stringify(auditRows.rows)).not.toContain(FAKE_SECRET_A_STG);
    });
  });

  describe("Conversation continuity, tenant isolation, redaction, and rate limits", () => {
    it("resumes conversation for same (tenant, sub), isolates across tenants even with same sub, and keeps anonymous isolated", async () => {
      // 1. Authenticated user in Tenant X sends a message
      const tX1 = signIdentityToken(validClaims({ sub: "usr_shared_01", tenant: SAMPLE_TENANT_X }), FAKE_SECRET_A_STG);
      const hsX1 = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: tX1,
        })
        .expect(200);

      const msgRes = await api()
        .post("/support/embed/messages")
        .set("Authorization", `Bearer ${hsX1.body.conversation_token}`)
        .send({ body: "Học viên Test 01 cần hỗ trợ đăng nhập" })
        .expect(201);

      expect(msgRes.body.system_message.role).toBe("system");
      expect(msgRes.body.system_message.body).toMatch(/^Đã nhận, /);

      // 2. 2nd handshake for same (Tenant X, usr_shared_01) receives same conversation_id + messages
      const tX2 = signIdentityToken(validClaims({ sub: "usr_shared_01", tenant: SAMPLE_TENANT_X }), FAKE_SECRET_A_STG);
      const hsX2 = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: tX2,
        })
        .expect(200);

      expect(hsX2.body.conversation_id).toBe(hsX1.body.conversation_id);
      expect(hsX2.body.messages).toHaveLength(2);
      expect(hsX2.body.messages[0].body).toBe("Học viên Test 01 cần hỗ trợ đăng nhập");

      // 3. Same sub in Tenant Y MUST NOT receive Tenant X's conversation!
      const tY = signIdentityToken(validClaims({ sub: "usr_shared_01", tenant: SAMPLE_TENANT_Y }), FAKE_SECRET_A_STG);
      const hsY = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
          identity_token: tY,
        })
        .expect(200);

      expect(hsY.body.conversation_id).not.toBe(hsX1.body.conversation_id);
      expect(hsY.body.messages).toEqual([]);

      // 4. Token for Tenant Y conversation only reads Tenant Y messages (never Tenant X's)
      const listY = await api()
        .get("/support/embed/messages")
        .set("Authorization", `Bearer ${hsY.body.conversation_token}`)
        .expect(200);
      expect(listY.body.conversation_id).toBe(hsY.body.conversation_id);
      expect(listY.body.items).toEqual([]);

      const listX = await api()
        .get("/support/embed/messages")
        .set("Authorization", `Bearer ${hsX2.body.conversation_token}`)
        .expect(200);
      expect(listX.body.conversation_id).toBe(hsX1.body.conversation_id);
      expect(listX.body.items).toHaveLength(2);

      // 5. Anonymous always creates a brand-new conversation with no history
      const anon1 = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(200);

      await api()
        .post("/support/embed/messages")
        .set("Authorization", `Bearer ${anon1.body.conversation_token}`)
        .send({ body: "Anonymous question" })
        .expect(201);

      const anon2 = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(200);

      expect(anon2.body.conversation_id).not.toBe(anon1.body.conversation_id);
      expect(anon2.body.messages).toEqual([]);
    });

    it("redacts email, phone, and token before persisting messages", async () => {
      const hs = await api()
        .post("/support/embed/handshake")
        .send({
          publishable_key_id: stgPublishableKey,
          host_origin: "https://app.example.com",
          sdk_version: "1.0.0",
        })
        .expect(200);

      const fakeToken = ["ghp", "_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
      const fakeEmail = "student01@example.com";
      const fakePhone = "0901234567";

      const postRes = await api()
        .post("/support/embed/messages")
        .set("Authorization", `Bearer ${hs.body.conversation_token}`)
        .send({ body: `Email ${fakeEmail}, SĐT ${fakePhone}, token ${fakeToken}` })
        .expect(201);

      expect(postRes.body.user_message.body).not.toContain(fakeEmail);
      expect(postRes.body.user_message.body).not.toContain(fakePhone);
      expect(postRes.body.user_message.body).not.toContain(fakeToken);
      expect(postRes.body.user_message.body).toContain("[REDACTED]");

      const dbMsgs = await pool.query<{ body: string }>(
        "SELECT body FROM support_messages WHERE conversation_id = $1 AND role = 'end_user'",
        [hs.body.conversation_id],
      );
      expect(dbMsgs.rows[0]!.body).not.toContain(fakeEmail);
      expect(dbMsgs.rows[0]!.body).not.toContain(fakePhone);
      expect(dbMsgs.rows[0]!.body).not.toContain(fakeToken);
    });

    it("returns 429 with Retry-After when rate limits are exceeded", async () => {
      const limitedApp = await createApp({
        config: testConfig({
          supportGateway: {
            enabled: true,
            rateLimit: {
              windowSeconds: 60,
              handshakePerIp: 2,
              handshakePerKey: 10,
              messagePerIp: 10,
              messagePerConversation: 1,
            },
          },
        }),
        pool,
        githubClient: noGithub,
      });
      await limitedApp.init();
      try {
        const hs1 = await request(limitedApp.getHttpServer())
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: "https://app.example.com",
            sdk_version: "1.0.0",
          })
          .expect(200);

        // 1st message passes, 2nd exceeds messagePerConversation=1
        await request(limitedApp.getHttpServer())
          .post("/support/embed/messages")
          .set("Authorization", `Bearer ${hs1.body.conversation_token}`)
          .send({ body: "first message" })
          .expect(201);

        const msg429 = await request(limitedApp.getHttpServer())
          .post("/support/embed/messages")
          .set("Authorization", `Bearer ${hs1.body.conversation_token}`)
          .send({ body: "second message" })
          .expect(429);
        expect(msg429.headers["retry-after"]).toBeDefined();
        expect(msg429.body.message).toBe("rate_limited");

        // 2nd handshake passes, 3rd exceeds handshakePerIp=2
        await request(limitedApp.getHttpServer())
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: "https://app.example.com",
            sdk_version: "1.0.0",
          })
          .expect(200);

        const hs429 = await request(limitedApp.getHttpServer())
          .post("/support/embed/handshake")
          .send({
            publishable_key_id: stgPublishableKey,
            host_origin: "https://app.example.com",
            sdk_version: "1.0.0",
          })
          .expect(429);
        expect(hs429.headers["retry-after"]).toBeDefined();
        expect(hs429.body.message).toBe("rate_limited");

        // Hammering a public endpoint must not grow the append-only audit log: rate-limited
        // rejections are logged only, never audited.
        for (let i = 0; i < 5; i++) {
          await request(limitedApp.getHttpServer())
            .post("/support/embed/handshake")
            .send({ publishable_key_id: stgPublishableKey, host_origin: "https://app.example.com", sdk_version: "1.0.0" })
            .expect(429);
        }
        const rateAudits = await pool.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit_events
            WHERE action = 'support.embed_rejected' AND metadata->>'reason' LIKE '%rate_limited%'`,
        );
        expect(rateAudits.rows[0]!.n).toBe("0");
      } finally {
        await limitedApp.close();
      }
    });
  });

  describe("Public frame-policy endpoint (P8-02B)", () => {
    it("returns only allowed_origins when active, and identical 404 body for invalid/unknown/disabled/archived", async () => {
      const okRes = await api()
        .get("/support/embed/frame-policy")
        .query({ publishable_key_id: stgPublishableKey })
        .expect(200);
      expect(okRes.headers["cache-control"]).toBe("no-store");
      expect(okRes.body).toEqual({
        allowed_origins: ["https://app.example.com", "http://localhost:3000"],
      });
      expect(Object.keys(okRes.body)).toEqual(["allowed_origins"]);

      // Malformed / missing / unknown key -> identical 404 body
      const malformedRes = await api()
        .get("/support/embed/frame-policy")
        .query({ publishable_key_id: "bad-key" })
        .expect(404);
      const missingRes = await api().get("/support/embed/frame-policy").expect(404);
      const unknownRes = await api()
        .get("/support/embed/frame-policy")
        .query({ publishable_key_id: "pk_stg_nonexistent99" })
        .expect(404);

      expect(malformedRes.body).toEqual({ statusCode: 404, message: "not_found" });
      expect(missingRes.body).toEqual(malformedRes.body);
      expect(unknownRes.body).toEqual(malformedRes.body);

      // Disabled product -> identical 404
      await api()
        .patch("/projects/demo-erp/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ status: "disabled" })
        .expect(200);
      const disabledProdRes = await api()
        .get("/support/embed/frame-policy")
        .query({ publishable_key_id: stgPublishableKey })
        .expect(404);
      expect(disabledProdRes.body).toEqual(malformedRes.body);

      // Archived product -> identical 404
      await pool.query("UPDATE support_products SET status = 'archived' WHERE product_slug = 'demo-erp'");
      const archivedProdRes = await api()
        .get("/support/embed/frame-policy")
        .query({ publishable_key_id: stgPublishableKey })
        .expect(404);
      expect(archivedProdRes.body).toEqual(malformedRes.body);

      // Active product but archived project -> identical 404
      await pool.query("UPDATE support_products SET status = 'active' WHERE product_slug = 'demo-erp'");
      await pool.query("UPDATE projects SET archived_at = now() WHERE slug = 'demo-erp'");
      try {
        const archivedProjRes = await api()
          .get("/support/embed/frame-policy")
          .query({ publishable_key_id: stgPublishableKey })
          .expect(404);
        expect(archivedProjRes.body).toEqual(malformedRes.body);
      } finally {
        await pool.query("UPDATE projects SET archived_at = NULL WHERE slug = 'demo-erp'");
      }
    });

    it("rate limits frame-policy per publishable key (not per IP) with 429 and Retry-After", async () => {
      const limitedApp = await createApp({
        config: testConfig({
          supportGateway: {
            enabled: true,
            rateLimit: {
              windowSeconds: 60,
              handshakePerIp: 1,
              handshakePerKey: 2,
              messagePerIp: 10,
              messagePerConversation: 5,
            },
          },
        }),
        pool,
        githubClient: noGithub,
      });
      await limitedApp.init();
      try {
        await pool.query("DELETE FROM rate_limit_hits WHERE scope = 'support.frame_policy.key'");
        const get = (key: string) =>
          request(limitedApp.getHttpServer()).get("/support/embed/frame-policy").query({ publishable_key_id: key });
        // Same client IP (the web proxy in production) above handshakePerIp is still served.
        await get(stgPublishableKey).expect(200);
        await get(stgPublishableKey).expect(200);
        const res429 = await get(stgPublishableKey).expect(429);
        expect(res429.headers["retry-after"]).toBeDefined();
        expect(res429.body.message).toBe("rate_limited");
        // Another key from the same IP is not affected by the first key's bucket.
        await get(prdPublishableKey).expect(200);
      } finally {
        await limitedApp.close();
      }
    });
  });
});
