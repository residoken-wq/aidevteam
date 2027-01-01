import {
  SupportAdminTicketDetailSchema,
  SupportAdminTicketListResponseSchema,
  SupportTicketDuplicateLinkResponseSchema,
  SupportTicketDuplicateUnlinkResponseSchema,
  SupportTicketFixVerificationCreateResponseSchema,
  SupportTicketFixVerificationGetResponseSchema,
  SupportTicketHotfixLinkResponseSchema,
  SupportTicketHotfixUnlinkResponseSchema,
  SupportTicketSeverityDecisionResponseSchema,
  SupportTicketStatusChangeResponseSchema,
  SupportTicketStatusFeedbackPublishResponseSchema,
  SupportTicketStatusFeedbackResponseSchema,
  SupportTicketSuggestionsResponseSchema,
  SupportTicketTaskCreateResponseSchema,
} from "@aidevteam/contracts";
import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, purgeExpiredSupportData, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

// Fake token assembled at runtime so secret scanners do not flag the fixture.
const FAKE_GITHUB_PAT = "ghp_" + "1234567890abcdef1234567890abcdef123456";

const ORIGIN = "https://cc.example.com";
const FAKE_SECRET_STG = ["fake", "support", "ticket", "hmac", "secret", "01"].join("-");
const FAKE_SECRET_PRD = ["fake", "support", "ticket", "hmac", "secret", "02"].join("-");
const FAKE_ENV_REF_STG = "env:AIDEV_SECRET_SUPPORT_TICKET_TEST_STG";
const FAKE_ENV_REF_PRD = "env:AIDEV_SECRET_SUPPORT_TICKET_TEST_PRD";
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

