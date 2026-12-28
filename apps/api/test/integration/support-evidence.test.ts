import {
  SupportProductConnectorConfigSchema,
  SupportTicketEvidenceLinkListResponseSchema,
  SupportTicketEvidenceLinkSchema,
} from "@aidevteam/contracts";
import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { SupportEvidenceService } from "../../src/support/evidence/support-evidence.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const FAKE_HMAC_SECRET = ["fake", "support", "evidence", "hmac", "01"].join("-");
const FAKE_HMAC_REF = "env:AIDEV_SECRET_SUPPORT_EVIDENCE_HMAC";
const FAKE_SENTRY_TOKEN = ["snt", "rys_"].join("") + "fake_sentry_read_token_0123456789";
const FAKE_SENTRY_REF = "env:AIDEV_SECRET_SUPPORT_SENTRY_TEST_STG";
const FAKE_BEARER_IN_TITLE = ["Bea", "rer "].join("") + "leaked_payload_token_12345";
const SAMPLE_TENANT = "c3".repeat(32);
const SAMPLE_EVENT_ID = "0123456789abcdef0123456789abcdef";
const SAMPLE_EVENT_ID_2 = "fedcba9876543210fedcba9876543210";
const SAMPLE_EVENT_ID_3 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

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

describe("Sentry Evidence Adapter (P8-06C)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let disabledApp: INestApplication;
  const tokens: Record<string, string> = {};

  let orgAId = "";
  let orgBId = "";
  let prodA1Id = "";
  let prodA2Id = "";
  let prodBId = "";
  let envA1StgId = "";
  let envA1PrdId = "";
  let envBStgId = "";
  let stgPkA1 = "";
  let prdPkA1 = "";
  let ticketWithConsentId = "";
  let ticketNoConsentId = "";
  let ticketNoEventId = "";
  let ticketPrdId = "";

  let fetchHandler: (url: string, init?: RequestInit) => Promise<Response>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let disabledFetchSpy: ReturnType<typeof vi.fn>;

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());
  const disabledApi = () => request(disabledApp.getHttpServer());

  function validClaims(overrides: Record<string, unknown> = {}) {
    const now = Math.floor(Date.now() / 1000);
    return {
      v: 1,
      product: "ev-prod-a1",
      env: "staging",
      sub: "usr_ev_001",
      tenant: SAMPLE_TENANT,
      iat: now - 10,
      exp: now + 300,
      nonce: `nonce_${randomBytes(12).toString("hex")}`,
      ...overrides,
    };
  }

  async function createTicketViaEmbed(params: {
    pk: string;
    env: "staging" | "production";
    title: string;
    evidence?: Record<string, unknown>;
    evidenceConsent?: boolean;
  }): Promise<string> {
    const hs = await api()
      .post("/support/embed/handshake")
      .send({
        publishable_key_id: params.pk,
        host_origin: "https://app.example.com",
        sdk_version: "1.0.0",
        identity_token: signIdentityToken(validClaims({ env: params.env }), FAKE_HMAC_SECRET),
      })
      .expect(200);

    const res = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.body.conversation_token}`)
      .send({
        kind: "bug",
        title: params.title,
        description: "Repro steps for sentry evidence test.",
        ...(params.evidence !== undefined ? { evidence: params.evidence } : {}),
        ...(params.evidenceConsent !== undefined ? { evidence_consent: params.evidenceConsent } : {}),
      })
      .expect(201);
    return res.body.id as string;
  }

  beforeAll(async () => {
    process.env.AIDEV_SECRET_SUPPORT_EVIDENCE_HMAC = FAKE_HMAC_SECRET;
    process.env.AIDEV_SECRET_SUPPORT_SENTRY_TEST_STG = FAKE_SENTRY_TOKEN;

    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const testUsers = [900000041, 900000042, 900000043, 900000044, 900000045];
    for (const id of testUsers) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-evidence') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [id, `test-user-${id}`],
      );
    }

    await grantRole(pool, 900000041, "org-test-a", "org_admin");
    await grantRole(pool, 900000042, "org-test-a", "maintainer");
    await grantRole(pool, 900000043, "org-test-a", "viewer");
    await grantRole(pool, 900000044, "org-test-a", "project_member");
    await grantRole(pool, 900000045, "org-test-b", "org_admin");

    tokens.admin_a = await sessionFor(pool, 900000041);
    tokens.maintainer_a = await sessionFor(pool, 900000042);
    tokens.viewer_a = await sessionFor(pool, 900000043);
    tokens.pm_a = await sessionFor(pool, 900000044);
    tokens.admin_b = await sessionFor(pool, 900000045);

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    fetchHandler = async () => new Response("{}", { status: 404 });
    fetchSpy = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      fetchHandler(String(url), init),
    );
    disabledFetchSpy = vi.fn();

    app = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 200,
            handshakePerKey: 400,
            messagePerIp: 200,
            messagePerConversation: 50,
          },
        },
        supportEvidenceConnectors: { enabled: true },
      }),
      pool,
      githubClient: noGithub,
      sentryEvidenceFetch: fetchSpy as unknown as typeof fetch,
    });
    await app.init();

    disabledApp = await createApp({
      config: testConfig({
        supportEvidenceConnectors: { enabled: false },
      }),
      pool,
      githubClient: noGithub,
      sentryEvidenceFetch: disabledFetchSpy as unknown as typeof fetch,
    });
    await disabledApp.init();

    // Create projects & support products for Org A (2 products) and Org B (1 product)
    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ slug: "ev-proj-a1", name: "Evidence Proj A1" })
      .expect(201);
    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ slug: "ev-proj-a2", name: "Evidence Proj A2" })
      .expect(201);
    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ slug: "ev-proj-b1", name: "Evidence Proj B1" })
      .expect(201);

    prodA1Id = (
      await api()
        .post("/projects/ev-proj-a1/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "ev-prod-a1", display_name: "Ev Prod A1" })
        .expect(201)
    ).body.id;

    prodA2Id = (
      await api()
        .post("/projects/ev-proj-a2/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "ev-prod-a2", display_name: "Ev Prod A2" })
        .expect(201)
    ).body.id;

    prodBId = (
      await api()
        .post("/projects/ev-proj-b1/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({ product_slug: "ev-prod-b1", display_name: "Ev Prod B1" })
        .expect(201)
    ).body.id;

    const envA1Stg = (
      await api()
        .post("/projects/ev-proj-a1/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_HMAC_REF,
        })
        .expect(201)
    ).body;
    envA1StgId = envA1Stg.id;
    stgPkA1 = envA1Stg.publishable_key_id;

    const envA1Prd = (
      await api()
        .post("/projects/ev-proj-a1/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "production",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_HMAC_REF,
        })
        .expect(201)
    ).body;
    envA1PrdId = envA1Prd.id;
    prdPkA1 = envA1Prd.publishable_key_id;

    await api()
      .post("/projects/ev-proj-a2/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        environment: "staging",
        allowed_origins: ["https://app2.example.com"],
        identity_verification_secret_ref: FAKE_HMAC_REF,
      })
      .expect(201);

    envBStgId = (
      await api()
        .post("/projects/ev-proj-b1/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({
          environment: "staging",
          allowed_origins: ["https://b.example.com"],
          identity_verification_secret_ref: FAKE_HMAC_REF,
        })
        .expect(201)
    ).body.id;

    ticketWithConsentId = await createTicketViaEmbed({
      pk: stgPkA1,
      env: "staging",
      title: "Ticket with Sentry event ID",
      evidence: { sentry_event_id: SAMPLE_EVENT_ID },
      evidenceConsent: true,
    });

    ticketNoConsentId = await createTicketViaEmbed({
      pk: stgPkA1,
      env: "staging",
      title: "Ticket without consent",
    });

    ticketNoEventId = await createTicketViaEmbed({
      pk: stgPkA1,
      env: "staging",
      title: "Ticket with consent but no sentry event id",
      evidence: { page_url: "https://app.example.com/checkout" },
      evidenceConsent: true,
    });

    ticketPrdId = await createTicketViaEmbed({
      pk: prdPkA1,
      env: "production",
      title: "Production ticket with Sentry event ID",
      evidence: { sentry_event_id: SAMPLE_EVENT_ID_2 },
      evidenceConsent: true,
    });
  });

  afterAll(async () => {
    if (disabledApp) await disabledApp.close();
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(() => {
    fetchSpy.mockClear();
    disabledFetchSpy.mockClear();
  });

  it("returns 404 on all endpoints and calls fetch 0 times when SUPPORT_EVIDENCE_CONNECTORS_ENABLED is off", async () => {
    await disabledApi()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", as("admin_a"))
      .expect(404);

    await disabledApi()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme",
        provider_project_ref: "42",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF,
      })
      .expect(404);

    await disabledApi()
      .get(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Cookie", as("admin_a"))
      .expect(404);

    await disabledApi()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ provider: "sentry" })
      .expect(404);

    await disabledApi()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        provider: "posthog",
        external_url: "https://us.posthog.com/project/1/replay/sess-01",
        external_ref_id: "sess-01",
      })
      .expect(404);

    expect(disabledFetchSpy).toHaveBeenCalledTimes(0);
  });

  it("enforces RBAC, strict body validation, secret_ref-only, and allowlist on connector config endpoints", async () => {
    // viewer and pm cannot PUT; maintainer cannot PUT (requires support_product:write)
    for (const who of ["viewer_a", "pm_a", "maintainer_a"]) {
      await api()
        .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send({
          enabled: true,
          api_base_url: "https://sentry.io",
          provider_org_slug: "acme",
          provider_project_ref: "42",
          read_token_secret_ref: FAKE_SENTRY_REF,
        })
        .expect(403);
    }

    // project_member cannot GET connector config
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", as("pm_a"))
      .expect(403);

    // Rejects secret-like literal without echoing secret and writes security audit
    const secretLike = ["gh", "p_"].join("") + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const badSecretRes = await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme",
        provider_project_ref: "42",
        read_token_secret_ref: secretLike,
      })
      .expect(422);
    expect(JSON.stringify(badSecretRes.body)).not.toContain(secretLike);

    // Rejects non-allowlisted host and orgId injection
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://de.sentry.io",
        provider_org_slug: "acme",
        provider_project_ref: "42",
        read_token_secret_ref: FAKE_SENTRY_REF,
      })
      .expect(422);

    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme",
        provider_project_ref: "42",
        read_token_secret_ref: FAKE_SENTRY_REF,
        orgId: orgBId,
      })
      .expect(422);

    // Valid PUT (initially disabled)
    const putRes = await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: false,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme-org",
        provider_project_ref: "42",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF,
      })
      .expect(200);

    const parsedCfg = SupportProductConnectorConfigSchema.parse(putRes.body);
    expect(parsedCfg.enabled).toBe(false);
    expect(parsedCfg.read_token_secret_ref).toBe(FAKE_SENTRY_REF);
    expect(JSON.stringify(putRes.body)).not.toContain(FAKE_SENTRY_TOKEN);

    // GET returns config (viewer and maintainer allowed) and never leaks secret
    const getRes = await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", as("viewer_a"))
      .expect(200);
    expect(getRes.body.read_token_secret_ref).toBe(FAKE_SENTRY_REF);
    expect(JSON.stringify(getRes.body)).not.toContain(FAKE_SENTRY_TOKEN);

    // Cross-org and cross-product return 404
    await api()
      .get(`/support/products/${prodBId}/environments/${envBStgId}/connectors/sentry`)
      .set("Cookie", as("admin_a"))
      .expect(404);
    await api()
      .get(`/support/products/${prodA2Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", as("admin_a"))
      .expect(404);
  });

  it("does not call fetch when config enabled=false, consent is missing, or sentry_event_id is missing", async () => {
    // Config is currently enabled=false -> 409, fetch called 0 times
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(409);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Enable connector
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme-org",
        provider_project_ref: "42",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF,
      })
      .expect(200);

    // No consent -> 422, fetch called 0 times
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketNoConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Consent true but no sentry_event_id -> 422, fetch called 0 times
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketNoEventId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(422);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("blocks viewer and project_member on evidence-links and enforces cross-org/cross-product 404", async () => {
    for (const who of ["viewer_a", "pm_a"]) {
      await api()
        .get(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
        .set("Cookie", as(who))
        .expect(403);
      await api()
        .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send({ provider: "sentry" })
        .expect(403);
    }

    // Missing task:write permission (direct service RBAC check) -> 403
    const svc = app.get(SupportEvidenceService);
    await expect(
      svc.fetchAndLinkTicketEvidence(
        orgAId,
        {
          userId: "00000000-0000-4000-8000-000000000001",
          githubUserId: 900000043,
          permissions: new Set(["support_ticket:read"]),
        },
        prodA1Id,
        ticketWithConsentId,
        { provider: "sentry" },
      ),
    ).rejects.toMatchObject({ status: 403 });

    // Cross-org & cross-product -> 404
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Cookie", as("admin_b"))
      .expect(404);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ provider: "sentry" })
      .expect(404);
    await api()
      .get(`/support/products/${prodA2Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Cookie", as("admin_a"))
      .expect(404);
    await api()
      .post(`/support/products/${prodA2Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ provider: "sentry" })
      .expect(404);

    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("fetches Sentry event with mock HTTP, redacts PII, strips extra fields, upserts idempotently, and audits IDs only", async () => {
    fetchHandler = async (_url, init) => {
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      return new Response(
        JSON.stringify({
          projectID: "42",
          eventID: SAMPLE_EVENT_ID,
          groupID: "777",
          title: `Checkout error for bob@example.com phone 0912345678 ${FAKE_BEARER_IN_TITLE}`,
          dateCreated: "2026-12-28T02:00:00Z",
          platform: "javascript",
          tags: [
            { key: "environment", value: "staging" },
            { key: "release", value: "1.2.3" },
          ],
          entries: [
            {
              type: "exception",
              data: { values: [{ stacktrace: { frames: [{ filename: "secret_internal.ts" }] } }] },
            },
          ],
          user: { email: "bob@example.com", ip_address: "10.0.0.99" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const createRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(201);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const link = SupportTicketEvidenceLinkSchema.parse(createRes.body);
    expect(link.fetch_status).toBe("linked");
    expect(link.summary_redacted).toContain("[REDACTED]");
    expect(link.summary_redacted).not.toContain("bob@example.com");
    expect(link.summary_redacted).not.toContain("0912345678");
    expect(link.summary_redacted).not.toContain("leaked_payload_token_12345");
    expect(link.external_url).toBe(
      `https://sentry.io/organizations/acme-org/issues/777/events/${SAMPLE_EVENT_ID}/`,
    );
    expect(link.metadata_redacted).toEqual({
      eventID: SAMPLE_EVENT_ID,
      groupID: "777",
      projectID: "42",
      platform: "javascript",
      dateCreated: "2026-12-28T02:00:00Z",
      environment: "staging",
    });

    // Re-fetch upserts existing row (returns 200, same id)
    const updateRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ provider: "sentry" })
      .expect(200);
    expect(updateRes.body.id).toBe(link.id);

    // GET list returns 1 redacted row
    const listRes = await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    const list = SupportTicketEvidenceLinkListResponseSchema.parse(listRes.body);
    expect(list.items).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("secret_internal.ts");
    expect(JSON.stringify(list)).not.toContain(FAKE_SENTRY_TOKEN);

    // Verify audit event contains IDs only (no URL, token, summary, or stack)
    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata
         FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.evidence_linked'
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    const meta = auditRes.rows[0]!.metadata;
    expect(meta).toEqual({
      org_id: orgAId,
      product_id: prodA1Id,
      product_env_id: envA1StgId,
      ticket_id: ticketWithConsentId,
      evidence_link_id: link.id,
      provider: "sentry",
      external_ref_id: SAMPLE_EVENT_ID,
      actor_github_user_id: 900000041,
      outcome: "linked",
      error_code: null,
    });
    expect(JSON.stringify(meta)).not.toContain("sentry.io");
    expect(JSON.stringify(meta)).not.toContain(FAKE_SENTRY_TOKEN);
    expect(JSON.stringify(meta)).not.toContain("Checkout error");
  });

  it("marks scope_mismatch and clears summary/metadata when projectID, slug, or environment mismatches", async () => {
    // 1. Project ID mismatch
    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "999999",
          eventID: SAMPLE_EVENT_ID,
          groupID: "777",
          title: "Wrong project secret info",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200 },
      );

    const mismatchProj = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(200);
    expect(mismatchProj.body.fetch_status).toBe("scope_mismatch");
    expect(mismatchProj.body.last_error_code).toBe("scope_mismatch");
    expect(mismatchProj.body.summary_redacted).toBeNull();
    expect(mismatchProj.body.metadata_redacted).toBeNull();
    expect(mismatchProj.body.external_url).toBeNull();

    // 2. Environment tag mismatch
    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "42",
          eventID: SAMPLE_EVENT_ID,
          groupID: "777",
          title: "Prod event leaked to staging",
          tags: [{ key: "environment", value: "production" }],
        }),
        { status: 200 },
      );

    const mismatchEnv = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketWithConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(200);
    expect(mismatchEnv.body.fetch_status).toBe("scope_mismatch");
    expect(mismatchEnv.body.summary_redacted).toBeNull();
    expect(mismatchEnv.body.metadata_redacted).toBeNull();

    // 3. Slug in provider_project_ref cannot be verified against numeric projectID -> scope_mismatch
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1PrdId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "acme-org",
        provider_project_ref: "web-slug-not-numeric",
        provider_environment: "production",
        read_token_secret_ref: FAKE_SENTRY_REF,
      })
      .expect(200);

    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "42",
          eventID: SAMPLE_EVENT_ID_2,
          groupID: "888",
          title: "Slug unverified",
          tags: [{ key: "environment", value: "production" }],
        }),
        { status: 200 },
      );

    const mismatchSlug = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketPrdId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(201);
    expect(mismatchSlug.body.fetch_status).toBe("scope_mismatch");
    expect(mismatchSlug.body.summary_redacted).toBeNull();
    expect(mismatchSlug.body.metadata_redacted).toBeNull();
  });

  it("marks scope_mismatch and stores no summary/link when returned eventID differs from requested sentry_event_id", async () => {
    const ticketMismatchEventId = await createTicketViaEmbed({
      pk: stgPkA1,
      env: "staging",
      title: "Ticket with Sentry eventID mismatch",
      evidence: { sentry_event_id: SAMPLE_EVENT_ID },
      evidenceConsent: true,
    });

    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "42",
          eventID: SAMPLE_EVENT_ID_2,
          groupID: "777",
          title: "Sensitive summary from mismatched event",
          dateCreated: "2026-12-28T02:00:00Z",
          platform: "javascript",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const res = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketMismatchEventId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(201);

    expect(res.body.fetch_status).toBe("scope_mismatch");
    expect(res.body.last_error_code).toBe("scope_mismatch");
    expect(res.body.external_ref_id).toBe(SAMPLE_EVENT_ID);
    expect(res.body.external_url).toBeNull();
    expect(res.body.summary_redacted).toBeNull();
    expect(res.body.metadata_redacted).toBeNull();

    const dbRows = await pool.query<{
      fetch_status: string;
      last_error_code: string | null;
      external_url: string | null;
      summary_redacted: string | null;
      metadata_redacted: Record<string, unknown> | null;
    }>(
      `SELECT fetch_status, last_error_code, external_url, summary_redacted, metadata_redacted
         FROM support_ticket_evidence_links
        WHERE org_id = $1 AND ticket_id = $2`,
      [orgAId, ticketMismatchEventId],
    );
    expect(dbRows.rows).toHaveLength(1);
    expect(dbRows.rows[0]).toEqual({
      fetch_status: "scope_mismatch",
      last_error_code: "scope_mismatch",
      external_url: null,
      summary_redacted: null,
      metadata_redacted: null,
    });

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata
         FROM audit_events
        WHERE org_id = $1
          AND action = 'support_ticket.evidence_linked'
          AND metadata->>'ticket_id' = $2
        ORDER BY id DESC LIMIT 1`,
      [orgAId, ticketMismatchEventId],
    );
    const meta = auditRes.rows[0]!.metadata;
    expect(meta).toEqual({
      org_id: orgAId,
      product_id: prodA1Id,
      product_env_id: envA1StgId,
      ticket_id: ticketMismatchEventId,
      evidence_link_id: res.body.id,
      provider: "sentry",
      external_ref_id: SAMPLE_EVENT_ID,
      actor_github_user_id: 900000042,
      outcome: "scope_mismatch",
      error_code: "scope_mismatch",
    });
    expect(JSON.stringify(meta)).not.toContain("Sensitive summary");
    expect(JSON.stringify(meta)).not.toContain(SAMPLE_EVENT_ID_2);
  });

  it("records failed/not_found when mock HTTP redirects, exceeds 256 KiB, or has disallowed DB host", async () => {
    const ticket3Id = await createTicketViaEmbed({
      pk: stgPkA1,
      env: "staging",
      title: "Ticket 3 for failure modes",
      evidence: { sentry_event_id: SAMPLE_EVENT_ID_3 },
      evidenceConsent: true,
    });

    // Oversized > 256 KiB -> failed (response_too_large)
    fetchHandler = async () =>
      new Response("x".repeat(260 * 1024), {
        status: 200,
        headers: { "content-length": String(260 * 1024) },
      });
    const overRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticket3Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(201);
    expect(overRes.body.fetch_status).toBe("failed");
    expect(overRes.body.last_error_code).toBe("response_too_large");

    // 404 from Sentry -> not_found
    fetchHandler = async () => new Response("{}", { status: 404 });
    const nfRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticket3Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(200);
    expect(nfRes.body.fetch_status).toBe("not_found");
    expect(nfRes.body.last_error_code).toBe("sentry_not_found");

    // Disallowed host stored directly in DB -> failed (disallowed_host) with 0 fetch calls
    await pool.query(
      `UPDATE support_product_connector_configs
          SET api_base_url = 'https://evil.example.com'
        WHERE org_id = $1 AND product_env_id = $2 AND provider = 'sentry'`,
      [orgAId, envA1StgId],
    );
    fetchSpy.mockClear();
    const badHostRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticket3Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ provider: "sentry" })
      .expect(200);
    expect(badHostRes.body.fetch_status).toBe("failed");
    expect(badHostRes.body.last_error_code).toBe("disallowed_host");
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("PostHog (P8-06D): validates URL allowlist/scheme/userinfo/port, enforces RBAC/consent/cross-org, upserts idempotently without config/secret/fetch, and audits without URL", async () => {
    const a2EnvRes = await api()
      .get(`/projects/ev-proj-a2/support-product`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(a2EnvRes.body.id).toBe(prodA2Id);

    const a2Envs = await api()
      .get(`/projects/ev-proj-a2/support-product/environments`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const a2StgPk = a2Envs.body.items[0].publishable_key_id as string;

    const hsA2 = await api()
      .post("/support/embed/handshake")
      .send({
        publishable_key_id: a2StgPk,
        host_origin: "https://app2.example.com",
        sdk_version: "1.0.0",
        identity_token: signIdentityToken(
          validClaims({ product: "ev-prod-a2", env: "staging" }),
          FAKE_HMAC_SECRET,
        ),
      })
      .expect(200);

    const posthogTicketId = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA2.body.conversation_token}`)
        .send({
          kind: "bug",
          title: "Ticket on prodA2 with zero connector configs",
          description: "Repro steps for PostHog replay link.",
          evidence_consent: true,
        })
        .expect(201)
    ).body.id as string;

    // 1. Invalid URLs (wrong scheme, wrong host, userinfo, port, >2048 chars, invalid ref id) -> 422, 0 rows persisted
    const invalidBodies: Record<string, unknown>[] = [
      { provider: "posthog" },
      {
        provider: "posthog",
        external_url: "http://us.posthog.com/project/42/replay/ph_01",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "javascript:alert(1)",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "https://app.posthog.com/project/42/replay/ph_01",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "https://us.posthog.com.evil.example/project/42/replay/ph_01",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: ["https://", "u", ":", "p", "@us.posthog.com/project/42/replay/ph_01"].join(""),
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "https://us.posthog.com:8443/project/42/replay/ph_01",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "https://us.posthog.com:443/project/42/replay/ph_01",
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: `https://us.posthog.com/project/42/replay/${"a".repeat(2050)}`,
        external_ref_id: "ph_01",
      },
      {
        provider: "posthog",
        external_url: "https://us.posthog.com/project/42/replay/ph_01",
        external_ref_id: "bad session id!",
      },
    ];
    for (const badBody of invalidBodies) {
      await api()
        .post(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send(badBody)
        .expect(422);
    }

    const afterInvalid = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM support_ticket_evidence_links
        WHERE org_id = $1 AND ticket_id = $2 AND provider = 'posthog'`,
      [orgAId, posthogTicketId],
    );
    expect(Number(afterInvalid.rows[0]!.count)).toBe(0);

    // 2. RBAC & cross-org & missing consent
    const validUsPayload = {
      provider: "posthog",
      external_url: "https://us.posthog.com/project/42/replay/0190a1b2-c3d4-7e5f-8a9b-0123456789ab?t=15",
      external_ref_id: "0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
    };

    for (const who of ["viewer_a", "pm_a"]) {
      await api()
        .post(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send(validUsPayload)
        .expect(403);
    }

    const svc = app.get(SupportEvidenceService);
    await expect(
      svc.fetchAndLinkTicketEvidence(
        orgAId,
        {
          userId: "00000000-0000-4000-8000-000000000001",
          githubUserId: 900000043,
          permissions: new Set(["support_ticket:read"]),
        },
        prodA2Id,
        posthogTicketId,
        validUsPayload,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // Cross-org -> 404
    await api()
      .post(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send(validUsPayload)
      .expect(404);

    // Missing consent -> 422
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketNoConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(validUsPayload)
      .expect(422);

    // 3. Happy path US host (no connector config, no secret, 0 fetch calls) -> 201
    const createdRes = await api()
      .post(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(validUsPayload)
      .expect(201);

    const createdLink = SupportTicketEvidenceLinkSchema.parse(createdRes.body);
    expect(createdLink.provider).toBe("posthog");
    expect(createdLink.external_ref_id).toBe(validUsPayload.external_ref_id);
    expect(createdLink.external_url).toBe(validUsPayload.external_url);
    expect(createdLink.fetch_status).toBe("linked");
    expect(createdLink.last_error_code).toBeNull();
    expect(createdLink.summary_redacted).toBeNull();
    expect(createdLink.metadata_redacted).toEqual({ source: "user_pasted" });

    // 4. Idempotent upsert with EU host -> 200, same id
    const validEuPayload = {
      provider: "posthog",
      external_url: "https://eu.posthog.com/project/42/replay/0190a1b2-c3d4-7e5f-8a9b-0123456789ab?t=30",
      external_ref_id: "0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
    };
    const updatedRes = await api()
      .post(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validEuPayload)
      .expect(200);
    expect(updatedRes.body.id).toBe(createdLink.id);
    expect(updatedRes.body.external_url).toBe(validEuPayload.external_url);
    expect(updatedRes.body.fetch_status).toBe("linked");
    expect(updatedRes.body.summary_redacted).toBeNull();
    expect(updatedRes.body.metadata_redacted).toEqual({ source: "user_pasted" });

    const listRes = await api()
      .get(`/support/products/${prodA2Id}/tickets/${posthogTicketId}/evidence-links`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    expect(listRes.body.items).toHaveLength(1);

    // 5. Fetch was NEVER called; audit logs IDs & outcome only (no URL)
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata
         FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.evidence_linked'
          AND target_id = $2
        ORDER BY id DESC LIMIT 1`,
      [orgAId, createdLink.id],
    );
    const auditMeta = auditRes.rows[0]!.metadata;
    expect(auditMeta).toEqual({
      org_id: orgAId,
      product_id: prodA2Id,
      product_env_id: a2Envs.body.items[0].id,
      ticket_id: posthogTicketId,
      evidence_link_id: createdLink.id,
      provider: "posthog",
      external_ref_id: validEuPayload.external_ref_id,
      actor_github_user_id: 900000041,
      outcome: "linked",
      error_code: null,
    });
    expect(JSON.stringify(auditMeta)).not.toContain("posthog.com");
    expect(JSON.stringify(auditMeta)).not.toContain("replay");
  });
});
