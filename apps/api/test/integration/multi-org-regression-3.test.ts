import { createHmac, randomBytes } from "node:crypto";
import {
  SupportProductConnectorConfigSchema,
  SupportTicketEvidenceLinkListResponseSchema,
  SupportTicketEvidenceLinkSchema,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, type Pool } from "@aidevteam/db";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { testConfig } from "../helpers";
import {
  ALPHA_ORG,
  BETA_ORG,
  createSessionCookie,
  setupTwoOrgFixtures,
  type TwoOrgFixtures,
} from "../two-org-fixtures";

/**
 * P10-02F: Multi-org tenant isolation regression suite for 0.15 Support Evidence endpoints.
 *
 * Covers:
 *   1-2. Connector config isolation (GET/PUT cross-org 404, same-org cross-product 404, strict body/query)
 *   3-4. Evidence link isolation (POST cross-org 404 + fetchSpy 0 calls, GET list isolation)
 *   5-6. DB composite FK enforcement on support_product_connector_configs & support_ticket_evidence_links
 *   7.   DB cascade deletes (ticket -> evidence links, environment -> connector configs)
 *   8.   Audit trail isolation on denied & rejected operations (actor org only, zero cross-org ID leakage)
 *
 * MUTATION CHECKS (verified locally and reverted; never committed in src):
 *   Mutation A (connector config org_id guard):
 *     In `apps/api/src/support/evidence/support-evidence.service.ts`:
 *       - In `requireProductEnvironment`, remove `e.org_id = $1` (and `p.org_id = e.org_id`)
 *       - In `getSentryConnectorConfig`, remove `org_id = $1` from the SELECT WHERE clause
 *     Expected red tests: Case 1 fails because Org B GET returns 200 with Org A's config
 *     (instead of 404) and Org B PUT hits FK 500 instead of 404.
 *
 *   Mutation B (evidence links / ticket org_id guard):
 *     In `apps/api/src/support/evidence/support-evidence.service.ts`:
 *       - In `requireTicket`, remove `t.org_id = $1` (and `p.org_id = t.org_id`)
 *       - In `listTicketEvidenceLinks`, remove `org_id = $1` from the SELECT WHERE clause
 *     Expected red tests: Case 3 & Case 4 fail because Org B POST reaches config lookup (409/201)
 *     or leaks Org A's ticket evidence links with 200 instead of 404.
 */

const ORIGIN = "https://cc.example.com";
const FAKE_HMAC_SECRET = ["fake", "p1002f", "hmac", "secret", "01"].join("-");
const FAKE_HMAC_REF = "env:AIDEV_SECRET_SUPPORT_P1002F_HMAC";
const FAKE_SENTRY_TOKEN_A = ["snt", "rys_"].join("") + ["fake", "p1002f", "alpha", "token"].join("_");
const FAKE_SENTRY_TOKEN_B = ["snt", "rys_"].join("") + ["fake", "p1002f", "beta", "token"].join("_");
const FAKE_SENTRY_REF_A = "env:AIDEV_SECRET_SUPPORT_P1002F_SENTRY_A";
const FAKE_SENTRY_REF_B = "env:AIDEV_SECRET_SUPPORT_P1002F_SENTRY_B";

const SAMPLE_TENANT = "a1".repeat(32);
const SAMPLE_EVENT_A = "11111111222222223333333344444444";
const SAMPLE_EVENT_CASCADE = "55555555666666667777777788888888";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

