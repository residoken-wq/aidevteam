import { SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS } from "@aidevteam/contracts";
import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, createHmac, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * P10-01F: abuse tests for the 4 Sentry evidence endpoints (P8-06C):
 * - GET/PUT support/products/:id/environments/:envId/connectors/sentry
 * - GET/POST support/products/:id/tickets/:ticketId/evidence-links
 * Fetch is always stubbed (no real network). Complements support-evidence.test.ts and
 * sentry-client.test.ts without repeating their cases.
 */

const ORIGIN = "https://cc.example.com";
const FAKE_HMAC_SECRET = ["fake", "abuse", "evidence", "hmac", "01"].join("-");
const FAKE_HMAC_REF = "env:AIDEV_SECRET_SUPPORT_ABUSE_EVIDENCE_HMAC";
const FAKE_SENTRY_TOKEN = ["snt", "rys_"].join("") + "fake_abuse_read_token_0123456789";
const FAKE_SENTRY_REF = "env:AIDEV_SECRET_SUPPORT_SENTRY_ABUSE";
const SAMPLE_TENANT = "d4".repeat(32);
const EVENT_ID = "abcdef0123456789abcdef0123456789";
const EVENT_ID_UUID = "ABCDEF01-2345-6789-ABCD-EF0123456789";
const PROJECT_ID = "4242";
const FAKE_EMAIL = "hoc.vien.test01@example.com";
const FAKE_PHONE = "0912345678";
const FAKE_CCCD = "079123456789";
const FAKE_GH_TOKEN = ["gh", "p_"].join("") + "Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp9Oo8";
const FAKE_JWT =
  ["ey", "J"].join("") + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlX2Zha2VfMDE";
const TITLE_MARKER = "ABUSE_TITLE_MARKER_P10_01F";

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

function sentryEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectID: PROJECT_ID,
    eventID: EVENT_ID,
    groupID: "777",
    title: "Checkout error",
    dateCreated: "2026-12-28T01:02:03Z",
    platform: "javascript",
    tags: [{ key: "environment", value: "staging" }],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("P10-01F abuse: support evidence endpoints", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  const tokens: Record<string, string> = {};

  let orgAId = "";
  let prodA1Id = "";
  let prodA2Id = "";
  let prodA3Id = "";
  let prodBId = "";
  let envA1Id = "";
  let envA2Id = "";
  let envA3Id = "";
  let envBId = "";
  let pkA1 = "";

  let fetchHandler: (url: string, init?: RequestInit) => Promise<Response>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());
  const cfgUrl = (pid: string, eid: string) =>
    `/support/products/${pid}/environments/${eid}/connectors/sentry`;
  const linksUrl = (pid: string, tid: string) =>
    `/support/products/${pid}/tickets/${tid}/evidence-links`;

  const validPut = (overrides: Record<string, unknown> = {}) => ({
    enabled: true,
    api_base_url: "https://sentry.io",
    provider_org_slug: "acme-abuse",
    provider_project_ref: PROJECT_ID,
    provider_environment: "staging",
    read_token_secret_ref: FAKE_SENTRY_REF,
    ...overrides,
  });

  async function configRowCount(envId: string): Promise<number> {
    const r = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM support_product_connector_configs WHERE product_env_id = $1",
      [envId],
    );
    return Number(r.rows[0]!.n);
  }

  async function linkRows(ticketId: string) {
    const r = await pool.query<{
      external_ref_id: string;
      fetch_status: string;
      summary_redacted: string | null;
      metadata_redacted: Record<string, unknown> | null;
      external_url: string | null;
      last_error_code: string | null;
    }>(
      `SELECT external_ref_id, fetch_status, summary_redacted, metadata_redacted, external_url, last_error_code
         FROM support_ticket_evidence_links WHERE ticket_id = $1`,
      [ticketId],
    );
    return r.rows;
  }

  async function createTicket(title: string, evidence?: Record<string, unknown>): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const hs = await api()
      .post("/support/embed/handshake")
      .send({
        publishable_key_id: pkA1,
        host_origin: "https://app.example.com",
        sdk_version: "1.0.0",
        identity_token: signIdentityToken(
          {
            v: 1,
            product: "ab-prod-a1",
            env: "staging",
            sub: "usr_abuse_001",
            tenant: SAMPLE_TENANT,
            iat: now - 10,
            exp: now + 300,
            nonce: `nonce_${randomBytes(12).toString("hex")}`,
          },
          FAKE_HMAC_SECRET,
        ),
      })
      .expect(200);
    const res = await api()
      .post("/support/embed/tickets")
      .set("Authorization", `Bearer ${hs.body.conversation_token}`)
      .send({
        kind: "bug",
        title,
        description: "Abuse test repro steps.",
        ...(evidence ? { evidence, evidence_consent: true } : {}),
      })
      .expect(201);
    return res.body.id as string;
  }

  async function setTicketEvidenceRaw(ticketId: string, rawValue: unknown): Promise<void> {
    // Bypass the embed schema on purpose: simulates a ticket row with tampered/legacy evidence.
    await pool.query(
      `UPDATE support_tickets
          SET evidence = jsonb_build_object('sentry_event_id', $2::jsonb), evidence_consent = true
        WHERE id = $1`,
      [ticketId, JSON.stringify(rawValue)],
    );
  }

  const postLink = (ticketId: string, body: unknown = { provider: "sentry" }) =>
    api()
      .post(linksUrl(prodA1Id, ticketId))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send(body as object);

  beforeAll(async () => {
    process.env.AIDEV_SECRET_SUPPORT_ABUSE_EVIDENCE_HMAC = FAKE_HMAC_SECRET;
    process.env.AIDEV_SECRET_SUPPORT_SENTRY_ABUSE = FAKE_SENTRY_TOKEN;

    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const users: Array<[number, string, string, string]> = [
      [900000161, "org-test-a", "org_admin", "admin_a"],
      [900000162, "org-test-a", "maintainer", "maintainer_a"],
      [900000163, "org-test-a", "viewer", "viewer_a"],
      [900000164, "org-test-b", "org_admin", "admin_b"],
    ];
    for (const [id, org, role, key] of users) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-abuse-evidence') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [id, `test-user-${id}`],
      );
      await grantRole(pool, id, org, role as "org_admin" | "maintainer" | "viewer");
      tokens[key] = await sessionFor(pool, id);
    }
    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'"))
      .rows[0]!.id;

    fetchHandler = async () => new Response("{}", { status: 404 });
    fetchSpy = vi.fn((url: string | URL | Request, init?: RequestInit) =>
      fetchHandler(String(url), init),
    );

    app = await createApp({
      config: testConfig({
        supportGateway: {
          enabled: true,
          rateLimit: {
            windowSeconds: 60,
            handshakePerIp: 500,
            handshakePerKey: 500,
            messagePerIp: 500,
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

    const mkProduct = async (who: string, proj: string, prodSlug: string, origin: string) => {
      await api()
        .post("/projects")
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send({ slug: proj, name: `Abuse ${proj}` })
        .expect(201);
      const prodId = (
        await api()
          .post(`/projects/${proj}/support-product`)
          .set("Origin", ORIGIN)
          .set("Cookie", as(who))
          .send({ product_slug: prodSlug, display_name: `Abuse ${prodSlug}` })
          .expect(201)
      ).body.id as string;
      const env = (
        await api()
          .post(`/projects/${proj}/support-product/environments`)
          .set("Origin", ORIGIN)
          .set("Cookie", as(who))
          .send({
            environment: "staging",
            allowed_origins: [origin],
            identity_verification_secret_ref: FAKE_HMAC_REF,
          })
          .expect(201)
      ).body;
      return { prodId, envId: env.id as string, pk: env.publishable_key_id as string };
    };

    const a1 = await mkProduct("admin_a", "ab-proj-a1", "ab-prod-a1", "https://app.example.com");
    const a2 = await mkProduct("admin_a", "ab-proj-a2", "ab-prod-a2", "https://app2.example.com");
    const a3 = await mkProduct("admin_a", "ab-proj-a3", "ab-prod-a3", "https://app3.example.com");
    const b1 = await mkProduct("admin_b", "ab-proj-b1", "ab-prod-b1", "https://b.example.com");
    prodA1Id = a1.prodId;
    envA1Id = a1.envId;
    pkA1 = a1.pk;
    prodA2Id = a2.prodId;
    envA2Id = a2.envId;
    prodA3Id = a3.prodId;
    envA3Id = a3.envId;
    prodBId = b1.prodId;
    envBId = b1.envId;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(() => {
    fetchSpy.mockClear();
    fetchHandler = async () => new Response("{}", { status: 404 });
  });

  // ---------------------------------------------------------------- PUT connector config

  it("PUT config: rejects SSRF-style api_base_url variants with 422 and stores no row", async () => {
    const variants = [
      "http://sentry.io",
      "https://localhost",
      "https://127.0.0.1",
      "https://169.254.169.254",
      "https://10.0.0.5",
      "https://[::1]",
      "https://a:b@sentry.io",
      "https://*.sentry.io",
      "https://sentry.io/api/0",
      "https://sentry.io/",
      "https://sentry.io?x=1",
      "https://sentry.io#frag",
      "https://xn--sentr-4ve.io",
      "https://sentr\u0443.io",
      "https://sentry.io.evil.example.com",
      "https://de.sentry.io",
      "HTTPS://SENTRY.IO",
      "https://sentry.io:443",
      "https://sentry.io:8443",
      "https://sentry.io\n",
      " https://sentry.io",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "//sentry.io",
      "",
      `https://${"a".repeat(250)}.io`,
    ];
    for (const v of variants) {
      const res = await api()
        .put(cfgUrl(prodA1Id, envA1Id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(validPut({ api_base_url: v }));
      expect(res.status, `api_base_url=${JSON.stringify(v)}`).toBe(422);
    }
    expect(await configRowCount(envA1Id)).toBe(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });

  it("PUT config: rejects secret_ref injection variants with 422, no echo, no row", async () => {
    const variants: unknown[] = [
      "env:AIDEV_SECRET_FOO",
      "env:AIDEV_SECRET_SUPPORT_lower",
      "env:PATH",
      "file:/run/secrets/../etc/passwd",
      "file:/run/secrets/support-../../etc/passwd",
      "file:/run/secrets/support-x/../../../etc/shadow",
      "file:/etc/shadow",
      "db:00000000-0000-0000-0000-000000000000",
      " env:AIDEV_SECRET_SUPPORT_SENTRY_ABUSE",
      "env:AIDEV_SECRET_SUPPORT_SENTRY_ABUSE\n",
      "env:AIDEV_SECRET_SUPPORT_SENTRY_ABUSE\u0000",
      "env:AIDEV_SECRET_SUPPORT_SENTRY_ABUSE;rm -rf /",
      FAKE_SENTRY_TOKEN,
      "",
      123,
      null,
      [FAKE_SENTRY_REF],
      { ref: FAKE_SENTRY_REF },
    ];
    for (const v of variants) {
      const res = await api()
        .put(cfgUrl(prodA1Id, envA1Id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(validPut({ read_token_secret_ref: v }));
      expect(res.status, `secret_ref=${JSON.stringify(v)}`).toBe(422);
      const body = JSON.stringify(res.body);
      expect(body).not.toContain(FAKE_SENTRY_TOKEN);
      expect(body).not.toContain("/etc/");
    }
    expect(await configRowCount(envA1Id)).toBe(0);
  });

  it("PUT config: rejects oversized/extra fields, wrong body shapes (422/413) and non-JSON (415)", async () => {
    const bad: Array<[string, unknown]> = [
      ["org slug 129", validPut({ provider_org_slug: "a".repeat(129) })],
      ["org slug traversal", validPut({ provider_org_slug: "../acme" })],
      ["org slug slash", validPut({ provider_org_slug: "acme/x" })],
      ["project ref encoded slash", validPut({ provider_project_ref: "42%2F..%2F" })],
      ["project ref 129", validPut({ provider_project_ref: "1".repeat(129) })],
      ["env 65", validPut({ provider_environment: "e".repeat(65) })],
      ["env null byte", validPut({ provider_environment: "stg\u0000" })],
      ["enabled string", validPut({ enabled: "true" })],
      ["extra org_id", validPut({ org_id: "00000000-0000-0000-0000-000000000000" })],
      ["extra product_id", validPut({ product_id: prodA2Id })],
      ["extra id", validPut({ id: "00000000-0000-0000-0000-000000000000" })],
      ["extra provider", validPut({ provider: "posthog" })],
      ["extra plaintext token", validPut({ read_token: FAKE_SENTRY_TOKEN })],
      ["array body", [validPut()]],
      ["missing org slug", { ...validPut(), provider_org_slug: undefined }],
    ];
    for (const [label, body] of bad) {
      const res = await api()
        .put(cfgUrl(prodA1Id, envA1Id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send(body as object);
      expect(res.status, label).toBe(422);
      expect(JSON.stringify(res.body)).not.toContain(FAKE_SENTRY_TOKEN);
    }

    // Prototype pollution key arrives as an own property after JSON.parse -> strict schema rejects it.
    const proto = await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .set("Content-Type", "application/json")
      .send(`{"enabled":true,"provider_org_slug":"acme","provider_project_ref":"42","read_token_secret_ref":"${FAKE_SENTRY_REF}","__proto__":{"isAdmin":true}}`);
    expect(proto.status).toBe(422);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();

    // Body above the default JSON limit -> 413.
    const huge = await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPut({ provider_environment: "x".repeat(200 * 1024) }));
    expect(huge.status).toBe(413);

    // Non-JSON media types -> 415 before parsing.
    for (const ct of ["text/plain", "application/x-www-form-urlencoded", "application/xml"]) {
      const res = await api()
        .put(cfgUrl(prodA1Id, envA1Id))
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .set("Content-Type", ct)
        .send(`enabled=true&read_token_secret_ref=${encodeURIComponent(FAKE_SENTRY_REF)}`);
      expect(res.status, ct).toBe(415);
    }
    expect(await configRowCount(envA1Id)).toBe(0);
  });

  it("PUT config: no session 401, missing/evil Origin 403, viewer/maintainer 403, all without a row", async () => {
    await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Origin", ORIGIN)
      .send(validPut())
      .expect(401);
    await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Cookie", as("admin_a"))
      .send(validPut())
      .expect(403);
    await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Origin", "https://evil.example.com")
      .set("Cookie", as("admin_a"))
      .send(validPut())
      .expect(403);
    for (const who of ["viewer_a", "maintainer_a"]) {
      await api()
        .put(cfgUrl(prodA1Id, envA1Id))
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send(validPut())
        .expect(403);
    }
    expect(await configRowCount(envA1Id)).toBe(0);
  });

  it("PUT/GET config: cross-org, mismatched product/env pair and non-UUID ids return 404 with no row", async () => {
    const cases: Array<[string, string, string]> = [
      ["admin_a", prodBId, envBId],
      ["admin_b", prodA1Id, envA1Id],
      ["admin_a", prodA2Id, envA1Id],
      ["admin_a", prodA1Id, envA2Id],
      ["admin_a", prodA1Id, envBId],
      ["admin_a", "not-a-uuid", envA1Id],
      ["admin_a", prodA1Id, "..%2F..%2Fetc"],
      ["admin_a", "00000000-0000-0000-0000-000000000000", envA1Id],
    ];
    for (const [who, pid, eid] of cases) {
      const put = await api()
        .put(cfgUrl(pid, eid))
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send(validPut());
      expect(put.status, `PUT ${who} ${pid}/${eid}`).toBe(404);
      const get = await api().get(cfgUrl(pid, eid)).set("Cookie", as(who));
      expect(get.status, `GET ${who} ${pid}/${eid}`).toBe(404);
    }
    for (const env of [envA1Id, envA2Id, envBId]) {
      expect(await configRowCount(env)).toBe(0);
    }
  });

  it("PUT config: archived product -> 409 and existing row unchanged; GET stays readable", async () => {
    const first = await api()
      .put(cfgUrl(prodA3Id, envA3Id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPut({ enabled: false }))
      .expect(200);
    await pool.query("UPDATE support_products SET status = 'archived' WHERE id = $1", [prodA3Id]);

    const res = await api()
      .put(cfgUrl(prodA3Id, envA3Id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPut({ enabled: true, provider_project_ref: "9999" }))
      .expect(409);
    expect(res.body.message).toBe("support_product_archived");

    const get = await api().get(cfgUrl(prodA3Id, envA3Id)).set("Cookie", as("viewer_a")).expect(200);
    expect(get.body.id).toBe(first.body.id);
    expect(get.body.enabled).toBe(false);
    expect(get.body.provider_project_ref).toBe(PROJECT_ID);
    expect(await configRowCount(envA3Id)).toBe(1);
  });

  // ---------------------------------------------------------------- POST evidence-links

  it("POST evidence-links: valid config is saved, then malformed sentry_event_id in ticket evidence is rejected without fetch", async () => {
    await api()
      .put(cfgUrl(prodA1Id, envA1Id))
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send(validPut())
      .expect(200);

    const ticketId = await createTicket("Malformed event id ticket", { sentry_event_id: EVENT_ID });
    const malformed: unknown[] = [
      "../../../etc/passwd",
      `${EVENT_ID.slice(0, 29)}%2F`,
      "..%2F..%2Fapi%2F0%2Forganizations",
      `${EVENT_ID.slice(0, 16)}/../${EVENT_ID.slice(0, 12)}`,
      "z".repeat(32),
      `${EVENT_ID}a`,
      EVENT_ID.slice(0, 31),
      `{${EVENT_ID_UUID}}`,
      ` ${EVENT_ID}`,
      `${EVENT_ID}\n`,
      `${EVENT_ID}?x=1`,
      "",
      123,
      null,
      [EVENT_ID],
      { id: EVENT_ID },
    ];
    for (const v of malformed) {
      await setTicketEvidenceRaw(ticketId, v);
      const res = await postLink(ticketId);
      expect(res.status, `event_id=${JSON.stringify(v)}`).toBe(422);
      expect(res.body.message).toBe("invalid_sentry_event_id");
      expect(JSON.stringify(res.body)).not.toContain("etc/passwd");
    }
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(await linkRows(ticketId)).toHaveLength(0);

    const audits = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE action = 'support_ticket.evidence_fetch_failed' AND target_id = $1`,
      [ticketId],
    );
    expect(audits.rows).toHaveLength(malformed.length);
    for (const a of audits.rows) {
      expect(a.metadata.error_code).toBe("missing_or_invalid_sentry_event_id");
      expect(a.metadata.external_ref_id).toBeNull();
    }
  });

  it("POST evidence-links: body tampering (posthog, extra event id, external_ref_id) and non-JSON rejected without fetch", async () => {
    const ticketId = await createTicket("Body tampering ticket", { sentry_event_id: EVENT_ID });
    const bodies: Array<[unknown, number]> = [
      [{ provider: "posthog" }, 422],
      [{ provider: "sentry", sentry_event_id: "0".repeat(32) }, 422],
      [{ provider: "sentry", external_ref_id: "0".repeat(32) }, 422],
      [{ provider: "sentry", api_base_url: "https://169.254.169.254" }, 422],
      [{ provider: "sentry", org_id: orgAId }, 422],
      [{}, 422],
      [[{ provider: "sentry" }], 422],
    ];
    for (const [body, status] of bodies) {
      const res = await postLink(ticketId, body);
      expect(res.status, JSON.stringify(body)).toBe(status);
    }
    const txt = await api()
      .post(linksUrl(prodA1Id, ticketId))
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .set("Content-Type", "text/plain")
      .send("provider=sentry");
    expect(txt.status).toBe(415);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(await linkRows(ticketId)).toHaveLength(0);
  });

  it("POST evidence-links: uppercase/UUID forms normalize to one idempotent row; repeated POST keeps a single row", async () => {
    const ticketId = await createTicket("Idempotency ticket", { sentry_event_id: EVENT_ID });
    const urls: string[] = [];
    fetchHandler = async (url) => {
      urls.push(url);
      return jsonResponse(sentryEvent());
    };

    const first = await postLink(ticketId).expect(201);
    expect(first.body.fetch_status).toBe("linked");
    for (const form of [EVENT_ID.toUpperCase(), EVENT_ID_UUID, EVENT_ID_UUID.toLowerCase()]) {
      await setTicketEvidenceRaw(ticketId, form);
      const res = await postLink(ticketId).expect(200);
      expect(res.body.id).toBe(first.body.id);
      expect(res.body.external_ref_id).toBe(EVENT_ID);
    }
    // Concurrent POSTs on the same ticket/event must not create duplicates or 500.
    const concurrent = await Promise.all([1, 2, 3, 4].map(() => postLink(ticketId)));
    for (const r of concurrent) expect(r.status).toBe(200);

    const rows = await linkRows(ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.external_ref_id).toBe(EVENT_ID);
    expect(urls.length).toBe(8);
    for (const u of urls) {
      expect(u).toBe(
        `https://sentry.io/api/0/projects/acme-abuse/${PROJECT_ID}/events/${EVENT_ID}/`,
      );
    }
  });

  it("POST evidence-links: projectID/environment mismatch variants -> scope_mismatch with nothing stored", async () => {
    const ticketId = await createTicket("Scope mismatch ticket", { sentry_event_id: EVENT_ID });
    // Seed a linked row first so we can see mismatch clears previously stored evidence.
    fetchHandler = async () => jsonResponse(sentryEvent({ title: `Old ${TITLE_MARKER}` }));
    await postLink(ticketId).expect(201);

    const variants: Array<[string, Record<string, unknown>]> = [
      ["leading zero projectID", { projectID: `0${PROJECT_ID}` }],
      ["trailing space projectID", { projectID: `${PROJECT_ID} ` }],
      ["other project", { projectID: "4243" }],
      ["env case", { tags: [{ key: "environment", value: "Staging" }] }],
      ["env other", { tags: [{ key: "environment", value: "production" }] }],
      [
        "env duplicated",
        {
          tags: [
            { key: "environment", value: "staging" },
            { key: "environment", value: "production" },
          ],
        },
      ],
      ["env null", { tags: [{ key: "environment", value: null }] }],
      ["env missing", { tags: [{ key: "release", value: "1.0.0" }] }],
      ["env key case", { tags: [{ key: "Environment", value: "staging" }] }],
    ];
    for (const [label, overrides] of variants) {
      fetchHandler = async () =>
        jsonResponse(
          sentryEvent({ title: `${TITLE_MARKER} ${FAKE_EMAIL}`, ...overrides }),
        );
      const res = await postLink(ticketId).expect(200);
      expect(res.body.fetch_status, label).toBe("scope_mismatch");
      expect(res.body.last_error_code, label).toBe("scope_mismatch");
      expect(res.body.summary_redacted, label).toBeNull();
      expect(res.body.metadata_redacted, label).toBeNull();
      expect(res.body.external_url, label).toBeNull();
      const rows = await linkRows(ticketId);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(TITLE_MARKER);
      expect(JSON.stringify(rows)).not.toContain(FAKE_EMAIL);
    }

    // projectID as a JSON number fails the strict response schema -> failed/invalid_response.
    fetchHandler = async () => jsonResponse(sentryEvent({ projectID: Number(PROJECT_ID) }));
    const numeric = await postLink(ticketId).expect(200);
    expect(numeric.body.fetch_status).toBe("failed");
    expect(numeric.body.last_error_code).toBe("invalid_response");
    expect(numeric.body.summary_redacted).toBeNull();
  });

  it("POST evidence-links: hostile upstream payloads are redacted, truncated or rejected; no null bytes stored", async () => {
    const ticketId = await createTicket("Hostile payload ticket", { sentry_event_id: EVENT_ID });

    // 1) Long title (under the 10k schema cap) with PII -> truncated to max, PII redacted.
    const longTitle = `${FAKE_EMAIL} ${FAKE_PHONE} ${FAKE_CCCD} ${FAKE_GH_TOKEN} ${FAKE_JWT} https://user:pw123456@example.com/x ${"A".repeat(9_000)}`;
    fetchHandler = async () => jsonResponse(sentryEvent({ title: longTitle }));
    const long = await postLink(ticketId).expect(201);
    expect(long.body.fetch_status).toBe("linked");
    expect(long.body.summary_redacted.length).toBeLessThanOrEqual(SUPPORT_EVIDENCE_SUMMARY_MAX_CHARS);
    for (const pii of [FAKE_EMAIL, FAKE_PHONE, FAKE_CCCD, FAKE_GH_TOKEN, FAKE_JWT, "pw123456"]) {
      expect(long.body.summary_redacted).not.toContain(pii);
    }

    // 2) Title above the schema cap, null bytes in title/platform/tag, too many tags, non-string tag
    //    -> failed/invalid_response and previously stored summary/metadata are cleared.
    const rejected: Array<[string, Record<string, unknown>]> = [
      ["title > 10k", { title: "B".repeat(10_001) }],
      ["null byte title", { title: `ok\u0000${TITLE_MARKER}` }],
      ["null byte platform", { platform: "js\u0000" }],
      ["null byte tag", { tags: [{ key: "environment", value: "staging\u0000" }] }],
      ["201 tags", { tags: Array.from({ length: 201 }, (_, i) => ({ key: `k${i}`, value: "v" })) }],
      ["object tag value", { tags: [{ key: "environment", value: { nested: "staging" } }] }],
      ["huge projectID", { projectID: "9".repeat(65) }],
    ];
    for (const [label, overrides] of rejected) {
      fetchHandler = async () => jsonResponse(sentryEvent(overrides));
      const res = await postLink(ticketId).expect(200);
      expect(res.body.fetch_status, label).toBe("failed");
      expect(res.body.last_error_code, label).toBe("invalid_response");
      expect(res.body.summary_redacted, label).toBeNull();
      expect(res.body.metadata_redacted, label).toBeNull();
    }

    // 3) Deeply nested / extra fields (stacktrace, user, contexts) are stripped; metadata keeps 6 keys.
    let deep: Record<string, unknown> = { leaf: FAKE_EMAIL };
    for (let i = 0; i < 60; i++) deep = { [`l${i}`]: deep };
    fetchHandler = async () =>
      jsonResponse(
        sentryEvent({
          title: `<script>alert('${TITLE_MARKER}')</script><img src=x onerror=alert(1)>`,
          platform: "<svg/onload=alert(1)>",
          groupID: FAKE_EMAIL,
          dateCreated: `Bearer ${FAKE_GH_TOKEN}`,
          contexts: deep,
          user: { email: FAKE_EMAIL, ip_address: "10.0.0.1" },
          entries: [{ type: "exception", data: { values: [{ stacktrace: "secret_internal.ts" }] } }],
          metadata: deep,
        }),
      );
    const hostile = await postLink(ticketId).expect(200);
    expect(hostile.body.fetch_status).toBe("linked");
    const meta = hostile.body.metadata_redacted as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(
      ["dateCreated", "environment", "eventID", "groupID", "platform", "projectID"].sort(),
    );
    const metaStr = JSON.stringify(meta);
    expect(metaStr).not.toContain(FAKE_EMAIL);
    expect(metaStr).not.toContain(FAKE_GH_TOKEN);
    expect(metaStr).not.toContain("secret_internal.ts");
    expect(metaStr).not.toContain("10.0.0.1");
    // groupID that is not [A-Za-z0-9_-] never builds an external URL.
    expect(hostile.body.external_url).toBeNull();
    // HTML is kept as inert text inside JSON (UI renders as text); response is JSON, not HTML.
    expect(hostile.headers["content-type"]).toMatch(/application\/json/);
    expect(typeof hostile.body.summary_redacted).toBe("string");

    const rows = await linkRows(ticketId);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("\\u0000");
    for (const row of rows) {
      expect(row.summary_redacted ?? "").not.toContain("\u0000");
      expect(JSON.stringify(row.metadata_redacted ?? {})).not.toContain("\\u0000");
    }
  });

  it("POST evidence-links: upstream 3xx and fetch redirect errors are blocked and clear a previously linked row", async () => {
    const ticketId = await createTicket("Redirect ticket", { sentry_event_id: EVENT_ID });
    fetchHandler = async () => jsonResponse(sentryEvent({ title: `Linked ${TITLE_MARKER}` }));
    await postLink(ticketId).expect(201);

    const inits: Array<RequestInit | undefined> = [];
    for (const status of [301, 302, 303, 307, 308]) {
      fetchHandler = async (_url, init) => {
        inits.push(init);
        return new Response(JSON.stringify(sentryEvent()), {
          status,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      };
      fetchSpy.mockClear();
      const res = await postLink(ticketId).expect(200);
      expect(res.body.fetch_status, String(status)).toBe("failed");
      expect(res.body.last_error_code, String(status)).toBe("redirect_blocked");
      expect(res.body.summary_redacted).toBeNull();
      expect(res.body.metadata_redacted).toBeNull();
      expect(res.body.external_url).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/^https:\/\/sentry\.io\//);
    }
    for (const init of inits) expect(init?.redirect).toBe("error");

    // undici-style failure when redirect: "error" trips.
    fetchHandler = async () => {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    };
    const thrown = await postLink(ticketId).expect(200);
    expect(thrown.body.fetch_status).toBe("failed");
    expect(thrown.body.last_error_code).toBe("redirect_blocked");

    const rows = await linkRows(ticketId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.fetch_status).not.toBe("linked");
    expect(JSON.stringify(rows)).not.toContain(TITLE_MARKER);
  });

  it("audit rows for config + evidence actions contain only IDs and codes (no URL, token, summary, PII)", async () => {
    const r = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_events
        WHERE org_id = $1
          AND action IN ('support_connector.configured', 'support_ticket.evidence_linked',
                         'support_ticket.evidence_fetch_failed', 'security.secret_like_rejected')`,
      [orgAId],
    );
    expect(r.rows.length).toBeGreaterThan(20);
    const allowedKeys = new Set([
      "org_id",
      "product_id",
      "product_env_id",
      "ticket_id",
      "evidence_link_id",
      "connector_config_id",
      "provider",
      "external_ref_id",
      "actor_github_user_id",
      "outcome",
      "error_code",
      "enabled",
      "field",
    ]);
    const dump = JSON.stringify(r.rows);
    for (const forbidden of [
      "sentry.io",
      "http",
      FAKE_SENTRY_TOKEN,
      FAKE_SENTRY_REF,
      "Bearer",
      TITLE_MARKER,
      FAKE_EMAIL,
      FAKE_PHONE,
      FAKE_CCCD,
      FAKE_GH_TOKEN,
      "<script",
      "etc/passwd",
      "acme-abuse",
    ]) {
      expect(dump, forbidden).not.toContain(forbidden);
    }
    for (const row of r.rows) {
      for (const k of Object.keys(row.metadata)) {
        expect(allowedKeys.has(k), `${row.action}.${k}`).toBe(true);
      }
      const ref = row.metadata.external_ref_id;
      if (ref !== null && ref !== undefined) expect(ref).toMatch(/^[0-9a-f]{32}$/);
    }
  });
});