describe("Support Tickets, Consent & PII Redaction (P8-04A)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  const tokens: Record<string, string> = {};
  let orgAId = "";
  let orgBId = "";
  let prodA1Id = "";
  let prodA2Id = "";
  let prodBId = "";
  let stgPkA1 = "";
  let prdPkA1 = "";
  let stgPkA2 = "";

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());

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

  async function handshake(
    publishableKeyId: string,
    identityToken?: string,
    releaseVersion?: string,
  ): Promise<{ conversation_id: string; conversation_token: string }> {
    const res = await api()
      .post("/support/embed/handshake")
      .send({
        publishable_key_id: publishableKeyId,
        host_origin: "https://app.example.com",
        sdk_version: "1.0.0",
        ...(releaseVersion !== undefined ? { release_version: releaseVersion } : {}),
        ...(identityToken !== undefined ? { identity_token: identityToken } : {}),
      })
      .expect(200);
    return res.body as { conversation_id: string; conversation_token: string };
  }

  beforeAll(async () => {
    process.env.AIDEV_SECRET_SUPPORT_TICKET_TEST_STG = FAKE_SECRET_STG;
    process.env.AIDEV_SECRET_SUPPORT_TICKET_TEST_PRD = FAKE_SECRET_PRD;

    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const testUsers = [900000031, 900000032, 900000033, 900000034, 900000035];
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

    await grantRole(pool, 900000031, "org-test-a", "org_admin");
    await grantRole(pool, 900000032, "org-test-a", "maintainer");
    await grantRole(pool, 900000033, "org-test-a", "viewer");
    await grantRole(pool, 900000034, "org-test-a", "project_member");
    await grantRole(pool, 900000035, "org-test-b", "org_admin");

    tokens.admin_a = await sessionFor(pool, 900000031);
    tokens.maintainer_a = await sessionFor(pool, 900000032);
    tokens.viewer_a = await sessionFor(pool, 900000033);
    tokens.pm_a = await sessionFor(pool, 900000034);
    tokens.admin_b = await sessionFor(pool, 900000035);

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    app = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 100,
            handshakePerKey: 200,
            messagePerIp: 100,
            messagePerConversation: 20,
          },
        },
      }),
      pool,
      githubClient: noGithub,
    });
    await app.init();

    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_a")).send({ slug: "demo-erp", name: "Demo ERP" }).expect(201);
    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_a")).send({ slug: "demo-crm", name: "Demo CRM" }).expect(201);
    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_b")).send({ slug: "demo-lms", name: "Demo LMS" }).expect(201);

    prodA1Id = (
      await api()
        .post("/projects/demo-erp/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "demo-erp", display_name: "Demo ERP" })
        .expect(201)
    ).body.id;

    prodA2Id = (
      await api()
        .post("/projects/demo-crm/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "demo-crm", display_name: "Demo CRM" })
        .expect(201)
    ).body.id;

    prodBId = (
      await api()
        .post("/projects/demo-lms/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({ product_slug: "demo-lms", display_name: "Demo LMS" })
        .expect(201)
    ).body.id;

    stgPkA1 = (
      await api()
        .post("/projects/demo-erp/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_ENV_REF_STG,
        })
        .expect(201)
    ).body.publishable_key_id;

    prdPkA1 = (
      await api()
        .post("/projects/demo-erp/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "production",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_ENV_REF_PRD,
        })
        .expect(201)
    ).body.publishable_key_id;

    stgPkA2 = (
      await api()
        .post("/projects/demo-crm/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_ENV_REF_STG,
        })
        .expect(201)
    ).body.publishable_key_id;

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
    delete process.env.AIDEV_SECRET_SUPPORT_TICKET_TEST_STG;
    delete process.env.AIDEV_SECRET_SUPPORT_TICKET_TEST_PRD;
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM rate_limit_hits");
    await pool.query("DELETE FROM support_ticket_duplicate_links");
    await pool.query("DELETE FROM support_ticket_hotfix_links");
    await pool.query("DELETE FROM support_ticket_fix_verifications");
    await pool.query("DELETE FROM support_ticket_task_links");
    await pool.query("DELETE FROM support_tickets");
    await pool.query("DELETE FROM support_messages");
    await pool.query("DELETE FROM support_conversations");
    await pool.query("DELETE FROM support_token_nonces");
    await pool.query("DELETE FROM support_tenants");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks anonymous users from creating or listing tickets (403 anonymous_ticket_not_allowed, zero DB rows)", async () => {
    const anonHs = await handshake(stgPkA1);

    const postRes = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${anonHs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Anonymous bug",
        description: "Should be blocked",
      })
      .expect(403);
    expect(postRes.body.message).toBe("anonymous_ticket_not_allowed");

    const getRes = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${anonHs.conversation_token}`)
      .expect(403);
    expect(getRes.body.message).toBe("anonymous_ticket_not_allowed");

    const rows = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM support_tickets");
    expect(rows.rows[0]!.n).toBe("0");
  });

  it("enforces explicit evidence consent: rejects missing/false consent (422, 0 rows), sets consent_at when consented, and stores NULL without evidence", async () => {
    const token = signIdentityToken(validClaims({ sub: "usr_consent_01" }), FAKE_SECRET_STG);
    const hs = await handshake(stgPkA1, token, "1.4.0");

    // 1. Evidence without evidence_consent -> 422 evidence_consent_required, nothing persisted
    const noConsentRes = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Checkout error",
        description: "Payment modal failed",
        evidence: { page: "/checkout", code: 500 },
      })
      .expect(422);
    expect(noConsentRes.body.message).toBe("evidence_consent_required");

    // 2. Evidence with evidence_consent: false -> 422 evidence_consent_required, nothing persisted
    const falseConsentRes = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Checkout error",
        description: "Payment modal failed",
        evidence: { page: "/checkout" },
        evidence_consent: false,
      })
      .expect(422);
    expect(falseConsentRes.body.message).toBe("evidence_consent_required");

    const countBefore = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM support_tickets");
    expect(countBefore.rows[0]!.n).toBe("0");

    // 3. No evidence -> stored with evidence=NULL, evidence_consent=false, consent_at=NULL
    const withoutEvRes = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "question",
        title: "How to export CSV?",
        description: "Looking for export button.",
      })
      .expect(201);
    expect(withoutEvRes.body.evidence).toBeNull();
    expect(withoutEvRes.body.evidence_consent).toBe(false);
    expect(withoutEvRes.body.consent_at).toBeNull();
    expect(withoutEvRes.body.status).toBe("open");
    expect(withoutEvRes.body.release_version).toBe("1.4.0");
    expect(withoutEvRes.body.release_version_unverified).toBe(false);

    // 4. Evidence with evidence_consent: true -> stored with consent_at populated
    const withEvRes = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Button disabled",
        description: "Submit stays disabled.",
        evidence: { page: "/form", browser: "TestBrowser 1.0" },
        evidence_consent: true,
        release_version: "9.9.9-unreleased",
      })
      .expect(201);
    expect(withEvRes.body.evidence).toEqual({ page: "/form", browser: "TestBrowser 1.0" });
    expect(withEvRes.body.evidence_consent).toBe(true);
    expect(typeof withEvRes.body.consent_at).toBe("string");
    expect(Number.isNaN(Date.parse(withEvRes.body.consent_at))).toBe(false);
    expect(withEvRes.body.release_version).toBe("9.9.9-unreleased");
    expect(withEvRes.body.release_version_unverified).toBe(true);
  });

  it("redacts tokens, emails, VN phones, and CCCDs in title, description, evidence (DB + response + logs)", async () => {
    const token = signIdentityToken(validClaims({ sub: "usr_redact_01" }), FAKE_SECRET_STG);
    const hs = await handshake(stgPkA1, token);

    const fakeToken = ["gh", "p_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    const fakeEmail = "x@example.com";
    const fakePhone = "0901234567";
    const fakeCccd = "001099012345";
    const fakePass = ["hunter", "2Secret"].join("");

    let logBuffer = "";
    const capture = (chunk: unknown) => {
      logBuffer += String(chunk);
      return true;
    };
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(capture as never);

    let resBody: Record<string, unknown>;
    try {
      const res = await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hs.conversation_token}`)
        .send({
          kind: "bug",
          title: `Error for ${fakeEmail} token ${fakeToken}`,
          description: `User ${fakeEmail} phone ${fakePhone} CCCD ${fakeCccd} hit error with ${fakeToken}`,
          evidence_consent: true,
          evidence: {
            contact: fakeEmail,
            phone: fakePhone,
            cccd: fakeCccd,
            nested: {
              header: `Bearer ${fakeToken}`,
              authorization: `Bearer ${fakeToken}`,
              password: fakePass,
            },
          },
        })
        .expect(201);
      resBody = res.body as Record<string, unknown>;
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }

    const dbRow = (
      await pool.query<{ title: string; description: string; evidence: Record<string, unknown> }>(
        "SELECT title, description, evidence FROM support_tickets WHERE id = $1",
        [resBody.id],
      )
    ).rows[0]!;

    const serializedDb = JSON.stringify(dbRow);
    const serializedResp = JSON.stringify(resBody);

    for (const secret of [fakeToken, fakeEmail, fakePhone, fakeCccd, fakePass]) {
      expect(serializedDb).not.toContain(secret);
      expect(serializedResp).not.toContain(secret);
      expect(logBuffer).not.toContain(secret);
    }
    expect(dbRow.title).toContain("[REDACTED]");
    expect(dbRow.description).toContain("[REDACTED]");
    expect((dbRow.evidence.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect((dbRow.evidence.nested as Record<string, unknown>).password).toBe("[REDACTED]");
  });

  it("enforces payload limits (evidence > 64 KiB, depth > 5, > 200 keys, description > 8000 -> 422)", async () => {
    const token = signIdentityToken(validClaims({ sub: "usr_limits_01" }), FAKE_SECRET_STG);
    const hs = await handshake(stgPkA1, token);

    // Description > 8000 chars -> 422
    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Too long desc",
        description: "d".repeat(8001),
      })
      .expect(422);

    // Evidence > 64 KiB -> 422
    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Huge evidence",
        description: "Desc",
        evidence_consent: true,
        evidence: { dump: "x".repeat(65536) },
      })
      .expect(422);

    // Evidence depth > 5 -> 422
    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Deep evidence",
        description: "Desc",
        evidence_consent: true,
        evidence: { l1: { l2: { l3: { l4: { l5: { l6: "too deep" } } } } } },
      })
      .expect(422);

    // Evidence > 200 keys -> 422
    const keys201: Record<string, number> = {};
    for (let i = 0; i < 201; i++) keys201[`k_${i}`] = i;
    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.conversation_token}`)
      .send({
        kind: "bug",
        title: "Many keys",
        description: "Desc",
        evidence_consent: true,
        evidence: keys201,
      })
      .expect(422);
  });

  it("isolates tickets across users in same tenant, across tenants, across envs/products/orgs, and rejects server-context overrides", async () => {
    const tokUserA = signIdentityToken(validClaims({ sub: "usr_a", tenant: SAMPLE_TENANT_X }), FAKE_SECRET_STG);
    const tokUserB = signIdentityToken(validClaims({ sub: "usr_b", tenant: SAMPLE_TENANT_X }), FAKE_SECRET_STG);
    const tokTenantY = signIdentityToken(validClaims({ sub: "usr_a", tenant: SAMPLE_TENANT_Y }), FAKE_SECRET_STG);
    const tokPrdA = signIdentityToken(
      validClaims({ env: "production", sub: "usr_a", tenant: SAMPLE_TENANT_X }),
      FAKE_SECRET_PRD,
    );
    const tokProdA2 = signIdentityToken(
      validClaims({ product: "demo-crm", sub: "usr_a", tenant: SAMPLE_TENANT_X }),
      FAKE_SECRET_STG,
    );

    const hsUserA = await handshake(stgPkA1, tokUserA);
    const hsUserB = await handshake(stgPkA1, tokUserB);
    const hsTenantY = await handshake(stgPkA1, tokTenantY);
    const hsPrdA = await handshake(prdPkA1, tokPrdA);
    const hsProdA2 = await handshake(stgPkA2, tokProdA2);

    // Attempt to inject tenant_hash / org_id / project_id in body -> 422
    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsUserA.conversation_token}`)
      .send({
        kind: "bug",
        title: "Spoof attempt",
        description: "Attempt override",
        tenant_hash: SAMPLE_TENANT_Y,
      })
      .expect(422);

    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsUserA.conversation_token}`)
      .send({
        kind: "bug",
        title: "Spoof attempt 2",
        description: "Attempt override org",
        org_id: orgBId,
        project_id: orgBId,
      })
      .expect(422);

    // Create tickets for each distinct identity/scope
    const ticketUserA = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsUserA.conversation_token}`)
        .send({ kind: "bug", title: "Ticket User A", description: "Only for User A" })
        .expect(201)
    ).body;

    // End-user DTO strictly omits tenant_hash / end_user_ref / org_id / project_id
    expect(ticketUserA).not.toHaveProperty("tenant_hash");
    expect(ticketUserA).not.toHaveProperty("end_user_ref");
    expect(ticketUserA).not.toHaveProperty("org_id");
    expect(ticketUserA).not.toHaveProperty("project_id");

    const ticketUserB = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsUserB.conversation_token}`)
        .send({ kind: "question", title: "Ticket User B", description: "Only for User B" })
        .expect(201)
    ).body;

    const ticketTenantY = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsTenantY.conversation_token}`)
        .send({ kind: "feature", title: "Ticket Tenant Y", description: "Only for Tenant Y" })
        .expect(201)
    ).body;

    await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsPrdA.conversation_token}`)
      .send({ kind: "bug", title: "Ticket Prod Env", description: "Only for Production env" })
      .expect(201);

    const ticketProdA2 = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsProdA2.conversation_token}`)
        .send({ kind: "bug", title: "Ticket CRM", description: "Only for CRM product" })
        .expect(201)
    ).body;

    // Verify User A only sees User A's ticket in staging demo-erp
    const listA = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsUserA.conversation_token}`)
      .expect(200);
    expect(listA.body.items).toHaveLength(1);
    expect(listA.body.items[0].id).toBe(ticketUserA.id);
    expect(listA.body.items[0]).not.toHaveProperty("tenant_hash");
    expect(listA.body.items[0]).not.toHaveProperty("end_user_ref");
    expect(listA.body.items[0]).not.toHaveProperty("org_id");

    // Verify User B (same tenant!) only sees User B's ticket
    const listB = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsUserB.conversation_token}`)
      .expect(200);
    expect(listB.body.items).toHaveLength(1);
    expect(listB.body.items[0].id).toBe(ticketUserB.id);

    // Verify Tenant Y (same sub!) only sees Tenant Y's ticket
    const listY = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsTenantY.conversation_token}`)
      .expect(200);
    expect(listY.body.items).toHaveLength(1);
    expect(listY.body.items[0].id).toBe(ticketTenantY.id);

    // Verify DB server-derived context for User A's ticket
    const dbTicketA = (
      await pool.query<{ org_id: string; product_id: string; tenant_hash: string; end_user_ref: string }>(
        "SELECT org_id, product_id, tenant_hash, end_user_ref FROM support_tickets WHERE id = $1",
        [ticketUserA.id],
      )
    ).rows[0]!;
    expect(dbTicketA.org_id).toBe(orgAId);
    expect(dbTicketA.product_id).toBe(prodA1Id);
    expect(dbTicketA.tenant_hash).toBe(SAMPLE_TENANT_X);
    expect(dbTicketA.end_user_ref).toBe("usr_a");

    // Cross-product & cross-org admin isolation (404)
    await api()
      .get(`/support/products/${prodA2Id}/tickets/${ticketProdA2.id}`)
      .set("Cookie", as("admin_a"))
      .expect(200);

    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketProdA2.id}`)
      .set("Cookie", as("admin_a"))
      .expect(404);

    await api()
      .get(`/support/products/${prodA1Id}/tickets`)
      .set("Cookie", as("admin_b"))
      .expect(404);

    await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticketUserA.id}`)
      .set("Cookie", as("admin_b"))
      .expect(404);

    await api()
      .get(`/support/products/${prodBId}/tickets`)
      .set("Cookie", as("admin_a"))
      .expect(404);
  });

  it("enforces admin RBAC (viewer/project_member -> 403, maintainer/org_admin -> 200) and writes support_ticket.read audit without ticket content", async () => {
    const token = signIdentityToken(validClaims({ sub: "usr_rbac_01" }), FAKE_SECRET_STG);
    const hs = await handshake(stgPkA1, token);

    const secretMarker = "TicketBodyContentShouldNotEnterAudit";
    const created = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hs.conversation_token}`)
        .send({
          kind: "bug",
          title: `Title ${secretMarker}`,
          description: `Description ${secretMarker}`,
          evidence_consent: true,
          evidence: { note: secretMarker },
        })
        .expect(201)
    ).body;

    // viewer, project_member -> 403 on both list and detail (support_ticket:read, D-2026-12-11-02)
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .get(`/support/products/${prodA1Id}/tickets`)
        .set("Cookie", as(actor))
        .expect(403);

      await api()
        .get(`/support/products/${prodA1Id}/tickets/${created.id}`)
        .set("Cookie", as(actor))
        .expect(403);
    }

    // maintainer -> 200 on both list and detail (D-2026-12-11-02)
    const maintainerList = await api()
      .get(`/support/products/${prodA1Id}/tickets`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    expect(maintainerList.body.items.map((t: { id: string }) => t.id)).toContain(created.id);
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${created.id}`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);

    const auditBefore = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM audit_events WHERE org_id = $1 AND action = 'support_ticket.read'",
          [orgAId],
        )
      ).rows[0]!.n,
    );

    // org_admin can list with status/limit/offset and read detail
    const listRes = await api()
      .get(`/support/products/${prodA1Id}/tickets?status=open&limit=10&offset=0`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.items[0].id).toBe(created.id);

    const closedListRes = await api()
      .get(`/support/products/${prodA1Id}/tickets?status=closed`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(closedListRes.body.items).toHaveLength(0);

    const detailRes = await api()
      .get(`/support/products/${prodA1Id}/tickets/${created.id}`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(detailRes.body.id).toBe(created.id);
    expect(detailRes.body.tenant_hash).toBe(SAMPLE_TENANT_X);
    expect(detailRes.body.end_user_ref).toBe("usr_rbac_01");

    // Audit records exist for support_ticket.read and NEVER copy ticket content
    const auditRes = await pool.query<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_id, metadata FROM audit_events WHERE org_id = $1 AND action = 'support_ticket.read' ORDER BY id ASC",
      [orgAId],
    );
    expect(auditRes.rows.length - auditBefore).toBe(3);
    const serializedAudit = JSON.stringify(auditRes.rows);
    expect(serializedAudit).not.toContain(secretMarker);
  });

  it("returns 404 for /support/embed/tickets when SUPPORT_GATEWAY_ENABLED=false and enforces rate limits when enabled", async () => {
    const disabledApp = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: false,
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
    });
    await disabledApp.init();
    try {
      await request(disabledApp.getHttpServer())
        .post("/support/embed/tickets")
        .send({ kind: "bug", title: "Flag off", description: "Should 404" })
        .expect(404);

      await request(disabledApp.getHttpServer())
        .get("/support/embed/tickets")
        .expect(404);
    } finally {
      await disabledApp.close();
    }

    const limitedApp = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 50,
            handshakePerKey: 100,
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
      const token = signIdentityToken(validClaims({ sub: "usr_rl_01" }), FAKE_SECRET_STG);
      const hs = await handshake(stgPkA1, token);

      await request(limitedApp.getHttpServer())
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hs.conversation_token}`)
        .send({ kind: "bug", title: "First ticket", description: "Within limit" })
        .expect(201);

      const res429 = await request(limitedApp.getHttpServer())
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hs.conversation_token}`)
        .send({ kind: "bug", title: "Second ticket", description: "Exceeds limit" })
        .expect(429);
      expect(res429.headers["retry-after"]).toBeDefined();
      expect(res429.body.message).toBe("rate_limited");
    } finally {
      await limitedApp.close();
    }
  });

  it("serves read-only suggestion bundle with strict schema, org/product/RBAC isolation, and zero business-table writes (P8-07B)", async () => {
    const stgPkB = (
      await api()
        .post("/projects/demo-lms/support-product/environments")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_ENV_REF_STG,
        })
        .expect(201)
    ).body.publishable_key_id as string;

    const hsA1 = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_sug_a1" }), FAKE_SECRET_STG),
    );
    const hsA2 = await handshake(
      stgPkA2,
      signIdentityToken(validClaims({ product: "demo-crm", sub: "usr_sug_a2" }), FAKE_SECRET_STG),
    );
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_sug_b" }), FAKE_SECRET_STG),
    );

    const secretMarker = "SuggestionSecretMarker_DoNotLog";
    const mainTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA1.conversation_token}`)
        .send({
          kind: "bug",
          title: `Export CSV HTTP 500 error ${secretMarker}`,
          description: `Clicking export CSV fails with HTTP 500 on staging ${secretMarker}`,
          evidence_consent: true,
          evidence: { route: "/export" },
        })
        .expect(201)
    ).body;

    const sameProdCandidate = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA1.conversation_token}`)
        .send({
          kind: "bug",
          title: "Export CSV HTTP 500 error",
          description: "Clicking export CSV fails with HTTP 500 on staging",
        })
        .expect(201)
    ).body;

    const otherProdSameOrgTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA2.conversation_token}`)
        .send({
          kind: "bug",
          title: "Export CSV HTTP 500 error",
          description: "Clicking export CSV fails with HTTP 500 on staging",
        })
        .expect(201)
    ).body;

    const otherOrgTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsB.conversation_token}`)
        .send({
          kind: "bug",
          title: "Export CSV HTTP 500 error",
          description: "Clicking export CSV fails with HTTP 500 on staging",
        })
        .expect(201)
    ).body;

    const securityTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA1.conversation_token}`)
        .send({
          kind: "bug",
          title: "Security vulnerability CVE XSS token leak",
          description: "Potential security breach exposing session token via XSS",
        })
        .expect(201)
    ).body;

    // 401 unauthenticated
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${mainTicket.id}/suggestions`)
      .expect(401);

    // 403 viewer / project_member
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .get(`/support/products/${prodA1Id}/tickets/${mainTicket.id}/suggestions`)
        .set("Cookie", as(actor))
        .expect(403);
    }

    // 200 maintainer (D-2026-12-11-02)
    const maintainerSuggestions = await api()
      .get(`/support/products/${prodA1Id}/tickets/${mainTicket.id}/suggestions`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    expect(maintainerSuggestions.body.ticket_id).toBe(mainTicket.id);

    // 404 cross-org (admin_b on prodA1, admin_a on prodB)
    await api()
      .get(`/support/products/${prodA1Id}/tickets/${mainTicket.id}/suggestions`)
      .set("Cookie", as("admin_b"))
      .expect(404);
    await api()
      .get(`/support/products/${prodBId}/tickets/${otherOrgTicket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(404);

    // 404 cross-product within same org (prodA2 with mainTicket from prodA1)
    await api()
      .get(`/support/products/${prodA2Id}/tickets/${mainTicket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(404);

    const countRows = async (table: string) =>
      Number(
        (await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n,
      );

    const beforeTickets = await countRows("support_tickets");
    const beforeTasks = await countRows("tasks");
    const beforeConvs = await countRows("support_conversations");
    const beforeMsgs = await countRows("support_messages");

    // 200 org_admin on normal bug ticket
    const res = await api()
      .get(`/support/products/${prodA1Id}/tickets/${mainTicket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(200);

    const parsed = SupportTicketSuggestionsResponseSchema.parse(res.body);
    expect(parsed.ticket_id).toBe(mainTicket.id);
    expect(parsed.requiresHuman).toBe(true);
    expect(parsed.bundle.requiresHuman).toBe(true);
    expect(parsed.bundle.task_draft).not.toBeNull();

    const dupIds = parsed.bundle.duplicates.candidates.map((c) => c.id);
    expect(dupIds).toContain(sameProdCandidate.id);
    expect(dupIds).not.toContain(mainTicket.id);
    expect(dupIds).not.toContain(otherProdSameOrgTicket.id);
    expect(dupIds).not.toContain(otherOrgTicket.id);

    // 200 org_admin on security ticket: no duplicates, severity >= SEV2
    const secRes = await api()
      .get(`/support/products/${prodA1Id}/tickets/${securityTicket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(200);

    const secParsed = SupportTicketSuggestionsResponseSchema.parse(secRes.body);
    expect(secParsed.bundle.duplicates.candidates).toHaveLength(0);
    expect(secParsed.bundle.duplicates.reasons).toContain("security_never_grouped");
    expect(["SEV1", "SEV2"]).toContain(secParsed.bundle.severity.suggested);

    // Zero business-table writes
    expect(await countRows("support_tickets")).toBe(beforeTickets);
    expect(await countRows("tasks")).toBe(beforeTasks);
    expect(await countRows("support_conversations")).toBe(beforeConvs);
    expect(await countRows("support_messages")).toBe(beforeMsgs);

    // Audit recorded without ticket content
    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.read' AND target_id = $2
        ORDER BY id DESC LIMIT 1`,
      [orgAId, mainTicket.id],
    );
    expect(auditRes.rows[0]?.metadata?.mode).toBe("suggestions");
    expect(JSON.stringify(auditRes.rows)).not.toContain(secretMarker);
  });

  it("creates a linked task on human confirmation (201), is idempotent (200), handles parallel races, redacts PII/tokens, and enforces RBAC/security/isolation (P8-08B)", async () => {
    const stgPkB = (
      await pool.query<{ publishable_key_id: string }>(
        "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging'",
        [prodBId],
      )
    ).rows[0]!.publishable_key_id;

    const tA = signIdentityToken(validClaims({ sub: "usr_p808b_01" }), FAKE_SECRET_STG);
    const hsA = await handshake(stgPkA1, tA);
    const tB = signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_p808b_02" }), FAKE_SECRET_STG);
    const hsB = await handshake(stgPkB, tB);

    const normalTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA.conversation_token}`)
        .send({
          kind: "bug",
          title: "Cannot export PDF report",
          description: "Export PDF returns 500 on staging.",
        })
        .expect(201)
    ).body;

    const parallelTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA.conversation_token}`)
        .send({
          kind: "bug",
          title: "Parallel race test ticket",
          description: "Two concurrent clicks should produce exactly one task.",
        })
        .expect(201)
    ).body;

    const securityTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA.conversation_token}`)
        .send({
          kind: "bug",
          title: "Security vulnerability CVE XSS token leak",
          description: "Potential security breach exposing session token.",
        })
        .expect(201)
    ).body;

    const otherOrgTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsB.conversation_token}`)
        .send({
          kind: "bug",
          title: "Other org ticket",
          description: "Belongs to org B.",
        })
        .expect(201)
    ).body;

    const maintainerTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsA.conversation_token}`)
        .send({
          kind: "bug",
          title: "Maintainer creates task",
          description: "Maintainer may create an engineering task (D-2026-12-11-01).",
        })
        .expect(201)
    ).body;

    const validPayload = {
      confirm: true,
      title: "Fix PDF export 500 for Test User 01",
      body: `Contact test-user-01@example.com with token ${FAKE_GITHUB_PAT}`,
      labels: ["from-support", "kind:bug"],
    };

    // 401 unauthenticated
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .send(validPayload)
      .expect(401);

    // 403 CSRF origin mismatch
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(403);

    // 403 viewer / project_member
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send(validPayload)
        .expect(403);
    }

    // 201 maintainer (support_ticket:read + task:write, D-2026-12-11-01)
    const maintainerCreated = await api()
      .post(`/support/products/${prodA1Id}/tickets/${maintainerTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(validPayload)
      .expect(201);
    expect(maintainerCreated.body.created).toBe(true);
    expect(maintainerCreated.body.ticket_id).toBe(maintainerTicket.id);

    // 404 cross-org and cross-product
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send(validPayload)
      .expect(404);
    await api()
      .post(`/support/products/${prodBId}/tickets/${otherOrgTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(404);
    await api()
      .post(`/support/products/${prodA2Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(404);

    // 422 confirm missing / false / unknown field
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ title: "No confirm", body: "Missing confirm" })
      .expect(422);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ confirm: false, title: "False confirm", body: "Confirm false" })
      .expect(422);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ ...validPayload, extra_field: "nope" })
      .expect(422);

    // 422 security ticket rejected
    const secErr = await api()
      .post(`/support/products/${prodA1Id}/tickets/${securityTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(422);
    expect(secErr.body.message).toBe("security_ticket_requires_manual_handling");

    // 201 org_admin with task:write creates task, link, and audit; redacts email and token
    const createdRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(201);

    const createdDto = SupportTicketTaskCreateResponseSchema.parse(createdRes.body);
    expect(createdDto.created).toBe(true);
    expect(createdDto.ticket_id).toBe(normalTicket.id);
    expect(createdDto.task.project_slug).toBe("demo-erp");

    const taskRow = (
      await pool.query<{ title: string; description: string; project_id: string }>(
        "SELECT title, description, project_id FROM tasks WHERE id = $1 AND org_id = $2",
        [createdDto.task.id, orgAId],
      )
    ).rows[0]!;
    expect(taskRow).toBeDefined();
    expect(taskRow.description).not.toContain("test-user-01@example.com");
    expect(taskRow.description).not.toContain(FAKE_GITHUB_PAT);

    // GET suggestions now includes linked_task
    const suggAfter = await api()
      .get(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const suggDto = SupportTicketSuggestionsResponseSchema.parse(suggAfter.body);
    expect(suggDto.linked_task).toEqual({
      project_slug: createdDto.task.project_slug,
      number: createdDto.task.number,
    });

    // Audit recorded without ticket content
    const auditTaskRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.task_created' AND target_id = $2`,
      [orgAId, normalTicket.id],
    );
    expect(auditTaskRes.rows).toHaveLength(1);
    expect(auditTaskRes.rows[0]!.metadata.taskId).toBe(createdDto.task.id);
    expect(JSON.stringify(auditTaskRes.rows)).not.toContain("Cannot export PDF report");

    // Second call -> 200 created: false, same task, no duplicate
    const secondRes = await api()
      .post(`/support/products/${prodA1Id}/tickets/${normalTicket.id}/task`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPayload)
      .expect(200);
    const secondDto = SupportTicketTaskCreateResponseSchema.parse(secondRes.body);
    expect(secondDto.created).toBe(false);
    expect(secondDto.task.id).toBe(createdDto.task.id);

    // 2 parallel requests -> exactly 1 task and 1 link created
    const [r1, r2] = await Promise.all([
      api()
        .post(`/support/products/${prodA1Id}/tickets/${parallelTicket.id}/task`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ confirm: true, title: "Parallel task", body: "Parallel body" }),
      api()
        .post(`/support/products/${prodA1Id}/tickets/${parallelTicket.id}/task`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ confirm: true, title: "Parallel task", body: "Parallel body" }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.body.task.id).toBe(r2.body.task.id);
    const linkCount = (
      await pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM support_ticket_task_links WHERE org_id = $1 AND ticket_id = $2",
        [orgAId, parallelTicket.id],
      )
    ).rows[0]!.n;
    expect(Number(linkCount)).toBe(1);
  });

  it("records a human severity decision (201) with decider from session, enforces RBAC/isolation/floor, and surfaces the latest decision in suggestions (P8-09B)", async () => {
    const stgPkB = (
      await pool.query<{ publishable_key_id: string }>(
        "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging'",
        [prodBId],
      )
    ).rows[0]!.publishable_key_id;
    const hsA = await handshake(stgPkA1, signIdentityToken(validClaims({ sub: "usr_p809b_01" }), FAKE_SECRET_STG));
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_p809b_02" }), FAKE_SECRET_STG),
    );

    const newTicket = async (token: string, title: string, description: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind: "bug", title, description })
          .expect(201)
      ).body as { id: string };

    const ticket = await newTicket(hsA.conversation_token, "Report filter shows wrong totals", "Totals differ on staging.");
    const secTicket = await newTicket(
      hsA.conversation_token,
      "Security vulnerability CVE XSS token leak",
      "Potential security breach exposing session token.",
    );
    const otherOrgTicket = await newTicket(hsB.conversation_token, "Other org severity ticket", "Belongs to org B.");

    const url = (productId: string, ticketId: string) => `/support/products/${productId}/tickets/${ticketId}/severity`;
    const body = { severity: "SEV3", reason: `Impact limited; contact test-user-01@example.com ${FAKE_GITHUB_PAT}` };

    const countRows = async (ticketId: string) =>
      Number(
        (
          await pool.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM support_ticket_severity_decisions WHERE ticket_id = $1",
            [ticketId],
          )
        ).rows[0]!.n,
      );

    // No decision yet -> suggestions carry null
    const before = await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticket.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(SupportTicketSuggestionsResponseSchema.parse(before.body).severity_decision).toBeNull();

    // 401 unauthenticated, 403 CSRF origin mismatch
    await api().post(url(prodA1Id, ticket.id)).set("Origin", ORIGIN).send(body).expect(401);
    await api()
      .post(url(prodA1Id, ticket.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send(body)
      .expect(403);

    // 403 viewer / project_member
    for (const actor of ["viewer_a", "pm_a"]) {
      await api().post(url(prodA1Id, ticket.id)).set("Origin", ORIGIN).set("Cookie", as(actor)).send(body).expect(403);
    }

    // 404 cross-org, cross-product, unknown ticket, non-uuid
    await api().post(url(prodA1Id, ticket.id)).set("Origin", ORIGIN).set("Cookie", as("admin_b")).send(body).expect(404);
    await api()
      .post(url(prodBId, otherOrgTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(body)
      .expect(404);
    await api().post(url(prodA2Id, ticket.id)).set("Origin", ORIGIN).set("Cookie", as("admin_a")).send(body).expect(404);
    await api()
      .post(url(prodA1Id, "00000000-0000-4000-8000-000000000000"))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(body)
      .expect(404);
    await api().post(url(prodA1Id, "not-a-uuid")).set("Origin", ORIGIN).set("Cookie", as("admin_a")).send(body).expect(404);

    // 422: short reason, invalid severity, client-supplied decider, unknown field
    for (const bad of [
      { severity: "SEV3", reason: "short" },
      { severity: "SEV9", reason: "A valid looking reason text." },
      { severity: "SEV3", reason: "A valid looking reason text.", github_user_id: 900000035 },
      { severity: "SEV3", reason: "A valid looking reason text.", extra: true },
    ]) {
      await api().post(url(prodA1Id, ticket.id)).set("Origin", ORIGIN).set("Cookie", as("admin_a")).send(bad).expect(422);
    }

    // 422 security floor: a security ticket cannot be set below SEV2
    const floorErr = await api()
      .post(url(prodA1Id, secTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV3", reason: "Trying to downgrade a security ticket." })
      .expect(422);
    expect(floorErr.body.message).toBe("security_ticket_severity_floor");
    expect(await countRows(ticket.id)).toBe(0);
    expect(await countRows(secTicket.id)).toBe(0);

    // 201 maintainer (support_ticket:read + task:write)
    const first = await api()
      .post(url(prodA1Id, ticket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(body)
      .expect(201);
    const firstDto = SupportTicketSeverityDecisionResponseSchema.parse(first.body);
    expect(firstDto.ticket_id).toBe(ticket.id);
    expect(firstDto.decision.selected).toBe("SEV3");
    expect(firstDto.decision.overridden).toBe(firstDto.decision.suggested !== "SEV3");
    expect(firstDto.decision.decided_by_github_user_id).toBe(900000032);
    expect(firstDto.decision.hotfix_eligible).toBe(false);
    expect(firstDto.decision.reason).not.toContain("test-user-01@example.com");
    expect(firstDto.decision.reason).not.toContain(FAKE_GITHUB_PAT);

    // 201 org_admin on security ticket at SEV2 is allowed; becomes the latest decision there
    const secOk = await api()
      .post(url(prodA1Id, secTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV2", reason: "Confirmed security issue, keep SEV2." })
      .expect(201);
    expect(SupportTicketSeverityDecisionResponseSchema.parse(secOk.body).decision.hotfix_eligible).toBe(true);

    // A second decision on the same ticket is appended; suggestions show the latest
    await api()
      .post(url(prodA1Id, ticket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV4", reason: "Cosmetic only after re-check." })
      .expect(201);
    expect(await countRows(ticket.id)).toBe(2);
    const after = await api()
      .get(`/support/products/${prodA1Id}/tickets/${ticket.id}/suggestions`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    const afterDecision = SupportTicketSuggestionsResponseSchema.parse(after.body).severity_decision;
    expect(afterDecision?.selected).toBe("SEV4");
    expect(afterDecision?.decided_by_github_user_id).toBe(900000031);

    // Stored rows redacted; audit carries no reason/ticket content
    const stored = await pool.query<{ reason: string }>(
      "SELECT reason FROM support_ticket_severity_decisions WHERE ticket_id = $1",
      [ticket.id],
    );
    expect(JSON.stringify(stored.rows)).not.toContain("test-user-01@example.com");
    expect(JSON.stringify(stored.rows)).not.toContain(FAKE_GITHUB_PAT);
    const audit = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.severity_decided' AND target_id = $2
        ORDER BY occurred_at, id`,
      [orgAId, ticket.id],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[0]!.metadata.selected).toBe("SEV3");
    expect(JSON.stringify(audit.rows)).not.toContain("Impact limited");
    expect(JSON.stringify(audit.rows)).not.toContain("Report filter shows wrong totals");
  });

  it("serves read-only status feedback drafts with strict org/product isolation, 400 invalid locale, never fixed, and no PII (P8-10B)", async () => {
    const stgPkA1ForFeedback = (
      await api()
        .post(`/support/products/${prodA1Id}/environments`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          environment: "staging",
          allowed_origins: ["https://app.example.com"],
          identity_verification_secret_ref: FAKE_ENV_REF_STG,
        })
        .catch(() => null)
    );
    void stgPkA1ForFeedback;

    // Look up existing staging publishable_key_id for prodA1Id
    const envRes = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodA1Id],
    );
    const pkA1 = envRes.rows[0]!.publishable_key_id;

    const hsFeedback = await handshake(
      pkA1,
      signIdentityToken(validClaims({ sub: "usr_feedback_a1" }), FAKE_SECRET_STG),
    );

    const userEmail = "feedback-user-01@example.com";
    const userPhone = "0901234567";
    const closedBugTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsFeedback.conversation_token}`)
        .send({
          kind: "bug",
          title: `Export crash for ${userEmail}`,
          description: `Call ${userPhone} or email ${userEmail} when export fails`,
        })
        .expect(201)
    ).body;

    // Move ticket to closed via DB (trigger maintains closed_at per 0045 migration)
    await pool.query("UPDATE support_tickets SET status = 'closed' WHERE id = $1", [
      closedBugTicket.id,
    ]);

    const url = (pid: string, tid: string, qs = "") =>
      `/support/products/${pid}/tickets/${tid}/status-feedback${qs}`;

    // 401 unauthenticated
    await api().get(url(prodA1Id, closedBugTicket.id)).expect(401);

    // 403 viewer / project_member in same org
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .get(url(prodA1Id, closedBugTicket.id))
        .set("Cookie", as(actor))
        .expect(403);
    }

    // 404 admin of another org (orgB)
    for (const actor of ["admin_b"]) {
      await api()
        .get(url(prodA1Id, closedBugTicket.id))
        .set("Cookie", as(actor))
        .expect(404);
    }

    // 404 ticket belonging to another product (prodA2Id vs prodA1Id)
    await api()
      .get(url(prodA2Id, closedBugTicket.id))
      .set("Cookie", as("admin_a"))
      .expect(404);

    // 400 invalid locale
    await api()
      .get(url(prodA1Id, closedBugTicket.id, "?locale=fr"))
      .set("Cookie", as("admin_a"))
      .expect(400);
    await api()
      .get(url(prodA1Id, closedBugTicket.id, "?locale="))
      .set("Cookie", as("admin_a"))
      .expect(400);

    // 200 default locale (vi) for maintainer_a; never "fixed", no PII/user content
    const resVi = await api()
      .get(url(prodA1Id, closedBugTicket.id))
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    const parsedVi = SupportTicketStatusFeedbackResponseSchema.parse(resVi.body);
    expect(parsedVi.requiresHuman).toBe(true);
    expect(parsedVi.messageKind).not.toBe("fixed");
    expect(parsedVi.blocked).toContain("fixed_requires_deploy_evidence");
    expect(parsedVi.blocked).toContain("fixed_requires_verification");

    const jsonVi = JSON.stringify(resVi.body);
    expect(jsonVi).not.toContain(userEmail);
    expect(jsonVi).not.toContain(userPhone);
    expect(jsonVi).not.toContain("Export crash");

    // 200 locale=en
    const resEn = await api()
      .get(url(prodA1Id, closedBugTicket.id, "?locale=en"))
      .set("Cookie", as("admin_a"))
      .expect(200);
    const parsedEn = SupportTicketStatusFeedbackResponseSchema.parse(resEn.body);
    expect(parsedEn.requiresHuman).toBe(true);
    expect(parsedEn.messageKind).not.toBe("fixed");
    expect(parsedEn.subject).toBe("Support request in progress");
  });

  it("publishes approved status feedback to widget conversation, enforces sha/blocked/RBAC/isolation, and audits metadata only (P8-10C)", async () => {
    const envRes = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodA1Id],
    );
    const pkA1 = envRes.rows[0]!.publishable_key_id;

    const hsUser1 = await handshake(
      pkA1,
      signIdentityToken(validClaims({ sub: "usr_publish_a1" }), FAKE_SECRET_STG),
    );
    const hsUser2 = await handshake(
      pkA1,
      signIdentityToken(validClaims({ sub: "usr_publish_a2" }), FAKE_SECRET_STG),
    );

    const openTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsUser1.conversation_token}`)
        .send({
          kind: "bug",
          title: "Cannot export PDF report",
          description: "Export button spins forever",
        })
        .expect(201)
    ).body;

    const blockedTicket = (
      await api()
        .post("/support/embed/tickets")
        .set("Authorization", `Bearer ${hsUser2.conversation_token}`)
        .send({
          kind: "bug",
          title: "Closed bug without deploy evidence",
          description: "Repro steps here",
        })
        .expect(201)
    ).body;
    await pool.query("UPDATE support_tickets SET status = 'closed' WHERE id = $1", [
      blockedTicket.id,
    ]);

    const draftUrl = (pid: string, tid: string, qs = "") =>
      `/support/products/${pid}/tickets/${tid}/status-feedback${qs}`;
    const publishUrl = (pid: string, tid: string) =>
      `/support/products/${pid}/tickets/${tid}/status-feedback/publish`;

    const draftVi = SupportTicketStatusFeedbackResponseSchema.parse(
      (
        await api()
          .get(draftUrl(prodA1Id, openTicket.id, "?locale=vi"))
          .set("Cookie", as("maintainer_a"))
          .expect(200)
      ).body,
    );
    expect(draftVi.blocked).toEqual([]);

    const blockedDraft = SupportTicketStatusFeedbackResponseSchema.parse(
      (
        await api()
          .get(draftUrl(prodA1Id, blockedTicket.id, "?locale=vi"))
          .set("Cookie", as("maintainer_a"))
          .expect(200)
      ).body,
    );
    expect(blockedDraft.blocked.length).toBeGreaterThan(0);

    const validPublishBody = {
      locale: "vi",
      messageKind: draftVi.messageKind,
      expectedDraftSha256: draftVi.draftSha256,
    };

    // 401 unauthenticated
    await api().post(publishUrl(prodA1Id, openTicket.id)).send(validPublishBody).expect(401);

    // 403 viewer / project_member
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .post(publishUrl(prodA1Id, openTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send(validPublishBody)
        .expect(403);
    }

    // 404 cross-org and wrong product
    await api()
      .post(publishUrl(prodA1Id, openTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send(validPublishBody)
      .expect(404);
    await api()
      .post(publishUrl(prodA2Id, openTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPublishBody)
      .expect(404);

    // 422 rejects free-form subject/body
    await api()
      .post(publishUrl(prodA1Id, openTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ ...validPublishBody, subject: "Custom", body: "Custom" })
      .expect(422);

    // 409 draft_changed when expectedDraftSha256 or messageKind mismatches
    const mismatchRes = await api()
      .post(publishUrl(prodA1Id, openTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        locale: "vi",
        messageKind: draftVi.messageKind,
        expectedDraftSha256: "f".repeat(64),
      })
      .expect(409);
    expect(mismatchRes.body.message).toBe("draft_changed");

    // 422 blocked draft cannot be published and writes no message
    const blockedRes = await api()
      .post(publishUrl(prodA1Id, blockedTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        locale: "vi",
        messageKind: blockedDraft.messageKind,
        expectedDraftSha256: blockedDraft.draftSha256,
      })
      .expect(422);
    expect(blockedRes.body.message).toBe("status_feedback_blocked");

    const blockedMsgs = await api()
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${hsUser2.conversation_token}`)
      .expect(200);
    expect(blockedMsgs.body.items).toEqual([]);

    // 201 maintainer_a publishes approved draft
    const pubRes = await api()
      .post(publishUrl(prodA1Id, openTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(validPublishBody)
      .expect(201);
    const published = SupportTicketStatusFeedbackPublishResponseSchema.parse(pubRes.body);
    expect(published.ticketId).toBe(openTicket.id);
    expect(published.locale).toBe("vi");
    expect(published.messageKind).toBe(draftVi.messageKind);
    expect(published.draftSha256).toBe(draftVi.draftSha256);

    // End-user 1 sees plain-text system message in GET /support/embed/messages
    const expectedText = `${draftVi.subject}\n\n${draftVi.body}`;
    const user1Msgs = await api()
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${hsUser1.conversation_token}`)
      .expect(200);
    const foundMsg = user1Msgs.body.items.find(
      (m: { id: string; role: string; body: string }) => m.id === published.messageId,
    );
    expect(foundMsg).toBeDefined();
    expect(foundMsg.role).toBe("system");
    expect(foundMsg.body).toBe(expectedText);
    expect(foundMsg.body).not.toMatch(/<[^>]+>/);

    // End-user 2 (different conversation) does not see the message
    const user2Msgs = await api()
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${hsUser2.conversation_token}`)
      .expect(200);
    expect(
      user2Msgs.body.items.some((m: { id: string }) => m.id === published.messageId),
    ).toBe(false);

    // Audit event records metadata only, never message subject/body
    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata
         FROM audit_events
        WHERE action = 'support_ticket.status_published'
          AND target_id = $1
        ORDER BY id DESC
        LIMIT 1`,
      [openTicket.id],
    );
    expect(auditRes.rows.length).toBe(1);
    const meta = auditRes.rows[0]!.metadata;
    expect(meta.messageId).toBe(published.messageId);
    expect(meta.messageKind).toBe(draftVi.messageKind);
    expect(meta.locale).toBe("vi");
    expect(meta.draftSha256).toBe(draftVi.draftSha256);
    const metaStr = JSON.stringify(meta);
    expect(metaStr).not.toContain(draftVi.subject);
    expect(metaStr).not.toContain(draftVi.body);
  });

  it("links, updates, exposes on GET detail (capped at 50, truncated title), and unlinks manual duplicate tickets with strict RBAC/CSRF/isolation and ID-only audit (P8-07C)", async () => {
    const existingEnvB = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodBId],
    );
    const stgPkB = existingEnvB.rows[0]
      ? existingEnvB.rows[0].publishable_key_id
      : (
          (
            await api()
              .post("/projects/demo-lms/support-product/environments")
              .set("Origin", ORIGIN)
              .set("Cookie", as("admin_b"))
              .send({
                environment: "staging",
                allowed_origins: ["https://app.example.com"],
                identity_verification_secret_ref: FAKE_ENV_REF_STG,
              })
              .expect(201)
          ).body.publishable_key_id as string
        );

    const hsA1 = await handshake(stgPkA1, signIdentityToken(validClaims({ sub: "usr_dup_a1" }), FAKE_SECRET_STG));
    const hsA2 = await handshake(
      stgPkA2,
      signIdentityToken(validClaims({ product: "demo-crm", sub: "usr_dup_a2" }), FAKE_SECRET_STG),
    );
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_dup_b1" }), FAKE_SECRET_STG),
    );

    const createTicket = async (token: string, title: string, description: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind: "bug", title, description })
          .expect(201)
      ).body as { id: string; status: string };

    const canonicalTitle = "Canonical long title " + "X".repeat(95);
    const canonicalTicket = await createTicket(hsA1.conversation_token, canonicalTitle, "Canonical description secret-marker-1");
    const altCanonicalTitle = "Second canonical ticket";
    const altCanonicalTicket = await createTicket(hsA1.conversation_token, altCanonicalTitle, "Alt canonical description");
    const dupTitle = "Duplicate checkout crash";
    const dupTicket = await createTicket(hsA1.conversation_token, dupTitle, "Duplicate description secret-marker-2");
    const otherProdTicket = await createTicket(hsA2.conversation_token, "CRM product ticket", "Different product in same org");
    const otherOrgTicket = await createTicket(hsB.conversation_token, "Org B ticket", "Different org");

    const dupUrl = (pid: string, tid: string) => `/support/products/${pid}/tickets/${tid}/duplicate-of`;

    // 401 unauthenticated & 403 CSRF Origin mismatch on both PUT and DELETE
    await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .send({ duplicateOfTicketId: canonicalTicket.id })
      .expect(401);
    await api()
      .delete(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .expect(401);
    await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: canonicalTicket.id })
      .expect(403);
    await api()
      .delete(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .expect(403);

    // 403 viewer_a and pm_a (insufficient permissions)
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .put(dupUrl(prodA1Id, dupTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send({ duplicateOfTicketId: canonicalTicket.id })
        .expect(403);
      await api()
        .delete(dupUrl(prodA1Id, dupTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .expect(403);
    }

    // 400 self-link
    const selfErr = await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: dupTicket.id })
      .expect(400);
    expect(selfErr.body.message).toBe("cannot_link_ticket_to_self");

    // 422 validation errors (non-uuid, extra fields)
    for (const bad of [
      { duplicateOfTicketId: "not-a-uuid" },
      { duplicateOfTicketId: canonicalTicket.id, orgId: orgBId },
      { duplicateOfTicketId: canonicalTicket.id, linked_by_github_user_id: 900000035 },
    ]) {
      await api()
        .put(dupUrl(prodA1Id, dupTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(bad)
        .expect(422);
    }

    // 404 cross-product (same org) and cross-org
    await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: otherProdTicket.id })
      .expect(404);
    await api()
      .put(dupUrl(prodA2Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: otherProdTicket.id })
      .expect(404);
    await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: otherOrgTicket.id })
      .expect(404);
    await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ duplicateOfTicketId: canonicalTicket.id })
      .expect(404);
    await api()
      .delete(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .expect(404);
    await api()
      .delete(dupUrl(prodBId, otherOrgTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(404);

    // Zero rows persisted after all rejected requests
    expect(
      Number((await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM support_ticket_duplicate_links")).rows[0]!.n),
    ).toBe(0);

    // 200 PUT create link (maintainer_a)
    const linkRes = await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ duplicateOfTicketId: canonicalTicket.id })
      .expect(200);
    const linkDto = SupportTicketDuplicateLinkResponseSchema.parse(linkRes.body);
    expect(linkDto.ticket_id).toBe(dupTicket.id);
    expect(linkDto.duplicateOf.id).toBe(canonicalTicket.id);
    expect(linkDto.duplicateOf.title.length).toBeLessThanOrEqual(80);
    expect(linkDto.duplicateOf.title.endsWith("…")).toBe(true);
    expect(linkDto.linked_by_github_user_id).toBe(900000032);
    expect(linkDto.requiresHuman).toBe(true);

    // GET detail on duplicate ticket shows duplicateOf and empty duplicates; status remains open
    const dupDetailRes = await api()
      .get(`/support/products/${prodA1Id}/tickets/${dupTicket.id}`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const dupDetail = SupportAdminTicketDetailSchema.parse(dupDetailRes.body);
    expect(dupDetail.status).toBe("open");
    expect(dupDetail.duplicateOf?.id).toBe(canonicalTicket.id);
    expect(dupDetail.duplicateOf?.title).toBe(linkDto.duplicateOf.title);
    expect(dupDetail.duplicates).toEqual([]);
    expect(JSON.stringify(dupDetail.duplicateOf)).not.toContain("secret-marker-1");

    // GET detail on canonical ticket shows duplicateOf: null and duplicates containing dupTicket (id + truncated title only)
    const canonDetailRes = await api()
      .get(`/support/products/${prodA1Id}/tickets/${canonicalTicket.id}`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const canonDetail = SupportAdminTicketDetailSchema.parse(canonDetailRes.body);
    expect(canonDetail.status).toBe("open");
    expect(canonDetail.duplicateOf).toBeNull();
    expect(canonDetail.duplicates).toEqual([{ id: dupTicket.id, title: dupTitle }]);
    expect(JSON.stringify(canonDetail.duplicates)).not.toContain("secret-marker-2");

    // 200 PUT update/change existing link to altCanonicalTicket (still 1 row for dupTicket)
    const relinkRes = await api()
      .put(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ duplicateOfTicketId: altCanonicalTicket.id })
      .expect(200);
    expect(relinkRes.body.duplicateOf.id).toBe(altCanonicalTicket.id);
    expect(relinkRes.body.linked_by_github_user_id).toBe(900000031);

    const linkCount = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM support_ticket_duplicate_links WHERE org_id = $1 AND ticket_id = $2",
          [orgAId, dupTicket.id],
        )
      ).rows[0]!.n,
    );
    expect(linkCount).toBe(1);

    // 200 DELETE removes link and is idempotent on repeat
    const unlinkRes = await api()
      .delete(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const unlinkDto = SupportTicketDuplicateUnlinkResponseSchema.parse(unlinkRes.body);
    expect(unlinkDto.removed).toBe(true);
    expect(unlinkDto.requiresHuman).toBe(true);

    const unlinkRepeat = await api()
      .delete(dupUrl(prodA1Id, dupTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(SupportTicketDuplicateUnlinkResponseSchema.parse(unlinkRepeat.body).removed).toBe(false);

    const afterDeleteDetail = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${dupTicket.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(afterDeleteDetail.duplicateOf).toBeNull();
    expect(afterDeleteDetail.status).toBe("open");

    // Audit records exist and contain ONLY IDs (never ticket title/description)
    const linkedAudit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events
        WHERE org_id = $1 AND action IN ('support_ticket.duplicate_linked', 'support_ticket.duplicate_unlinked')
          AND target_id = $2
        ORDER BY occurred_at, id`,
      [orgAId, dupTicket.id],
    );
    expect(linkedAudit.rows.map((r) => r.action)).toEqual([
      "support_ticket.duplicate_linked",
      "support_ticket.duplicate_linked",
      "support_ticket.duplicate_unlinked",
    ]);
    const serializedAudit = JSON.stringify(linkedAudit.rows);
    expect(serializedAudit).not.toContain(dupTitle);
    expect(serializedAudit).not.toContain("Canonical long title");
    expect(serializedAudit).not.toContain("secret-marker-1");
    expect(serializedAudit).not.toContain("secret-marker-2");
  });

  it("changes ticket status across all 5 transitions, enforces 422/409/403/404, concurrency lock, closed_at trigger, redaction, and audit (TICKET-STATUS-1)", async () => {
    const hsA = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_status_a1" }), FAKE_SECRET_STG),
    );
    const existingEnvB = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodBId],
    );
    const stgPkB = existingEnvB.rows[0]
      ? existingEnvB.rows[0].publishable_key_id
      : (
          (
            await api()
              .post("/projects/demo-lms/support-product/environments")
              .set("Origin", ORIGIN)
              .set("Cookie", as("admin_b"))
              .send({
                environment: "staging",
                allowed_origins: ["https://app.example.com"],
                identity_verification_secret_ref: FAKE_ENV_REF_STG,
              })
              .expect(201)
          ).body.publishable_key_id as string
        );
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_status_b1" }), FAKE_SECRET_STG),
    );

    const newTicket = async (token: string, title: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind: "bug", title, description: "Status transition test description" })
          .expect(201)
      ).body as { id: string; status: string };

    const t1 = await newTicket(hsA.conversation_token, "Status transition ticket 1");
    const t2 = await newTicket(hsA.conversation_token, "Status transition ticket 2");
    const tRace = await newTicket(hsA.conversation_token, "Status transition race ticket");
    const otherOrgTicket = await newTicket(hsB.conversation_token, "Other org status ticket");

    const statusUrl = (pid: string, tid: string) =>
      `/support/products/${pid}/tickets/${tid}/status`;

    // 401 unauthenticated & 403 CSRF Origin mismatch
    await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .send({ from: "open", to: "triaged", reason: "Đang kiểm tra ticket" })
      .expect(401);
    await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Đang kiểm tra ticket" })
      .expect(403);

    // 403 viewer_a and pm_a
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .post(statusUrl(prodA1Id, t1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send({ from: "open", to: "triaged", reason: "Không có quyền đổi" })
        .expect(403);
    }

    // Second-layer task:write check when caller has support_ticket:read only
    const ticketsService = app.get(SupportTicketsService);
    const maintainerUserId = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000032")
    ).rows[0]!.id;
    await expect(
      ticketsService.changeTicketStatus(
        orgAId,
        {
          userId: maintainerUserId,
          githubUserId: 900000032,
          permissions: new Set(["support_ticket:read"]),
        },
        prodA1Id,
        t1.id,
        { from: "open", to: "triaged", reason: "Thiếu task:write" },
      ),
    ).rejects.toThrow(ForbiddenException);

    // 404 cross-org, cross-product, unknown ticket, non-uuid
    await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ from: "open", to: "triaged", reason: "Cross org attempt" })
      .expect(404);
    await api()
      .post(statusUrl(prodBId, otherOrgTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Cross org attempt 2" })
      .expect(404);
    await api()
      .post(statusUrl(prodA2Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Wrong product attempt" })
      .expect(404);
    await api()
      .post(statusUrl(prodA1Id, "00000000-0000-4000-8000-000000000000"))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Missing ticket" })
      .expect(404);
    await api()
      .post(statusUrl(prodA1Id, "not-a-uuid"))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Bad uuid" })
      .expect(404);

    // 422 invalid transitions
    for (const [from, to] of [
      ["open", "open"],
      ["triaged", "triaged"],
      ["closed", "closed"],
      ["closed", "triaged"],
    ] as const) {
      const errRes = await api()
        .post(statusUrl(prodA1Id, t1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ from, to, reason: "Chuyển trạng thái không hợp lệ" })
        .expect(422);
      expect(errRes.body.message).toBe("invalid_ticket_transition");
    }

    // 422 short/empty/too-long reason and extra field
    for (const bad of [
      { from: "open", to: "triaged", reason: "1234" },
      { from: "open", to: "triaged", reason: "   " },
      { from: "open", to: "triaged", reason: "x".repeat(501) },
      { from: "open", to: "triaged", reason: "Valid reason", extra: true },
    ]) {
      await api()
        .post(statusUrl(prodA1Id, t1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(bad)
        .expect(422);
    }

    // 409 stale `from`: ticket is currently open, client sends from=triaged -> 409 ticket_status_conflict with currentStatus & NO audit
    const staleRes = await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "triaged", to: "closed", reason: "Trạng thái cũ bị xung đột" })
      .expect(409);
    expect(staleRes.body.message).toBe("ticket_status_conflict");
    expect(staleRes.body.currentStatus).toBe("open");

    const auditCountAfterConflict = Number(
      (
        await pool.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit_events
            WHERE org_id = $1 AND action = 'support_ticket.status_changed' AND target_id = $2`,
          [orgAId, t1.id],
        )
      ).rows[0]!.n,
    );
    expect(auditCountAfterConflict).toBe(0);

    const dbTicketRow = async (tid: string) =>
      (
        await pool.query<{ status: string; closed_at: Date | null }>(
          "SELECT status, closed_at FROM support_tickets WHERE id = $1",
          [tid],
        )
      ).rows[0]!;

    // Transition 1: open -> triaged (maintainer_a), with secret-like token in reason redacted in audit
    const r1 = await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({
        from: "open",
        to: "triaged",
        reason: `Phân loại xong; liên hệ test-user-01@example.com token ${FAKE_GITHUB_PAT}`,
      })
      .expect(200);
    const dto1 = SupportTicketStatusChangeResponseSchema.parse(r1.body);
    expect(dto1.status).toBe("triaged");
    expect(dto1.closed_at).toBeNull();
    expect(dto1.reason).not.toContain(FAKE_GITHUB_PAT);
    expect(dto1.reason).not.toContain("test-user-01@example.com");
    expect((await dbTicketRow(t1.id)).closed_at).toBeNull();

    // Transition 2: triaged -> open
    const r2 = await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "triaged", to: "open", reason: "Cần xác minh lại từ đầu" })
      .expect(200);
    expect(SupportTicketStatusChangeResponseSchema.parse(r2.body).status).toBe("open");
    expect((await dbTicketRow(t1.id)).closed_at).toBeNull();

    // Transition 3: open -> closed (closed_at populated by trigger)
    const r3 = await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đã xử lý trực tiếp cho khách" })
      .expect(200);
    const dto3 = SupportTicketStatusChangeResponseSchema.parse(r3.body);
    expect(dto3.status).toBe("closed");
    expect(dto3.closed_at).not.toBeNull();
    expect((await dbTicketRow(t1.id)).closed_at).not.toBeNull();

    // Transition 4: closed -> open (reopen; closed_at cleared by trigger)
    const r4 = await api()
      .post(statusUrl(prodA1Id, t1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Khách báo sự cố tái diễn" })
      .expect(200);
    const dto4 = SupportTicketStatusChangeResponseSchema.parse(r4.body);
    expect(dto4.status).toBe("open");
    expect(dto4.closed_at).toBeNull();
    expect((await dbTicketRow(t1.id)).closed_at).toBeNull();

    // Transition 5: open -> triaged -> closed on t2
    await api()
      .post(statusUrl(prodA1Id, t2.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "triaged", reason: "Đã phân loại ticket 2" })
      .expect(200);
    const r5 = await api()
      .post(statusUrl(prodA1Id, t2.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "triaged", to: "closed", reason: "Đóng ticket 2 sau phân loại" })
      .expect(200);
    expect(SupportTicketStatusChangeResponseSchema.parse(r5.body).closed_at).not.toBeNull();

    // Verify no widget messages were auto-sent during status changes
    const convMsgs = await api()
      .get("/support/embed/messages")
      .set("Authorization", `Bearer ${hsA.conversation_token}`)
      .expect(200);
    expect(convMsgs.body.items).toEqual([]);

    // Verify audit metadata strictly contains productId, ticketId, from, to, reason (redacted)
    const t1Audits = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.status_changed' AND target_id = $2
        ORDER BY occurred_at, id`,
      [orgAId, t1.id],
    );
    expect(t1Audits.rows).toHaveLength(4);
    expect(Object.keys(t1Audits.rows[0]!.metadata).sort()).toEqual([
      "from",
      "productId",
      "reason",
      "ticketId",
      "to",
    ]);
    expect(JSON.stringify(t1Audits.rows[0]!.metadata)).not.toContain(FAKE_GITHUB_PAT);
    expect(JSON.stringify(t1Audits.rows[0]!.metadata)).not.toContain("test-user-01@example.com");

    // Concurrent race: 2 simultaneous open -> closed requests -> exactly 1 x 200 and 1 x 409, and 1 audit row
    const [raceA, raceB] = await Promise.all([
      api()
        .post(statusUrl(prodA1Id, tRace.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ from: "open", to: "closed", reason: "Đóng đồng thời lần 1" }),
      api()
        .post(statusUrl(prodA1Id, tRace.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send({ from: "open", to: "closed", reason: "Đóng đồng thời lần 2" }),
    ]);
    expect([raceA.status, raceB.status].sort()).toEqual([200, 409]);
    const conflictResp = raceA.status === 409 ? raceA : raceB;
    expect(conflictResp.body.message).toBe("ticket_status_conflict");
    expect(conflictResp.body.currentStatus).toBe("closed");

    const raceAudits = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_events
        WHERE org_id = $1 AND action = 'support_ticket.status_changed' AND target_id = $2`,
      [orgAId, tRace.id],
    );
    expect(Number(raceAudits.rows[0]!.n)).toBe(1);
  });

  it("connects status transitions with support retention: API-closed expired ticket is purged, API-reopened ticket is kept (TICKET-STATUS-1)", async () => {
    const hsRet = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_status_ret_1" }), FAKE_SECRET_STG),
    );
    const createTicket = async (title: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${hsRet.conversation_token}`)
          .send({ kind: "bug", title, description: "Retention status linkage test" })
          .expect(201)
      ).body as { id: string };

    const closedTicket = await createTicket("Retention API closed ticket");
    const reopenedTicket = await createTicket("Retention API reopened ticket");

    const statusUrl = (tid: string) => `/support/products/${prodA1Id}/tickets/${tid}/status`;

    // Close both via API
    await api()
      .post(statusUrl(closedTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng ticket để kiểm tra retention" })
      .expect(200);
    await api()
      .post(statusUrl(reopenedTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng tạm rồi sẽ mở lại" })
      .expect(200);

    // Reopen second ticket via API -> closed_at becomes NULL
    await api()
      .post(statusUrl(reopenedTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Mở lại ticket trước hạn xoá" })
      .expect(200);

    // Backdate closed_at past 90-day retention on the closed ticket (trigger preserves non-null closed_at)
    await pool.query(
      "UPDATE support_tickets SET closed_at = now() - interval '91 days' WHERE id = $1",
      [closedTicket.id],
    );

    await purgeExpiredSupportData(pool, { retentionDays: 90, source: "cli" });

    const remainingClosed = await pool.query("SELECT 1 FROM support_tickets WHERE id = $1", [
      closedTicket.id,
    ]);
    const remainingReopened = await pool.query("SELECT status, closed_at FROM support_tickets WHERE id = $1", [
      reopenedTicket.id,
    ]);
    expect(remainingClosed.rowCount).toBe(0);
    expect(remainingReopened.rowCount).toBe(1);
    expect(remainingReopened.rows[0]!.status).toBe("open");
    expect(remainingReopened.rows[0]!.closed_at).toBeNull();
  });

  it("computes ticket SLA from human SEV + published status feedback, ignores widget system messages, enforces org isolation, and omits SLA from widget (TICKET-SLA-1)", async () => {
    const hsSla = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_sla_a1" }), FAKE_SECRET_STG),
    );
    const hsSla2 = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_sla_a2" }), FAKE_SECRET_STG),
    );

    const createEmbedTicket = async (token: string, title: string, description: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind: "bug", title, description })
          .expect(201)
      ).body as Record<string, unknown> & { id: string; conversation_id: string };

    // 1. Ticket with bug + severe keywords, but NO human SEV decision yet -> no_severity (never uses suggested SEV)
    const tNoSev = await createEmbedTicket(
      hsSla.conversation_token,
      "SLA test: lỗi 500 hệ thống sập",
      "Mất dữ liệu trên production không có workaround",
    );
    expect(tNoSev).not.toHaveProperty("sla");

    // Widget list must also omit internal SLA
    const embedList = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsSla.conversation_token}`)
      .expect(200);
    for (const item of embedList.body.items as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty("sla");
    }

    const noSevDetail = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tNoSev.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(noSevDetail.sla.state).toBe("no_severity");
    expect(noSevDetail.sla.severity).toBeNull();
    expect(noSevDetail.sla.first_response).toBeNull();
    expect(noSevDetail.sla.next_update).toBeNull();

    // 2. Widget auto-reply (support_messages.role = 'system') must NOT count as a human SLA response
    const autoReplyRes = await api()
      .post("/support/embed/messages")
      .set("Authorization", `Bearer ${hsSla.conversation_token}`)
      .send({ body: "Khi nào có phản hồi vậy?" })
      .expect(201);
    expect(autoReplyRes.body.system_message.role).toBe("system");

    // Human decides SEV4 first, then overrides to SEV1 -> latest SEV1 must be used
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tNoSev.id}/severity`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV4", reason: "Đánh giá ban đầu trước khi nâng mức" })
      .expect(201);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tNoSev.id}/severity`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV1", reason: "Xác nhận sự cố nghiêm trọng mức SEV1" })
      .expect(201);

    const afterWidgetMsg = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tNoSev.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(afterWidgetMsg.sla.severity).toBe("SEV1");
    expect(afterWidgetMsg.sla.targets).toEqual({
      first_response_minutes: 15,
      update_interval_minutes: 30,
    });
    expect(afterWidgetMsg.sla.state).toBe("on_track");
    expect(afterWidgetMsg.sla.first_response?.status).toBe("pending");
    expect(afterWidgetMsg.sla.first_response?.responded_at).toBeNull();
    expect(afterWidgetMsg.sla.next_update).toBeNull();

    // 3. Human publishes status feedback -> counts as first response, activates next_update
    const draft = (
      await api()
        .get(`/support/products/${prodA1Id}/tickets/${tNoSev.id}/status-feedback?locale=vi`)
        .set("Cookie", as("maintainer_a"))
        .expect(200)
    ).body as { messageKind: string; draftSha256: string };

    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tNoSev.id}/status-feedback/publish`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({
        locale: "vi",
        messageKind: draft.messageKind,
        expectedDraftSha256: draft.draftSha256,
      })
      .expect(201);

    const afterPublish = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tNoSev.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(afterPublish.sla.first_response?.status).toBe("met");
    expect(afterPublish.sla.first_response?.responded_at).not.toBeNull();
    expect(afterPublish.sla.next_update).not.toBeNull();
    expect(afterPublish.sla.next_update?.target_minutes).toBe(30);
    expect(afterPublish.sla.next_update?.status).toBe("pending");
    expect(afterPublish.sla.state).toBe("on_track");

    // 4. Overdue ticket, closed/reopened clock handling, and cross-org audit isolation
    const tOverdue = await createEmbedTicket(
      hsSla2.conversation_token,
      "SLA overdue ticket",
      "Created 20 minutes ago with SEV1",
    );
    await pool.query(
      "UPDATE support_tickets SET created_at = now() - interval '20 minutes' WHERE id = $1",
      [tOverdue.id],
    );
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tOverdue.id}/severity`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV1", reason: "Xác nhận SEV1 cho ticket quá hạn" })
      .expect(201);

    // Inject a cross-org audit row with orgBId targeting tOverdue.id — must NEVER affect orgA SLA
    await pool.query(
      `INSERT INTO audit_events (org_id, action, target_type, target_id, metadata)
       VALUES ($1, 'support_ticket.status_published', 'support_ticket', $2, '{}'::jsonb)`,
      [orgBId, tOverdue.id],
    );

    const overdueDetail = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tOverdue.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(overdueDetail.sla.state).toBe("overdue");
    expect(overdueDetail.sla.first_response?.status).toBe("breached");
    expect(overdueDetail.sla.first_response?.responded_at).toBeNull();
    expect(overdueDetail.sla.next_update).toBeNull();

    // Closed ticket stops clock; reopened resumes overdue
    const tClosedMet = await createEmbedTicket(
      hsSla2.conversation_token,
      "SLA closed within limit",
      "Closed before first response deadline",
    );
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tClosedMet.id}/severity`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ severity: "SEV2", reason: "Xác nhận SEV2 cho ticket đóng sớm" })
      .expect(201);
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tClosedMet.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đã xử lý ngay cho khách" })
      .expect(200);

    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tOverdue.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng ticket quá hạn" })
      .expect(200);

    const stoppedList = SupportAdminTicketListResponseSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets?limit=50`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    const byId = new Map(stoppedList.items.map((item) => [item.id, item]));
    expect(byId.get(tNoSev.id)?.sla.state).toBe("on_track");
    expect(byId.get(tNoSev.id)?.sla.first_response?.status).toBe("met");
    expect(byId.get(tOverdue.id)?.sla.state).toBe("stopped");
    expect(byId.get(tOverdue.id)?.sla.first_response?.status).toBe("breached");
    expect(byId.get(tOverdue.id)?.sla.first_response?.responded_at).toBeNull();
    expect(byId.get(tClosedMet.id)?.sla.state).toBe("stopped");
    expect(byId.get(tClosedMet.id)?.sla.first_response?.status).toBe("met");

    // Reopen tOverdue -> clock resumes as overdue
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tOverdue.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Mở lại ticket để kiểm tra SLA" })
      .expect(200);

    const reopenedDetail = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tOverdue.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(reopenedDetail.sla.state).toBe("overdue");
    expect(reopenedDetail.sla.clock_stopped_at).toBeNull();
  });

  it("links and unlinks SEV1/SEV2 tickets to hotfixes, enforces RBAC/isolation/state guards, concurrency, widget omission, retention, and audit (TICKET-HOTFIX-1)", async () => {
    const hsHf = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_hotfix_a1" }), FAKE_SECRET_STG),
    );
    const existingEnvB = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodBId],
    );
    const stgPkB = existingEnvB.rows[0]
      ? existingEnvB.rows[0].publishable_key_id
      : (
          (
            await api()
              .post("/projects/demo-lms/support-product/environments")
              .set("Origin", ORIGIN)
              .set("Cookie", as("admin_b"))
              .send({
                environment: "staging",
                allowed_origins: ["https://app.example.com"],
                identity_verification_secret_ref: FAKE_ENV_REF_STG,
              })
              .expect(201)
          ).body.publishable_key_id as string
        );
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_hotfix_b1" }), FAKE_SECRET_STG),
    );

    const createEmbedTicket = async (token: string, title: string, description: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind: "bug", title, description })
          .expect(201)
      ).body as Record<string, unknown> & { id: string };

    // Widget POST response must not include hotfix
    const tSuggestedOnly = await createEmbedTicket(
      hsHf.conversation_token,
      "Production outage database down payment failed",
      "Critical outage production payment failed mất dữ liệu trên toàn hệ thống",
    );
    expect("hotfix" in tSuggestedOnly).toBe(false);

    const tSev1 = await createEmbedTicket(hsHf.conversation_token, "Hotfix ticket SEV1", "Ticket SEV1 description");
    const tSev2 = await createEmbedTicket(hsHf.conversation_token, "Hotfix ticket SEV2", "Ticket SEV2 description");
    const tSev3 = await createEmbedTicket(hsHf.conversation_token, "Hotfix ticket SEV3", "Ticket SEV3 description");
    const tClosed = await createEmbedTicket(hsHf.conversation_token, "Hotfix closed ticket", "Closed ticket description");
    const tRaceSame = await createEmbedTicket(hsHf.conversation_token, "Hotfix race same", "Race same description");
    const tRaceDiff = await createEmbedTicket(hsHf.conversation_token, "Hotfix race diff", "Race diff description");
    const otherOrgTicket = await createEmbedTicket(hsB.conversation_token, "Other org hotfix ticket", "Org B description");

    // Widget GET list must not include hotfix
    const embedList = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsHf.conversation_token}`)
      .expect(200);
    for (const item of embedList.body.items as Array<Record<string, unknown>>) {
      expect("hotfix" in item).toBe(false);
    }

    // Lookup project IDs for demo-erp (prodA1), demo-crm (prodA2), demo-lms (prodB)
    const projA1Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-erp'", [orgAId])
    ).rows[0]!.id;
    const projA2Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-crm'", [orgAId])
    ).rows[0]!.id;
    const projBId = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-lms'", [orgBId])
    ).rows[0]!.id;

    // Seed hotfixes directly (never modifying packages/db/src/admin.ts)
    const insertHotfix = async (orgId: string, projectId: string, incidentId: string, severity: "SEV1" | "SEV2", cancelled = false) => {
      const id = (
        await pool.query<{ id: string }>(
          `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
           VALUES ($1, $2, $3, $4, 'Operator opened hotfix justification >= 20 chars', 900000031)
           RETURNING id`,
          [orgId, projectId, incidentId, severity],
        )
      ).rows[0]!.id;
      if (cancelled) {
        await pool.query("UPDATE hotfixes SET state = 'CANCELLED' WHERE id = $1", [id]);
      }
      return id;
    };

    const hfA1 = await insertHotfix(orgAId, projA1Id, "INC-20261231-001", "SEV1");
    const hfA1Second = await insertHotfix(orgAId, projA1Id, "INC-20261231-002", "SEV2");
    await insertHotfix(orgAId, projA1Id, "INC-20261231-003", "SEV1", true);
    await insertHotfix(orgAId, projA2Id, "INC-20261231-004", "SEV1"); // Different project in same org
    await insertHotfix(orgBId, projBId, "INC-20261231-005", "SEV1"); // Different org

    // Human severity decisions
    const decideSev = async (tid: string, severity: "SEV1" | "SEV2" | "SEV3" | "SEV4") =>
      api()
        .post(`/support/products/${prodA1Id}/tickets/${tid}/severity`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ severity, reason: `Human decided ${severity} for hotfix link test` })
        .expect(201);

    await decideSev(tSev1.id, "SEV1");
    await decideSev(tSev2.id, "SEV2");
    await decideSev(tSev3.id, "SEV3");
    await decideSev(tClosed.id, "SEV1");
    await decideSev(tRaceSame.id, "SEV1");
    await decideSev(tRaceDiff.id, "SEV2");

    // Close tClosed
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${tClosed.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Closing ticket for hotfix test" })
      .expect(200);

    const hfUrl = (pid: string, tid: string) => `/support/products/${pid}/tickets/${tid}/hotfix`;

    // 401 unauthenticated & 403 CSRF Origin mismatch
    await api().post(hfUrl(prodA1Id, tSev1.id)).set("Origin", ORIGIN).send({ incident_id: "INC-20261231-001" }).expect(401);
    await api().delete(hfUrl(prodA1Id, tSev1.id)).set("Origin", ORIGIN).expect(401);
    await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(403);
    await api()
      .delete(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .expect(403);

    // 403 viewer_a and pm_a
    for (const actor of ["viewer_a", "pm_a"]) {
      await api()
        .post(hfUrl(prodA1Id, tSev1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send({ incident_id: "INC-20261231-001" })
        .expect(403);
      await api()
        .delete(hfUrl(prodA1Id, tSev1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .expect(403);
    }

    // 404 cross-org, cross-product, unknown ticket, unknown incident, cross-project hotfix (must not leak)
    await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(404);
    await api()
      .post(hfUrl(prodBId, otherOrgTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-005" })
      .expect(404);
    await api()
      .post(hfUrl(prodA2Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-004" })
      .expect(404);
    await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-999" })
      .expect(404);
    // Hotfix exists in orgA projA2 (INC-20261231-004), ticket is in projA1 -> generic 404
    const crossProjRes = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-004" })
      .expect(404);
    expect(JSON.stringify(crossProjRes.body)).not.toContain("demo-crm");
    expect(JSON.stringify(crossProjRes.body)).not.toContain("other");

    // Hotfix exists in orgB (INC-20261231-005) -> 404
    await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-005" })
      .expect(404);

    // 422 invalid payload
    for (const bad of [{}, { incident_id: "bad-id" }, { incident_id: "INC-20261231-001", extra: true }]) {
      await api()
        .post(hfUrl(prodA1Id, tSev1.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(bad)
        .expect(422);
    }

    // 422 severity_not_hotfix_eligible: suggested SEV2/SEV1 WITHOUT human decision must be rejected!
    const sugCheck = await api()
      .get(`/support/products/${prodA1Id}/tickets/${tSuggestedOnly.id}/suggestions`)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(["SEV1", "SEV2"]).toContain(sugCheck.body.bundle.severity.suggested);
    const noHumanSevErr = await api()
      .post(hfUrl(prodA1Id, tSuggestedOnly.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(422);
    expect(noHumanSevErr.body.message).toBe("severity_not_hotfix_eligible");

    // 422 severity_not_hotfix_eligible: human SEV3 rejected
    const sev3Err = await api()
      .post(hfUrl(prodA1Id, tSev3.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(422);
    expect(sev3Err.body.message).toBe("severity_not_hotfix_eligible");

    // 409 ticket_closed
    const closedErr = await api()
      .post(hfUrl(prodA1Id, tClosed.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(409);
    expect(closedErr.body.message).toBe("ticket_closed");

    // 409 hotfix_cancelled
    const cancelledErr = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-003" })
      .expect(409);
    expect(cancelledErr.body.message).toBe("hotfix_cancelled");

    // DELETE when no link exists -> 404
    await api()
      .delete(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(404);

    // 201 link tSev1 (admin_a) and tSev2 (maintainer_a) to same hotfix INC-20261231-001
    const link1Res = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(201);
    const link1 = SupportTicketHotfixLinkResponseSchema.parse(link1Res.body);
    expect(link1.created).toBe(true);
    expect(link1.hotfix_id).toBe(hfA1);
    expect(link1.hotfix).toEqual({
      incident_id: "INC-20261231-001",
      severity: "SEV1",
      state: "INCIDENT_CONFIRMED",
    });

    const link2Res = await api()
      .post(hfUrl(prodA1Id, tSev2.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(201);
    expect(SupportTicketHotfixLinkResponseSchema.parse(link2Res.body).created).toBe(true);

    // 200 idempotent re-link of same hotfix -> no duplicate DB row, no new audit row
    const relinkRes = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ incident_id: "INC-20261231-001" })
      .expect(200);
    const relinkDto = SupportTicketHotfixLinkResponseSchema.parse(relinkRes.body);
    expect(relinkDto.created).toBe(false);
    expect(relinkDto.linked_by_github_user_id).toBe(900000031);

    // 409 ticket_hotfix_already_linked when linking to a DIFFERENT hotfix
    const diffErr = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-002" })
      .expect(409);
    expect(diffErr.body.message).toBe("ticket_hotfix_already_linked");

    // Admin detail and list show hotfix: { incident_id, severity, state }
    const detail1 = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tSev1.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(detail1.hotfix).toEqual({
      incident_id: "INC-20261231-001",
      severity: "SEV1",
      state: "INCIDENT_CONFIRMED",
    });

    const list1 = SupportAdminTicketListResponseSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets?limit=50`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    const listMap = new Map(list1.items.map((i) => [i.id, i]));
    expect(listMap.get(tSev1.id)?.hotfix).toEqual({
      incident_id: "INC-20261231-001",
      severity: "SEV1",
      state: "INCIDENT_CONFIRMED",
    });
    expect(listMap.get(tSev3.id)?.hotfix).toBeNull();

    // Concurrent requests: same incident -> 1x 201 and 1x 200, only 1 link row
    const [rSameA, rSameB] = await Promise.all([
      api()
        .post(hfUrl(prodA1Id, tRaceSame.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ incident_id: "INC-20261231-001" }),
      api()
        .post(hfUrl(prodA1Id, tRaceSame.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send({ incident_id: "INC-20261231-001" }),
    ]);
    expect([rSameA.status, rSameB.status].sort()).toEqual([200, 201]);
    expect(
      Number(
        (
          await pool.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM support_ticket_hotfix_links WHERE ticket_id = $1",
            [tRaceSame.id],
          )
        ).rows[0]!.n,
      ),
    ).toBe(1);

    // Concurrent requests: different incidents -> 1x 201 and 1x 409, only 1 link row
    const [rDiffA, rDiffB] = await Promise.all([
      api()
        .post(hfUrl(prodA1Id, tRaceDiff.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ incident_id: "INC-20261231-001" }),
      api()
        .post(hfUrl(prodA1Id, tRaceDiff.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send({ incident_id: "INC-20261231-002" }),
    ]);
    expect([rDiffA.status, rDiffB.status].sort()).toEqual([201, 409]);
    expect(
      Number(
        (
          await pool.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM support_ticket_hotfix_links WHERE ticket_id = $1",
            [tRaceDiff.id],
          )
        ).rows[0]!.n,
      ),
    ).toBe(1);

    // DELETE unlink -> 200, clears link, writes audit
    const unlinkRes = await api()
      .delete(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    const unlinkDto = SupportTicketHotfixUnlinkResponseSchema.parse(unlinkRes.body);
    expect(unlinkDto.removed).toBe(true);
    expect(unlinkDto.hotfix_id).toBe(hfA1);
    expect(unlinkDto.incident_id).toBe("INC-20261231-001");

    const afterUnlinkDetail = SupportAdminTicketDetailSchema.parse(
      (
        await api()
          .get(`/support/products/${prodA1Id}/tickets/${tSev1.id}`)
          .set("Cookie", as("admin_a"))
          .expect(200)
      ).body,
    );
    expect(afterUnlinkDetail.hotfix).toBeNull();

    // Can re-link to hfA1Second after unlinking
    const relinkOtherRes = await api()
      .post(hfUrl(prodA1Id, tSev1.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ incident_id: "INC-20261231-002" })
      .expect(201);
    expect(SupportTicketHotfixLinkResponseSchema.parse(relinkOtherRes.body).hotfix_id).toBe(hfA1Second);

    // Verify audit events for tSev1: linked (001), unlinked (001), linked (002); no ticket content in metadata
    const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events
        WHERE org_id = $1
          AND action IN ('support_ticket.hotfix_linked', 'support_ticket.hotfix_unlinked')
          AND target_id = $2
        ORDER BY occurred_at ASC, id ASC`,
      [orgAId, tSev1.id],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      "support_ticket.hotfix_linked",
      "support_ticket.hotfix_unlinked",
      "support_ticket.hotfix_linked",
    ]);
    for (const row of audits.rows) {
      expect(Object.keys(row.metadata).sort()).toEqual([
        "hotfix_id",
        "incident_id",
        "productId",
        "ticketId",
      ]);
    }
    const serializedAudit = JSON.stringify(audits.rows);
    expect(serializedAudit).not.toContain("Hotfix ticket SEV1");
    expect(serializedAudit).not.toContain("Ticket SEV1 description");
  });

  it("verifies bug fix post-deploy via deployment_records, unlocks/blocks status feedback, handles withdraw/not_fixed/reopen/newer-release/concurrency/isolation/widget (TICKET-FIXED-1)", async () => {
    const hsFix = await handshake(
      stgPkA1,
      signIdentityToken(validClaims({ sub: "usr_fix_a1" }), FAKE_SECRET_STG),
    );
    const hsPrdFix = await handshake(
      prdPkA1,
      signIdentityToken(validClaims({ env: "production", sub: "usr_fix_prd_a1" }), FAKE_SECRET_PRD),
    );
    const existingEnvB = await pool.query<{ publishable_key_id: string }>(
      "SELECT publishable_key_id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging' LIMIT 1",
      [prodBId],
    );
    const stgPkB = existingEnvB.rows[0]
      ? existingEnvB.rows[0].publishable_key_id
      : (
          (
            await api()
              .post("/projects/demo-lms/support-product/environments")
              .set("Origin", ORIGIN)
              .set("Cookie", as("admin_b"))
              .send({
                environment: "staging",
                allowed_origins: ["https://app.example.com"],
                identity_verification_secret_ref: FAKE_ENV_REF_STG,
              })
              .expect(201)
          ).body.publishable_key_id as string
        );
    const hsB = await handshake(
      stgPkB,
      signIdentityToken(validClaims({ product: "demo-lms", sub: "usr_fix_b1" }), FAKE_SECRET_STG),
    );

    const createEmbedTicket = async (
      token: string,
      kind: "bug" | "question" | "feature",
      title: string,
      description: string,
    ) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${token}`)
          .send({ kind, title, description })
          .expect(201)
      ).body as Record<string, unknown> & { id: string };

    const bugTicket = await createEmbedTicket(hsFix.conversation_token, "bug", "Fix ver bug 1", "Bug desc 1");
    const bugTicket2 = await createEmbedTicket(hsFix.conversation_token, "bug", "Fix ver bug 2", "Bug desc 2");
    const bugTicketRace = await createEmbedTicket(hsFix.conversation_token, "bug", "Fix ver bug race", "Race desc");
    const bugTicketPrd = await createEmbedTicket(hsPrdFix.conversation_token, "bug", "Fix ver bug prod", "Prod bug");
    const questionTicket = await createEmbedTicket(hsFix.conversation_token, "question", "Fix ver question", "How to?");
    const orgBTicket = await createEmbedTicket(hsB.conversation_token, "bug", "Org B bug", "Org B desc");

    const projA1Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-erp'", [orgAId])
    ).rows[0]!.id;
    const projA2Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-crm'", [orgAId])
    ).rows[0]!.id;
    const stgEnvA1Id = (
      await pool.query<{ id: string }>(
        "SELECT id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging'",
        [prodA1Id],
      )
    ).rows[0]!.id;
    const prdEnvA1Id = (
      await pool.query<{ id: string }>(
        "SELECT id FROM support_product_environments WHERE product_id = $1 AND environment = 'production'",
        [prodA1Id],
      )
    ).rows[0]!.id;
    const stgEnvA2Id = (
      await pool.query<{ id: string }>(
        "SELECT id FROM support_product_environments WHERE product_id = $1 AND environment = 'staging'",
        [prodA2Id],
      )
    ).rows[0]!.id;

    // Seed releases & deployment_records directly (never modifying packages/db/src/deployment-records.ts)
    const API_IMG = `ghcr.io/example/api@sha256:${"1".repeat(64)}`;
    const WEB_IMG = `ghcr.io/example/web@sha256:${"2".repeat(64)}`;
    let commentSeq = 50000;

    const insertReleaseRow = async (opts: {
      orgId: string;
      projId: string;
      prodId: string;
      envId: string;
      version: string;
      sha: string;
      digest: string | null;
      tableDeployedAt: string;
    }) =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO support_product_releases
             (org_id, project_id, product_id, product_env_id, release_version, target_sha, release_manifest_digest, deployed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
           RETURNING id`,
          [opts.orgId, opts.projId, opts.prodId, opts.envId, opts.version, opts.sha, opts.digest, opts.tableDeployedAt],
        )
      ).rows[0]!.id;

    const insertDeployRecord = async (opts: {
      orgId: string;
      projId: string;
      version: string;
      sha: string;
      digest: string;
      deployedAt: string;
    }) => {
      const mRes = await pool.query<{ id: string }>(
        `INSERT INTO release_manifests
           (org_id, project_id, release_version, target_sha, digest, kind, canonical_json, created_by_github_user_id)
         VALUES ($1, $2, $3, $4, $5, 'release_train', '{}', 900000001)
         ON CONFLICT (project_id, digest) DO UPDATE SET release_version = EXCLUDED.release_version
         RETURNING id`,
        [opts.orgId, opts.projId, opts.version, opts.sha, opts.digest],
      );
      const cId = ++commentSeq;
      const aRes = await pool.query<{ id: string }>(
        `INSERT INTO release_approvals
           (org_id, project_id, manifest_id, environment, release_manifest_digest, target_sha, pipeline_run_id,
            decision, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at)
         VALUES ($1, $2, $3, 'production', $4, $5, $6, 'approved', 900000001, $7, $8, $9, now())
         RETURNING id`,
        [
          opts.orgId,
          opts.projId,
          mRes.rows[0]!.id,
          opts.digest,
          opts.sha,
          `run-${cId}`,
          cId,
          cId + 1000,
          `https://github.com/org/repo/pull/1#issuecomment-${cId}`,
        ],
      );
      return (
        await pool.query<{ id: string }>(
          `INSERT INTO deployment_records
             (org_id, project_id, kind, release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id,
              approval_receipt_id, gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at)
           VALUES ($1, $2, 'deployed', $3, $4, $5, $6, $7, $8, $9, 'passed', 'passed', 'passed', $10::timestamptz)
           RETURNING id`,
          [
            opts.orgId,
            opts.projId,
            opts.digest,
            opts.sha,
            API_IMG,
            WEB_IMG,
            `run-${cId}`,
            aRes.rows[0]!.id,
            cId + 2000,
            opts.deployedAt,
          ],
        )
      ).rows[0]!.id;
    };

    const shaValid = "a".repeat(40);
    const digestValid = `sha256:${"1".repeat(64)}`;
    const shaOther = "b".repeat(40);
    const digestOther = `sha256:${"2".repeat(64)}`;
    const digestNewer = `sha256:${"3".repeat(64)}`;
    const shaNewer = "c".repeat(40);

    // Deliberately set support_product_releases.deployed_at to a DIFFERENT future/distinct time vs deployment_records.deployed_at
    const releaseTableTimestamp = "2099-01-01T00:00:00.000Z";
    const realDeployedAt1 = "2026-12-30T01:00:00.000Z";
    const realDeployedAt2 = "2026-12-30T03:00:00.000Z";

    // Release 1: only in support_product_releases (no deployment_records)
    const relNoDeploy = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.1",
      sha: "d".repeat(40),
      digest: `sha256:${"d".repeat(64)}`,
      tableDeployedAt: realDeployedAt1,
    });

    // Release 2: digest null
    const relNullDigest = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.2",
      sha: shaValid,
      digest: null,
      tableDeployedAt: realDeployedAt1,
    });

    // Release 3: valid deployment_records match (with different table deployed_at!)
    const relValid1 = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.3",
      sha: shaValid,
      digest: digestValid,
      tableDeployedAt: releaseTableTimestamp,
    });
    const depValid1 = await insertDeployRecord({
      orgId: orgAId,
      projId: projA1Id,
      version: "10.0.3",
      sha: shaValid,
      digest: digestValid,
      deployedAt: realDeployedAt1,
    });

    // Release 4: digest mismatch vs deployment_records (same sha, different digest)
    const relDigestMismatch = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.4",
      sha: shaOther,
      digest: `sha256:${"9".repeat(64)}`,
      tableDeployedAt: realDeployedAt1,
    });
    await insertDeployRecord({
      orgId: orgAId,
      projId: projA1Id,
      version: "10.0.4",
      sha: shaOther,
      digest: digestOther,
      deployedAt: realDeployedAt1,
    });

    // Release 5: target_sha mismatch vs deployment_records (same digest, different sha)
    const relShaMismatch = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.5",
      sha: "e".repeat(40),
      digest: digestOther,
      tableDeployedAt: realDeployedAt1,
    });

    // Release in prodA1 PRODUCTION env (different env from staging bugTicket!)
    const relPrdEnv = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: prdEnvA1Id,
      version: "10.0.6",
      sha: shaValid,
      digest: digestValid,
      tableDeployedAt: realDeployedAt1,
    });

    // Release in prodA2 (different project in same org)
    const relProjA2 = await insertReleaseRow({
      orgId: orgAId,
      projId: projA2Id,
      prodId: prodA2Id,
      envId: stgEnvA2Id,
      version: "10.0.7",
      sha: shaValid,
      digest: digestValid,
      tableDeployedAt: realDeployedAt1,
    });
    await insertDeployRecord({
      orgId: orgAId,
      projId: projA2Id,
      version: "10.0.7",
      sha: shaValid,
      digest: digestValid,
      deployedAt: realDeployedAt1,
    });

    const fvUrl = (pid: string, tid: string) => `/support/products/${pid}/tickets/${tid}/fix-verification`;
    const draftUrl = (pid: string, tid: string, qs = "") =>
      `/support/products/${pid}/tickets/${tid}/status-feedback${qs}`;
    const publishUrl = (pid: string, tid: string) =>
      `/support/products/${pid}/tickets/${tid}/status-feedback/publish`;

    // 1. Auth / RBAC / CSRF / cross-org / cross-product / cross-env
    await api().get(fvUrl(prodA1Id, bugTicket.id)).expect(401);
    await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .send({ outcome: "not_fixed" })
      .expect(401);
    await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send({ outcome: "not_fixed" })
      .expect(403);

    for (const actor of ["viewer_a", "pm_a"]) {
      await api().get(fvUrl(prodA1Id, bugTicket.id)).set("Cookie", as(actor)).expect(403);
      await api()
        .post(fvUrl(prodA1Id, bugTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
        .expect(403);
    }

    // Cross-org & cross-product 404
    await api().get(fvUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_b")).expect(404);
    await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_b"))
      .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
      .expect(404);
    await api()
      .post(fvUrl(prodBId, orgBTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "not_fixed" })
      .expect(404);
    await api()
      .post(fvUrl(prodA2Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relProjA2, method: "uat" })
      .expect(404);

    // Release from other project or other env of same product -> 404
    await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relProjA2, method: "uat" })
      .expect(404);
    await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relPrdEnv, method: "uat" })
      .expect(404);

    // 2. Non-bug ticket -> 422 ticket_not_a_bug
    const nonBugErr = await api()
      .post(fvUrl(prodA1Id, questionTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
      .expect(422);
    expect(nonBugErr.body.message).toBe("ticket_not_a_bug");

    // 3. Invalid releases (no deploy record, null digest, digest mismatch, target_sha mismatch) -> 422 release_not_deployed
    for (const badRelId of [relNoDeploy, relNullDigest, relDigestMismatch, relShaMismatch]) {
      const errRes = await api()
        .post(fvUrl(prodA1Id, bugTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ outcome: "fixed", product_release_id: badRelId, method: "uat" })
        .expect(422);
      expect(errRes.body.message).toBe("release_not_deployed");
    }

    // Strict body check: extra fields / client timestamps rejected
    for (const badBody of [
      { outcome: "fixed", product_release_id: relValid1, method: "uat", verified_at: "2026-12-31T00:00:00Z" },
      { outcome: "fixed", product_release_id: relValid1, method: "uat", reason: "nope" },
      { outcome: "not_fixed", product_release_id: relValid1 },
    ]) {
      await api()
        .post(fvUrl(prodA1Id, bugTicket.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(badBody)
        .expect(422);
    }

    // 4. GET fix-verification shows ONLY relValid1 (deployed_at from deployment_records, NOT release table!)
    const initialFv = SupportTicketFixVerificationGetResponseSchema.parse(
      (
        await api()
          .get(fvUrl(prodA1Id, bugTicket.id))
          .set("Cookie", as("maintainer_a"))
          .expect(200)
      ).body,
    );
    expect(initialFv.latest).toBeNull();
    expect(initialFv.effective).toBe(false);
    expect(initialFv.eligible_releases.map((r) => r.product_release_id)).toEqual([relValid1]);
    expect(initialFv.eligible_releases[0]!.deployed_at).toBe(realDeployedAt1);
    expect(initialFv.eligible_releases[0]!.deployed_at).not.toBe(releaseTableTimestamp);

    // 5. Before verification, closed bugTicket stays blocked
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${bugTicket.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng tạm để kiểm tra chưa verify" })
      .expect(200);
    const blockedBefore = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(blockedBefore.messageKind).not.toBe("fixed");
    expect(blockedBefore.blocked.length).toBeGreaterThan(0);

    // 6. Maintainer verifies bugTicket fixed on relValid1 -> unlocks "fixed" draft and allows publish!
    const createdFix = SupportTicketFixVerificationCreateResponseSchema.parse(
      (
        await api()
          .post(fvUrl(prodA1Id, bugTicket.id))
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintainer_a"))
          .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
          .expect(201)
      ).body,
    );
    expect(createdFix.effective).toBe(true);
    expect(createdFix.verification.deployment_record_id).toBe(depValid1);
    expect(createdFix.verification.deployed_at).toBe(realDeployedAt1);

    const fixedDraft = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(fixedDraft.messageKind).toBe("fixed");
    expect(fixedDraft.blocked).toEqual([]);
    expect(fixedDraft.claims).toContain("fixed_in_release");
    expect(fixedDraft.claims).toContain("verified_after_deploy");

    const pubFixed = SupportTicketStatusFeedbackPublishResponseSchema.parse(
      (
        await api()
          .post(publishUrl(prodA1Id, bugTicket.id))
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintainer_a"))
          .send({
            locale: "vi",
            messageKind: "fixed",
            expectedDraftSha256: fixedDraft.draftSha256,
          })
          .expect(201)
      ).body,
    );
    expect(pubFixed.messageKind).toBe("fixed");

    // 7. Newer release deployed in project -> earlier verification STILL remains effective!
    const relValid2 = await insertReleaseRow({
      orgId: orgAId,
      projId: projA1Id,
      prodId: prodA1Id,
      envId: stgEnvA1Id,
      version: "10.0.8",
      sha: shaNewer,
      digest: digestNewer,
      tableDeployedAt: releaseTableTimestamp,
    });
    await insertDeployRecord({
      orgId: orgAId,
      projId: projA1Id,
      version: "10.0.8",
      sha: shaNewer,
      digest: digestNewer,
      deployedAt: realDeployedAt2,
    });

    const afterNewerReleaseFv = SupportTicketFixVerificationGetResponseSchema.parse(
      (await api().get(fvUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(afterNewerReleaseFv.effective).toBe(true);
    // Newest eligible release first
    expect(afterNewerReleaseFv.eligible_releases.map((r) => r.product_release_id)).toEqual([
      relValid2,
      relValid1,
    ]);
    const stillFixedDraft = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(stillFixedDraft.messageKind).toBe("fixed");

    // 8. Reopening closed ticket (closed -> open) inserts not_fixed in same tx and blocks "fixed"
    await api()
      .post(`/support/products/${prodA1Id}/tickets/${bugTicket.id}/status`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Khách báo lỗi xuất hiện lại" })
      .expect(200);
    const afterReopenFv = SupportTicketFixVerificationGetResponseSchema.parse(
      (await api().get(fvUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(afterReopenFv.effective).toBe(false);
    expect(afterReopenFv.invalid_reason).toBe("not_fixed");
    expect(afterReopenFv.latest?.outcome).toBe("not_fixed");

    const afterReopenDraft = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicket.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(afterReopenDraft.messageKind).not.toBe("fixed");

    // 9. Newer not_fixed decision (with redacted reason) blocks earlier fixed verification
    await api()
      .post(fvUrl(prodA1Id, bugTicket2.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relValid1, method: "smoke" })
      .expect(201);
    const secretMarker = ["gh", "p_"].join("") + "9".repeat(36);
    const rejRes = SupportTicketFixVerificationCreateResponseSchema.parse(
      (
        await api()
          .post(fvUrl(prodA1Id, bugTicket2.id))
          .set("Origin", ORIGIN)
          .set("Cookie", as("admin_a"))
          .send({ outcome: "not_fixed", reason: `Vẫn lỗi token ${secretMarker}` })
          .expect(201)
      ).body,
    );
    expect(rejRes.effective).toBe(false);
    expect(rejRes.verification.reason).not.toContain(secretMarker);
    const bug2Draft = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicket2.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(bug2Draft.messageKind).not.toBe("fixed");

    // 10. Concurrent POST requests serialize cleanly with monotonic seq
    const [raceA, raceB] = await Promise.all([
      api()
        .post(fvUrl(prodA1Id, bugTicketRace.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" }),
      api()
        .post(fvUrl(prodA1Id, bugTicketRace.id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send({ outcome: "fixed", product_release_id: relValid2, method: "smoke" }),
    ]);
    expect([raceA.status, raceB.status]).toEqual([201, 201]);
    expect(raceA.body.verification.seq).not.toBe(raceB.body.verification.seq);

    // 11. Withdrawn deployment BETWEEN viewing draft and publish -> publish rejected with 409 draft_changed!
    await api()
      .post(fvUrl(prodA1Id, bugTicketPrd.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relPrdEnv, method: "user_confirmed" })
      .expect(201);
    const preWithdrawDraft = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(prodA1Id, bugTicketPrd.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(preWithdrawDraft.messageKind).toBe("fixed");

    // Going back by deploying an OLDER release through the gate leaves no withdrawn row, but the fix is not live.
    const deployVersion = (version: string, char: string) =>
      insertDeployRecord({
        orgId: orgAId,
        projId: projA1Id,
        version,
        sha: char.repeat(40),
        digest: `sha256:${char.repeat(64)}`,
        deployedAt: new Date().toISOString(),
      });
    const readFv = async (ticketId: string) =>
      SupportTicketFixVerificationGetResponseSchema.parse(
        (await api().get(fvUrl(prodA1Id, ticketId)).set("Cookie", as("admin_a")).expect(200)).body,
      );
    await deployVersion("9.9.9", "8");
    const olderLive = await readFv(bugTicketPrd.id);
    expect(olderLive.effective).toBe(false);
    expect(olderLive.invalid_reason).toBe("older_release_deployed");
    expect(olderLive.eligible_releases).toEqual([]);
    const publishOlder = await api()
      .post(publishUrl(prodA1Id, bugTicketPrd.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ locale: "vi", messageKind: "fixed", expectedDraftSha256: preWithdrawDraft.draftSha256 })
      .expect(409);
    expect(publishOlder.body.message).toBe("draft_changed");
    const verifyOlder = await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
      .expect(409);
    expect(verifyOlder.body.message).toBe("older_release_deployed");

    // Versions compare as numbers ("10.0.10" is newer than "10.0.9"); a newer release restores the verification.
    await deployVersion("10.0.10", "9");
    expect((await readFv(bugTicketPrd.id)).effective).toBe(true);

    // Withdraw deployment in projA1
    await pool.query(
      `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
       VALUES ($1, $2, 'withdrawn', 'rollback', 900000001)`,
      [orgAId, projA1Id],
    );

    const publishAfterWithdraw = await api()
      .post(publishUrl(prodA1Id, bugTicketPrd.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        locale: "vi",
        messageKind: "fixed",
        expectedDraftSha256: preWithdrawDraft.draftSha256,
      })
      .expect(409);
    expect(publishAfterWithdraw.body.message).toBe("draft_changed");

    // Also POST fix-verification on withdrawn release -> 409 deployment_withdrawn
    const verifyWithdrawnErr = await api()
      .post(fvUrl(prodA1Id, bugTicket.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: relValid1, method: "uat" })
      .expect(409);
    expect(verifyWithdrawnErr.body.message).toBe("deployment_withdrawn");

    const postWithdrawFv = SupportTicketFixVerificationGetResponseSchema.parse(
      (await api().get(fvUrl(prodA1Id, bugTicketPrd.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(postWithdrawFv.effective).toBe(false);
    expect(postWithdrawFv.invalid_reason).toBe("deployment_withdrawn");
    expect(postWithdrawFv.eligible_releases).toEqual([]);

    // 12. Widget endpoints must not expose verification data
    const embedList = await api()
      .get("/support/embed/tickets")
      .set("Authorization", `Bearer ${hsFix.conversation_token}`)
      .expect(200);
    const embedStr = JSON.stringify(embedList.body);
    expect(embedStr).not.toContain("fix_verification");
    expect(embedStr).not.toContain("deployment_record_id");
    expect(embedStr).not.toContain("verified_at");

    // 13. Audit events contain IDs only, no reason or ticket content
    const fvAudits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events
        WHERE org_id = $1
          AND action IN ('support_ticket.fix_verified', 'support_ticket.fix_rejected')
          AND target_id IN ($2, $3)
        ORDER BY id ASC`,
      [orgAId, bugTicket.id, bugTicket2.id],
    );
    expect(fvAudits.rows.length).toBeGreaterThanOrEqual(4);
    const auditSerialized = JSON.stringify(fvAudits.rows);
    expect(auditSerialized).not.toContain("Khách báo lỗi");
    expect(auditSerialized).not.toContain("Vẫn lỗi token");
    expect(auditSerialized).not.toContain(secretMarker);
    expect(auditSerialized).not.toContain("Fix ver bug");
    for (const row of fvAudits.rows) {
      if (row.action === "support_ticket.fix_verified") {
        expect(Object.keys(row.metadata).sort()).toEqual([
          "deploymentRecordId",
          "productId",
          "productReleaseId",
          "ticketId",
          "verificationId",
        ]);
      } else {
        expect(Object.keys(row.metadata).sort()).toEqual([
          "productId",
          "ticketId",
          "verificationId",
        ]);
      }
    }
  });

  it("requires a newer deployment_records.seq to re-confirm fixed after a ticket is reopened (TICKET-REOPEN-1)", async () => {
    const hsReopen = await handshake(
      prdPkA1,
      signIdentityToken(validClaims({ env: "production", sub: "usr_reopen_prd_a1" }), FAKE_SECRET_PRD),
    );

    const createBug = async (title: string) =>
      (
        await api()
          .post("/support/embed/tickets")
          .set("Authorization", `Bearer ${hsReopen.conversation_token}`)
          .send({ kind: "bug", title, description: `${title} description` })
          .expect(201)
      ).body as { id: string };

    const projA1Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'demo-erp'", [orgAId])
    ).rows[0]!.id;
    const prdEnvA1Id = (
      await pool.query<{ id: string }>(
        "SELECT id FROM support_product_environments WHERE product_id = $1 AND environment = 'production'",
        [prodA1Id],
      )
    ).rows[0]!.id;

    const API_IMG = `ghcr.io/example/api@sha256:${"4".repeat(64)}`;
    const WEB_IMG = `ghcr.io/example/web@sha256:${"5".repeat(64)}`;
    let commentSeq = 60000;

    const seedReleaseAndDeploy = async (version: string, hexPair: string, deployedAt: string) => {
      const sha = hexPair.repeat(20);
      const digest = `sha256:${hexPair.repeat(32)}`;
      const relId = (
        await pool.query<{ id: string }>(
          `INSERT INTO support_product_releases
             (org_id, project_id, product_id, product_env_id, release_version, target_sha, release_manifest_digest, deployed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
           RETURNING id`,
          [orgAId, projA1Id, prodA1Id, prdEnvA1Id, version, sha, digest, deployedAt],
        )
      ).rows[0]!.id;
      const mRes = await pool.query<{ id: string }>(
        `INSERT INTO release_manifests
           (org_id, project_id, release_version, target_sha, digest, kind, canonical_json, created_by_github_user_id)
         VALUES ($1, $2, $3, $4, $5, 'release_train', '{}', 900000001)
         RETURNING id`,
        [orgAId, projA1Id, version, sha, digest],
      );
      const cId = ++commentSeq;
      const aRes = await pool.query<{ id: string }>(
        `INSERT INTO release_approvals
           (org_id, project_id, manifest_id, environment, release_manifest_digest, target_sha, pipeline_run_id,
            decision, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at)
         VALUES ($1, $2, $3, 'production', $4, $5, $6, 'approved', 900000001, $7, $8, $9, now())
         RETURNING id`,
        [
          orgAId,
          projA1Id,
          mRes.rows[0]!.id,
          digest,
          sha,
          `run-reopen-${cId}`,
          cId,
          cId + 1000,
          `https://github.com/org/repo/pull/2#issuecomment-${cId}`,
        ],
      );
      const depRow = (
        await pool.query<{ id: string; seq: string }>(
          `INSERT INTO deployment_records
             (org_id, project_id, kind, release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id,
              approval_receipt_id, gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at)
           VALUES ($1, $2, 'deployed', $3, $4, $5, $6, $7, $8, $9, 'passed', 'passed', 'passed', $10::timestamptz)
           RETURNING id, seq::text AS seq`,
          [
            orgAId,
            projA1Id,
            digest,
            sha,
            API_IMG,
            WEB_IMG,
            `run-reopen-${cId}`,
            aRes.rows[0]!.id,
            cId + 2000,
            deployedAt,
          ],
        )
      ).rows[0]!;
      return { relId, depId: depRow.id, depSeq: Number(depRow.seq) };
    };

    const fvUrl = (tid: string) => `/support/products/${prodA1Id}/tickets/${tid}/fix-verification`;
    const statusUrl = (tid: string) => `/support/products/${prodA1Id}/tickets/${tid}/status`;
    const draftUrl = (tid: string) => `/support/products/${prodA1Id}/tickets/${tid}/status-feedback`;

    const d1 = await seedReleaseAndDeploy("20.0.1", "f1", "2026-12-30T01:00:00.000Z");

    const tMain = await createBug("Reopen rule main ticket");
    const tNeverReopened = await createBug("Never reopened ticket");
    const tReopenBeforeFix = await createBug("Reopened before first fixed");
    const tNotFixedBeforeClose = await createBug("Manual not_fixed before close then reopen");

    // Control 1: Never reopened -> fixed -> not_fixed -> fixed with same release STILL allowed
    await api()
      .post(fvUrl(tNeverReopened.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(201);
    await api()
      .post(fvUrl(tNeverReopened.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "not_fixed", reason: "Vẫn còn lỗi nhỏ" })
      .expect(201);
    await api()
      .post(fvUrl(tNeverReopened.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "smoke" })
      .expect(201);

    // Control 2: Reopened BEFORE any fixed verification -> first fixed on d1 allowed
    await api()
      .post(statusUrl(tReopenBeforeFix.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng nhầm trước khi sửa" })
      .expect(200);
    await api()
      .post(statusUrl(tReopenBeforeFix.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Mở lại để xử lý" })
      .expect(200);
    await api()
      .post(fvUrl(tReopenBeforeFix.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(201);

    // Control 3: fixed(d1) -> manual not_fixed -> closed -> reopen -> fixed(d1) must be rejected 409
    await api()
      .post(fvUrl(tNotFixedBeforeClose.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(201);
    await api()
      .post(fvUrl(tNotFixedBeforeClose.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "not_fixed", reason: "Phát hiện còn lỗi" })
      .expect(201);
    await api()
      .post(statusUrl(tNotFixedBeforeClose.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng tạm ticket" })
      .expect(200);
    await api()
      .post(statusUrl(tNotFixedBeforeClose.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Mở lại sau khi đóng" })
      .expect(200);
    const rejManualBeforeClose = await api()
      .post(fvUrl(tNotFixedBeforeClose.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(409);
    expect(rejManualBeforeClose.body.message).toBe("newer_deployment_required");

    // Main flow: fixed(d1) -> closed -> reopen -> fixed(d1) rejected 409 with zero DB/audit mutations
    await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(201);
    await api()
      .post(statusUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đã phát hành bản sửa" })
      .expect(200);
    await api()
      .post(statusUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Khách báo lỗi tái diễn" })
      .expect(200);

    const beforeRejectFvCount = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM support_ticket_fix_verifications WHERE ticket_id = $1",
          [tMain.id],
        )
      ).rows[0]!.n,
    );
    const beforeRejectAuditCount = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM audit_events WHERE org_id = $1 AND target_id = $2",
          [orgAId, tMain.id],
        )
      ).rows[0]!.n,
    );

    const rejSameDep = await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "smoke" })
      .expect(409);
    expect(rejSameDep.body.message).toBe("newer_deployment_required");

    const afterRejectFvCount = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM support_ticket_fix_verifications WHERE ticket_id = $1",
          [tMain.id],
        )
      ).rows[0]!.n,
    );
    const afterRejectAuditCount = Number(
      (
        await pool.query<{ n: string }>(
          "SELECT count(*)::text AS n FROM audit_events WHERE org_id = $1 AND target_id = $2",
          [orgAId, tMain.id],
        )
      ).rows[0]!.n,
    );
    expect(afterRejectFvCount).toBe(beforeRejectFvCount);
    expect(afterRejectAuditCount).toBe(beforeRejectAuditCount);

    // not_fixed after reopen is NOT blocked
    await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ outcome: "not_fixed", reason: "Đang chờ bản vá mới" })
      .expect(201);

    // Same old d1 is STILL rejected after not_fixed
    const rejStillOld = await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(409);
    expect(rejStillOld.body.message).toBe("newer_deployment_required");

    // Deploy newer release d2 -> fixed(d2) succeeds and unlocks status feedback; old d1 still rejected
    const d2 = await seedReleaseAndDeploy("20.0.2", "f2", "2026-12-30T03:00:00.000Z");
    expect(d2.depSeq).toBeGreaterThan(d1.depSeq);

    const rejOldWhileNewerLive = await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d1.relId, method: "uat" })
      .expect(409);
    expect(rejOldWhileNewerLive.body.message).toBe("newer_deployment_required");

    const okNewer = SupportTicketFixVerificationCreateResponseSchema.parse(
      (
        await api()
          .post(fvUrl(tMain.id))
          .set("Origin", ORIGIN)
          .set("Cookie", as("maintainer_a"))
          .send({ outcome: "fixed", product_release_id: d2.relId, method: "uat" })
          .expect(201)
      ).body,
    );
    expect(okNewer.effective).toBe(true);
    expect(okNewer.verification.deployment_record_id).toBe(d2.depId);

    const draftUnlocked = SupportTicketStatusFeedbackResponseSchema.parse(
      (await api().get(draftUrl(tMain.id)).set("Cookie", as("admin_a")).expect(200)).body,
    );
    expect(draftUnlocked.messageKind).toBe("fixed");

    // Second reopen cycle: closed -> open -> d2 now also rejected with 409 newer_deployment_required
    await api()
      .post(statusUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "open", to: "closed", reason: "Đóng sau bản 20.0.2" })
      .expect(200);
    await api()
      .post(statusUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ from: "closed", to: "open", reason: "Mở lại lần hai" })
      .expect(200);
    const rejSecondReopen = await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d2.relId, method: "uat" })
      .expect(409);
    expect(rejSecondReopen.body.message).toBe("newer_deployment_required");

    // Newer release d3 by seq, but withdrawn -> rejected with 409 deployment_withdrawn as before
    const d3 = await seedReleaseAndDeploy("20.0.3", "f3", "2026-12-30T05:00:00.000Z");
    expect(d3.depSeq).toBeGreaterThan(d2.depSeq);
    await pool.query(
      `INSERT INTO deployment_records (org_id, project_id, kind, withdrawn_reason, actor_github_user_id)
       VALUES ($1, $2, 'withdrawn', 'rollback', 900000001)`,
      [orgAId, projA1Id],
    );
    const rejWithdrawnNewer = await api()
      .post(fvUrl(tMain.id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ outcome: "fixed", product_release_id: d3.relId, method: "uat" })
      .expect(409);
    expect(rejWithdrawnNewer.body.message).toBe("deployment_withdrawn");
  });
});