function signIdentityToken(payload: Record<string, unknown>, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

let pool: Pool;
let app: INestApplication;
let fixtures: TwoOrgFixtures;

let alphaCookie = "";
let alphaMaintainerCookie = "";
let betaCookie = "";
let betaViewerCookie = "";
let betaPmCookie = "";
let multiOrgCookie = "";

let prodA1Id = "";
let prodA2Id = "";
let prodBId = "";
let envA1StgId = "";
let envA2StgId = "";
let envBStgId = "";
let pkA1Stg = "";
let pkBStg = "";

let ticketA1Id = "";
let ticketANoConsentId = "";
let ticketB1Id = "";

let fetchHandler: (url: string, init?: RequestInit) => Promise<Response>;
let fetchSpy: ReturnType<typeof vi.fn>;

const api = () => request(app.getHttpServer());

async function createAllowlistedUser(githubUserId: number, login: string): Promise<string> {
  await pool.query(
    "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User P10-02F') ON CONFLICT DO NOTHING",
    [githubUserId],
  );
  const res = await pool.query<{ id: string }>(
    `INSERT INTO users (github_user_id, github_login)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
     RETURNING id`,
    [githubUserId, login],
  );
  return res.rows[0]!.id;
}

async function createTicketViaEmbed(params: {
  pk: string;
  productSlug: string;
  env: "staging" | "production";
  title: string;
  evidence?: Record<string, unknown>;
  evidenceConsent?: boolean;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    v: 1,
    product: params.productSlug,
    env: params.env,
    sub: "usr_p1002f_001",
    tenant: SAMPLE_TENANT,
    iat: now - 10,
    exp: now + 300,
    nonce: `nonce_${randomBytes(12).toString("hex")}`,
  };

  const hs = await api()
    .post("/support/embed/handshake")
    .send({
      publishable_key_id: params.pk,
      host_origin: "https://app.example.com",
      sdk_version: "1.0.0",
      identity_token: signIdentityToken(claims, FAKE_HMAC_SECRET),
    })
    .expect(200);

  const res = await api()
    .post("/support/embed/tickets")
    .set("Authorization", `Bearer ${hs.body.conversation_token}`)
    .send({
      kind: "bug",
      title: params.title,
      description: "Repro steps for P10-02F multi-org isolation test.",
      ...(params.evidence !== undefined ? { evidence: params.evidence } : {}),
      ...(params.evidenceConsent !== undefined ? { evidence_consent: params.evidenceConsent } : {}),
    })
    .expect(201);
  return res.body.id as string;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }

  process.env.AIDEV_SECRET_SUPPORT_P1002F_HMAC = FAKE_HMAC_SECRET;
  process.env.AIDEV_SECRET_SUPPORT_P1002F_SENTRY_A = FAKE_SENTRY_TOKEN_A;
  process.env.AIDEV_SECRET_SUPPORT_P1002F_SENTRY_B = FAKE_SENTRY_TOKEN_B;

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);

  fixtures = await setupTwoOrgFixtures(pool);
  alphaCookie = await createSessionCookie(pool, fixtures.alpha.userId, fixtures.alpha.orgId);
  betaCookie = await createSessionCookie(pool, fixtures.beta.userId, fixtures.beta.orgId);

  const alphaMaintainerId = await createAllowlistedUser(900000301, "test-hoc-vien-p1002f-maint-a");
  await grantRole(pool, 900000301, ALPHA_ORG.slug, "maintainer");
  alphaMaintainerCookie = await createSessionCookie(pool, alphaMaintainerId, fixtures.alpha.orgId);

  const betaViewerId = await createAllowlistedUser(900000302, "test-hoc-vien-p1002f-view-b");
  await grantRole(pool, 900000302, BETA_ORG.slug, "viewer");
  betaViewerCookie = await createSessionCookie(pool, betaViewerId, fixtures.beta.orgId);

  const betaPmId = await createAllowlistedUser(900000303, "test-hoc-vien-p1002f-pm-b");
  await grantRole(pool, 900000303, BETA_ORG.slug, "project_member");
  betaPmCookie = await createSessionCookie(pool, betaPmId, fixtures.beta.orgId);

  const multiUserId = await createAllowlistedUser(900000304, "test-hoc-vien-p1002f-multi");
  await grantRole(pool, 900000304, ALPHA_ORG.slug, "org_admin");
  await grantRole(pool, 900000304, BETA_ORG.slug, "org_admin");
  multiOrgCookie = await createSessionCookie(pool, multiUserId, fixtures.beta.orgId);

  fetchHandler = async () => new Response("{}", { status: 404 });
  fetchSpy = vi.fn((targetUrl: string | URL | Request, init?: RequestInit) =>
    fetchHandler(String(targetUrl), init),
  );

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

  // Create a second project in Org A so we have 2 distinct products in Org A + 1 product in Org B
  await api()
    .post("/projects")
    .set("Origin", ORIGIN)
    .set("Cookie", alphaCookie)
    .send({ slug: "alpha-proj-2", name: "Alpha Project 2" })
    .expect(201);

  prodA1Id = (
    await api()
      .post(`/projects/${fixtures.alpha.projectSlug}/support-product`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ product_slug: "p1002f-prod-a1", display_name: "P1002F Prod A1" })
      .expect(201)
  ).body.id as string;

  prodA2Id = (
    await api()
      .post("/projects/alpha-proj-2/support-product")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ product_slug: "p1002f-prod-a2", display_name: "P1002F Prod A2" })
      .expect(201)
  ).body.id as string;

  prodBId = (
    await api()
      .post(`/projects/${fixtures.beta.projectSlug}/support-product`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ product_slug: "p1002f-prod-b1", display_name: "P1002F Prod B1" })
      .expect(201)
  ).body.id as string;

  const envA1 = (
    await api()
      .post(`/projects/${fixtures.alpha.projectSlug}/support-product/environments`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: FAKE_HMAC_REF,
      })
      .expect(201)
  ).body as { id: string; publishable_key_id: string };
  envA1StgId = envA1.id;
  pkA1Stg = envA1.publishable_key_id;

  const envA2 = (
    await api()
      .post("/projects/alpha-proj-2/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: FAKE_HMAC_REF,
      })
      .expect(201)
  ).body as { id: string };
  envA2StgId = envA2.id;

  const envB = (
    await api()
      .post(`/projects/${fixtures.beta.projectSlug}/support-product/environments`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: FAKE_HMAC_REF,
      })
      .expect(201)
  ).body as { id: string; publishable_key_id: string };
  envBStgId = envB.id;
  pkBStg = envB.publishable_key_id;

  ticketA1Id = await createTicketViaEmbed({
    pk: pkA1Stg,
    productSlug: "p1002f-prod-a1",
    env: "staging",
    title: "Alpha ticket with Sentry event",
    evidence: { sentry_event_id: SAMPLE_EVENT_A },
    evidenceConsent: true,
  });

  ticketANoConsentId = await createTicketViaEmbed({
    pk: pkA1Stg,
    productSlug: "p1002f-prod-a1",
    env: "staging",
    title: "Alpha ticket without consent",
  });

  ticketB1Id = await createTicketViaEmbed({
    pk: pkBStg,
    productSlug: "p1002f-prod-b1",
    env: "staging",
    title: "Beta ticket with same Sentry event",
    evidence: { sentry_event_id: SAMPLE_EVENT_A },
    evidenceConsent: true,
  });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

beforeEach(() => {
  fetchSpy.mockClear();
});

describe("P10-02F: Multi-org isolation for 0.15 support evidence endpoints", () => {
  it("1. Connector config of Org A cannot be read or written from Org B (404), and ignores org spoofing", async () => {
    const putAlpha = await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "alpha-sentry-org",
        provider_project_ref: "101",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF_A,
      })
      .expect(200);
    expect(SupportProductConnectorConfigSchema.parse(putAlpha.body).provider_org_slug).toBe("alpha-sentry-org");

    // Org B cannot GET Org A's config (direct, mixed product/env, or spoofed query) -> 404
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry?org_id=${fixtures.alpha.orgId}`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .get(`/support/products/${prodBId}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envBStgId}/connectors/sentry`)
      .set("Cookie", betaCookie)
      .expect(404);

    // Org B cannot overwrite Org A's config -> 404; strict body rejects org_id -> 422
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        enabled: false,
        api_base_url: "https://sentry.io",
        provider_org_slug: "tamper-org",
        provider_project_ref: "999",
        read_token_secret_ref: FAKE_SENTRY_REF_B,
      })
      .expect(404);
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        enabled: false,
        api_base_url: "https://sentry.io",
        provider_org_slug: "tamper-org",
        provider_project_ref: "999",
        read_token_secret_ref: FAKE_SENTRY_REF_B,
        org_id: fixtures.alpha.orgId,
      })
      .expect(422);

    // Multi-org admin whose active session is Beta still gets 404 on Org A's product/env
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", multiOrgCookie)
      .expect(404);

    // Org A's config remained intact
    const alphaCheck = await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(alphaCheck.body.provider_org_slug).toBe("alpha-sentry-org");
    expect(alphaCheck.body.provider_project_ref).toBe("101");
    expect(alphaCheck.body.enabled).toBe(true);
  });

  it("2. Same-org cross-product env mismatch returns 404, and products remain isolated within Org A and Org B", async () => {
    // Product 2 in Org A combined with Env of Product 1 in Org A -> 404
    await api()
      .get(`/support/products/${prodA2Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", alphaCookie)
      .expect(404);
    await api()
      .put(`/support/products/${prodA2Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "alpha-p2-org",
        provider_project_ref: "202",
        read_token_secret_ref: FAKE_SENTRY_REF_A,
      })
      .expect(404);

    // Product 1 in Org A combined with Env of Product 2 in Org A -> 404
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA2StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "alpha-p2-org",
        provider_project_ref: "202",
        read_token_secret_ref: FAKE_SENTRY_REF_A,
      })
      .expect(404);

    // Configure Org A's Prod A2 and Org B's Prod B independently
    await api()
      .put(`/support/products/${prodA2Id}/environments/${envA2StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "alpha-p2-org",
        provider_project_ref: "202",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF_A,
      })
      .expect(200);

    await api()
      .put(`/support/products/${prodBId}/environments/${envBStgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "beta-sentry-org",
        provider_project_ref: "303",
        provider_environment: "staging",
        read_token_secret_ref: FAKE_SENTRY_REF_B,
      })
      .expect(200);

    // Verify each product keeps its own config
    const getA1 = await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(getA1.body.provider_project_ref).toBe("101");

    const getB = await api()
      .get(`/support/products/${prodBId}/environments/${envBStgId}/connectors/sentry`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(getB.body.provider_project_ref).toBe("303");
  });

  it("3. Evidence link POST for Org A's ticket from Org B session returns 404 with 0 Sentry fetch calls", async () => {
    fetchHandler = async () => {
      throw new Error("Sentry fetch must not be called for cross-org or cross-product requests");
    };

    // Org B admin targeting Org A's product+ticket (and mixed product/ticket, and spoofed query) -> 404
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(404);

    await api()
      .post(`/support/products/${prodBId}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(404);

    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links?org_id=${fixtures.alpha.orgId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(404);

    // Multi-org admin with active org Beta -> 404
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", multiOrgCookie)
      .send({ provider: "sentry" })
      .expect(404);

    // Same-org cross-product: Org A admin using prodA2 with ticket from prodA1 -> 404
    await api()
      .post(`/support/products/${prodA2Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ provider: "sentry" })
      .expect(404);

    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("4. Evidence link GET list isolates Org A links from Org B even for identical sentry_event_id", async () => {
    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "101",
          eventID: SAMPLE_EVENT_A,
          groupID: "9001",
          title: "Alpha checkout failure",
          dateCreated: "2026-12-28T03:00:00Z",
          platform: "node",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const createdA = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaMaintainerCookie)
      .send({ provider: "sentry" })
      .expect(201);
    const linkA = SupportTicketEvidenceLinkSchema.parse(createdA.body);
    expect(linkA.fetch_status).toBe("linked");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Org B cannot GET Org A's ticket evidence links (by prodA1 or prodB) -> 404
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .get(`/support/products/${prodBId}/tickets/${ticketA1Id}/evidence-links`)
      .set("Cookie", betaCookie)
      .expect(404);

    // Same-org cross-product GET -> 404
    await api()
      .get(`/support/products/${prodA2Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Cookie", alphaCookie)
      .expect(404);

    // Org B's own ticket (even with the same SAMPLE_EVENT_A) initially has empty list
    const listBBefore = await api()
      .get(`/support/products/${prodBId}/tickets/${ticketB1Id}/evidence-links`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(SupportTicketEvidenceLinkListResponseSchema.parse(listBBefore.body).items).toEqual([]);
    expect(JSON.stringify(listBBefore.body)).not.toContain(linkA.id);
    expect(JSON.stringify(listBBefore.body)).not.toContain("Alpha checkout failure");

    // Org B fetches its own Sentry event -> creates a separate row strictly under Org B
    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "303",
          eventID: SAMPLE_EVENT_A,
          groupID: "9002",
          title: "Beta checkout failure",
          dateCreated: "2026-12-28T03:05:00Z",
          platform: "node",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const createdB = await api()
      .post(`/support/products/${prodBId}/tickets/${ticketB1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(201);
    expect(createdB.body.id).not.toBe(linkA.id);

    const listBAfter = await api()
      .get(`/support/products/${prodBId}/tickets/${ticketB1Id}/evidence-links`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(listBAfter.body.items).toHaveLength(1);
    expect(listBAfter.body.items[0].id).toBe(createdB.body.id);
    expect(listBAfter.body.items[0].summary_redacted).toBe("Beta checkout failure");
  });

  it("5. DB composite FK blocks cross-org and cross-product inserts in support_product_connector_configs", async () => {
    // (org B, prod A1, env A1) -> rejected
    await expect(
      pool.query(
        `INSERT INTO support_product_connector_configs (
           org_id, product_id, product_env_id, provider, enabled, api_base_url,
           provider_org_slug, provider_project_ref, read_token_secret_ref
         ) VALUES ($1, $2, $3, 'posthog', true, 'https://sentry.io', 'x', '101', $4)`,
        [fixtures.beta.orgId, prodA1Id, envA1StgId, FAKE_SENTRY_REF_B],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_product_connector_configs_env_same_org_fk",
    });

    // (org A, prod B, env B) -> rejected
    await expect(
      pool.query(
        `INSERT INTO support_product_connector_configs (
           org_id, product_id, product_env_id, provider, enabled, api_base_url,
           provider_org_slug, provider_project_ref, read_token_secret_ref
         ) VALUES ($1, $2, $3, 'posthog', true, 'https://sentry.io', 'x', '303', $4)`,
        [fixtures.alpha.orgId, prodBId, envBStgId, FAKE_SENTRY_REF_A],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_product_connector_configs_env_same_org_fk",
    });

    // Same-org mismatched product_id (org A, prod A2, env A1) -> rejected
    await expect(
      pool.query(
        `INSERT INTO support_product_connector_configs (
           org_id, product_id, product_env_id, provider, enabled, api_base_url,
           provider_org_slug, provider_project_ref, read_token_secret_ref
         ) VALUES ($1, $2, $3, 'posthog', true, 'https://sentry.io', 'x', '101', $4)`,
        [fixtures.alpha.orgId, prodA2Id, envA1StgId, FAKE_SENTRY_REF_A],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_product_connector_configs_env_same_org_fk",
    });
  });

  it("6. DB composite FKs block cross-org and cross-product inserts in support_ticket_evidence_links", async () => {
    // Ticket org A + env org B -> rejected by env_same_org_product_fk
    await expect(
      pool.query(
        `INSERT INTO support_ticket_evidence_links (
           org_id, product_id, product_env_id, ticket_id, provider, external_ref_id,
           fetch_status, fetched_by_user_id, fetched_by_github_user_id
         ) VALUES ($1, $2, $3, $4, 'sentry', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'linked', $5, $6)`,
        [
          fixtures.alpha.orgId,
          prodA1Id,
          envBStgId,
          ticketA1Id,
          fixtures.alpha.userId,
          fixtures.alpha.githubUserId,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_ticket_evidence_links_env_same_org_product_fk",
    });

    // Org B + prod B + env B + ticket org A -> rejected by ticket_same_org_product_fk
    await expect(
      pool.query(
        `INSERT INTO support_ticket_evidence_links (
           org_id, product_id, product_env_id, ticket_id, provider, external_ref_id,
           fetch_status, fetched_by_user_id, fetched_by_github_user_id
         ) VALUES ($1, $2, $3, $4, 'sentry', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'linked', $5, $6)`,
        [
          fixtures.beta.orgId,
          prodBId,
          envBStgId,
          ticketA1Id,
          fixtures.beta.userId,
          fixtures.beta.githubUserId,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_ticket_evidence_links_ticket_same_org_product_fk",
    });

    // Same-org mismatched product_id (org A, prod A2, env A1, ticket A1) -> rejected
    await expect(
      pool.query(
        `INSERT INTO support_ticket_evidence_links (
           org_id, product_id, product_env_id, ticket_id, provider, external_ref_id,
           fetch_status, fetched_by_user_id, fetched_by_github_user_id
         ) VALUES ($1, $2, $3, $4, 'sentry', 'cccccccccccccccccccccccccccccccc', 'linked', $5, $6)`,
        [
          fixtures.alpha.orgId,
          prodA2Id,
          envA1StgId,
          ticketA1Id,
          fixtures.alpha.userId,
          fixtures.alpha.githubUserId,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_ticket_evidence_links_ticket_same_org_product_fk",
    });

    // Same-org mismatched env from product 2 (org A, prod A1, env A2, ticket A1) -> rejected
    await expect(
      pool.query(
        `INSERT INTO support_ticket_evidence_links (
           org_id, product_id, product_env_id, ticket_id, provider, external_ref_id,
           fetch_status, fetched_by_user_id, fetched_by_github_user_id
         ) VALUES ($1, $2, $3, $4, 'sentry', 'dddddddddddddddddddddddddddddddd', 'linked', $5, $6)`,
        [
          fixtures.alpha.orgId,
          prodA1Id,
          envA2StgId,
          ticketA1Id,
          fixtures.alpha.userId,
          fixtures.alpha.githubUserId,
        ],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "support_ticket_evidence_links_env_same_org_product_fk",
    });
  });

  it("7. ON DELETE CASCADE removes evidence links when ticket is deleted and connector configs when env is deleted", async () => {
    const ticketCascadeId = await createTicketViaEmbed({
      pk: pkA1Stg,
      productSlug: "p1002f-prod-a1",
      env: "staging",
      title: "Cascade test ticket",
      evidence: { sentry_event_id: SAMPLE_EVENT_CASCADE },
      evidenceConsent: true,
    });

    const ticketBCascadeId = await createTicketViaEmbed({
      pk: pkBStg,
      productSlug: "p1002f-prod-b1",
      env: "staging",
      title: "Beta control ticket for cascade check",
      evidence: { sentry_event_id: SAMPLE_EVENT_CASCADE },
      evidenceConsent: true,
    });

    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "101",
          eventID: SAMPLE_EVENT_CASCADE,
          groupID: "9009",
          title: "Cascade link title",
          dateCreated: "2026-12-28T04:00:00Z",
          platform: "node",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const cascadeLinkRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketCascadeId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ provider: "sentry" })
      .expect(201);
    const cascadeLinkId = cascadeLinkRes.body.id as string;

    fetchHandler = async () =>
      new Response(
        JSON.stringify({
          projectID: "303",
          eventID: SAMPLE_EVENT_CASCADE,
          groupID: "9010",
          title: "Beta cascade control link",
          dateCreated: "2026-12-28T04:00:00Z",
          platform: "node",
          tags: [{ key: "environment", value: "staging" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const betaControlLinkRes = await api()
      .post(`/support/products/${prodBId}/tickets/${ticketBCascadeId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(201);
    const betaControlLinkId = betaControlLinkRes.body.id as string;

    const beforeTicketLinks = await pool.query<{ id: string }>(
      "SELECT id FROM support_ticket_evidence_links WHERE ticket_id = $1",
      [ticketCascadeId],
    );
    expect(beforeTicketLinks.rows).toHaveLength(1);

    await pool.query("DELETE FROM support_tickets WHERE id = $1", [ticketCascadeId]);

    const afterTicketLinks = await pool.query<{ id: string }>(
      "SELECT id FROM support_ticket_evidence_links WHERE id = $1",
      [cascadeLinkId],
    );
    expect(afterTicketLinks.rows).toHaveLength(0);

    // Org B's evidence link remained untouched
    const betaLinks = await pool.query<{ id: string }>(
      "SELECT id FROM support_ticket_evidence_links WHERE id = $1 AND org_id = $2",
      [betaControlLinkId, fixtures.beta.orgId],
    );
    expect(betaLinks.rows).toHaveLength(1);

    // Dedicated environment on prodA2 with connector config -> deleting env cascades config delete
    const envA2Prd = (
      await api()
        .post("/projects/alpha-proj-2/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", alphaCookie)
        .send({
          environment: "production",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_HMAC_REF,
        })
        .expect(201)
    ).body as { id: string };

    const cfgRes = await api()
      .put(`/support/products/${prodA2Id}/environments/${envA2Prd.id}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "alpha-cascade-org",
        provider_project_ref: "209",
        read_token_secret_ref: FAKE_SENTRY_REF_A,
      })
      .expect(200);
    const cascadeCfgId = cfgRes.body.id as string;

    await pool.query("DELETE FROM support_product_environments WHERE id = $1", [envA2Prd.id]);

    const afterEnvCfg = await pool.query<{ id: string }>(
      "SELECT id FROM support_product_connector_configs WHERE id = $1",
      [cascadeCfgId],
    );
    expect(afterEnvCfg.rows).toHaveLength(0);

    // Org B's connector config remained untouched
    const betaCfgs = await pool.query<{ id: string }>(
      "SELECT id FROM support_product_connector_configs WHERE org_id = $1 AND product_env_id = $2",
      [fixtures.beta.orgId, envBStgId],
    );
    expect(betaCfgs.rows).toHaveLength(1);
  });

  it("8. Denied & rejected requests never write audits to the other org or leak cross-org resource IDs", async () => {
    const startIdRes = await pool.query<{ max_id: string }>(
      "SELECT COALESCE(MAX(id), 0)::text AS max_id FROM audit_events",
    );
    const startAuditId = Number(startIdRes.rows[0]!.max_id);

    // 8a. Cross-org 404 requests by Org B admin -> current service writes 0 audit rows on 404
    await api()
      .get(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "beta-org",
        provider_project_ref: "303",
        read_token_secret_ref: FAKE_SENTRY_REF_B,
      })
      .expect(404);
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ provider: "sentry" })
      .expect(404);

    // 8b. Cross-org RBAC denials (viewer_b / pm_b) -> 403, audit written ONLY to actor's org (Org B), route template only
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaViewerCookie)
      .send({ enabled: false })
      .expect(403);
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Cookie", betaPmCookie)
      .expect(403);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketA1Id}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaViewerCookie)
      .send({ provider: "sentry" })
      .expect(403);

    // 8c. Secret-like rejection when Org B admin targets Org A's connector path -> 422 audit written ONLY to Org B
    const secretLike = ["gh", "p_"].join("") + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    await api()
      .put(`/support/products/${prodA1Id}/environments/${envA1StgId}/connectors/sentry`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        enabled: true,
        api_base_url: "https://sentry.io",
        provider_org_slug: "beta-org",
        provider_project_ref: "303",
        read_token_secret_ref: secretLike,
      })
      .expect(422);

    const betaAudits = await pool.query<{
      org_id: string | null;
      action: string;
      target_id: string | null;
      metadata: Record<string, unknown>;
    }>(
      `SELECT org_id, action, target_id, metadata
         FROM audit_events
        WHERE id > $1
        ORDER BY id ASC`,
      [startAuditId],
    );

    // Zero audits should be written under Org A for Org B's rejected calls
    expect(betaAudits.rows.filter((r) => r.org_id === fixtures.alpha.orgId)).toHaveLength(0);

    // Expect 3 rbac.denied + 1 security.secret_like_rejected, all scoped to Org B
    expect(betaAudits.rows).toHaveLength(4);
    expect(betaAudits.rows.every((r) => r.org_id === fixtures.beta.orgId)).toBe(true);
    expect(betaAudits.rows.filter((r) => r.action === "rbac.denied")).toHaveLength(3);
    expect(betaAudits.rows.filter((r) => r.action === "security.secret_like_rejected")).toHaveLength(1);

    // None of Org A's IDs or the secret-like string appear anywhere in the audit records
    const serializedBetaAudits = JSON.stringify(betaAudits.rows);
    for (const forbidden of [fixtures.alpha.orgId, prodA1Id, envA1StgId, ticketA1Id, secretLike]) {
      expect(serializedBetaAudits).not.toContain(forbidden);
    }

    // 8d. Same-org rejected evidence fetch (no consent -> 422) writes audit strictly under actor's org (Org A)
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${ticketANoConsentId}/evidence-links`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ provider: "sentry" })
      .expect(422);

    const alphaRejectAudits = await pool.query<{
      org_id: string | null;
      action: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT org_id, action, metadata
         FROM audit_events
        WHERE id > $1 AND action = 'support_ticket.evidence_fetch_failed'
        ORDER BY id ASC`,
      [startAuditId],
    );
    expect(alphaRejectAudits.rows).toHaveLength(1);
    expect(alphaRejectAudits.rows[0]!.org_id).toBe(fixtures.alpha.orgId);
    expect(alphaRejectAudits.rows[0]!.metadata).toMatchObject({
      org_id: fixtures.alpha.orgId,
      product_id: prodA1Id,
      ticket_id: ticketANoConsentId,
      outcome: "rejected",
      error_code: "evidence_consent_required",
    });
  });
});
