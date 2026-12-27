import { grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { type INestApplication, Logger } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import {
  resolveGeminiProviderAccountSecret,
  resolveProviderAccountSecret,
} from "../../src/providers/provider-secret-resolver";
import {
  ABUSE_ORIGIN,
  assertNoInfoLeak,
  createAbuseTestPool,
  ensureFakeAbuseUser,
  noopGithubClient,
  sessionCookieHeader,
} from "../abuse-helpers";
import { testConfig } from "../helpers";

/**
 * P10-01D: Abuse & security regression tests for provider account secret and usage-mode endpoints (SEC-3, GEM-3, GEM-5):
 * - PUT /provider-accounts/:id/secret
 * - DELETE /provider-accounts/:id/secret
 * - PUT /provider-accounts/:id/usage-mode
 */
const PAYLOAD_MAX_MS = 2000;
const EVIL_ORIGIN = "https://evil.example.com";

// Construct fake key prefix at runtime (no secret-like literals in repo history).
const ABUSE_KEY_PREFIX = ["sk", "test", "ABUSE", "0000"].join("-");
const makeAbuseKey = (tag: string, padLen = 16): string => `${ABUSE_KEY_PREFIX}-${tag}-${"z".repeat(padLen)}`;

let pool: Pool;
let app: INestApplication;
let kekDir: string;
let orgAId = "";
const adminGhId = 900000091;

const api = () => request(app.getHttpServer());

async function createSteppedUpSession(
  githubUserId: number,
  orgId: string,
  opts?: { withStepUp?: boolean },
): Promise<{ token: string; credentialDbId: string | null }> {
  const token = randomBytes(32).toString("base64url");
  let credentialDbId: string | null = null;
  if (opts?.withStepUp !== false) {
    const credRes = await pool.query<{ id: string }>(
      `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
       SELECT id, $2, 'abuse-p10-01d-passkey', '\\x01020304'::bytea, 1
         FROM users WHERE github_user_id = $1
       RETURNING id`,
      [githubUserId, `p10-01d-cred-${githubUserId}-${randomBytes(8).toString("hex")}`],
    );
    credentialDbId = credRes.rows[0]!.id;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
     SELECT id,
            $2,
            now() + interval '1 hour',
            $3,
            CASE WHEN $4::uuid IS NOT NULL THEN now() ELSE NULL END,
            $4::uuid
       FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), orgId, credentialDbId],
  );
  return { token, credentialDbId };
}

async function insertProviderAccount(
  orgId: string,
  slug: string,
  opts?: { provider?: "anthropic" | "google" | "openai"; usageMode?: "api" | "assisted" },
): Promise<string> {
  const provider = opts?.provider ?? "anthropic";
  const usageMode = opts?.usageMode ?? (provider === "anthropic" ? "api" : "assisted");
  const res = await pool.query<{ id: string }>(
    `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status)
     VALUES ($1, $2, $3, $4, $5, 'approved')
     RETURNING id`,
    [orgId, slug, `Test Account ${slug}`, provider, usageMode],
  );
  return res.rows[0]!.id;
}

async function getMaxAuditId(): Promise<number> {
  const res = await pool.query<{ max_id: string }>("SELECT COALESCE(MAX(id), 0)::text AS max_id FROM audit_events");
  return Number(res.rows[0]!.max_id);
}

beforeAll(async () => {
  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await ensureFakeAbuseUser(pool, adminGhId, `test-user-${adminGhId}`);
  await grantRole(pool, adminGhId, "org-test-a", "org_admin");
  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;

  kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-p10-01d-kek-"));
  fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });

  app = await createApp({
    config: testConfig({
      providerSecretKek: { dir: kekDir, currentVersion: 1 },
      webauthn: {
        enabled: true,
        rpId: "cc.example.com",
        rpName: "Control Center Abuse Test",
        origins: [ABUSE_ORIGIN],
      },
    }),
    pool,
    githubClient: noopGithubClient,
  });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  if (kekDir) {
    fs.rmSync(kekDir, { recursive: true, force: true });
  }
});

describe("P10-01D Group 1 & 2: Payload abuse & zero secret leakage", () => {
  it(`rejects oversized keys (1 MiB, 100 KiB, 90 KiB) with 413 or 422 within ${PAYLOAD_MAX_MS}ms and never leaks key in error/audit/logs`, async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-payload-size");
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const maxAuditBefore = await getMaxAuditId();

    const capturedLogs: string[] = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const errSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      capturedLogs.push(String(chunk));
      return true;
    }) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      capturedLogs.push(String(chunk));
      return true;
    }) as never);

    try {
      const sizes = [
        { label: "1 MiB", key: makeAbuseKey("1mb", 1024 * 1024), expected: [413] },
        { label: "100 KiB", key: makeAbuseKey("100k", 100 * 1024), expected: [413] },
        { label: "90 KiB", key: makeAbuseKey("90k", 90 * 1024), expected: [422] },
      ];

      for (const s of sizes) {
        const start = Date.now();
        const res = await api()
          .put(`/provider-accounts/${acctId}/secret`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .send({ apiKey: s.key });
        expect(Date.now() - start, s.label).toBeLessThan(PAYLOAD_MAX_MS);
        expect(s.expected, `${s.label} got ${res.status}`).toContain(res.status);
        expect(res.status).toBeLessThan(500);
        assertNoInfoLeak(res, [ABUSE_KEY_PREFIX, s.key.slice(0, 64)]);
      }

      const newAudits = await pool.query<{ action: string; metadata: unknown }>(
        "SELECT action, metadata FROM audit_events WHERE id > $1",
        [maxAuditBefore],
      );
      expect(JSON.stringify(newAudits.rows)).not.toContain(ABUSE_KEY_PREFIX);
      expect(capturedLogs.join("\n")).not.toContain(ABUSE_KEY_PREFIX);

      const secretCount = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM provider_secrets WHERE provider_account_id = $1",
        [acctId],
      );
      expect(Number(secretCount.rows[0]!.count)).toBe(0);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  it("rejects null bytes, control chars, whitespace-only, non-JSON bodies, and non-string apiKey/usageMode with 4xx without leaking", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-payload-bad", { provider: "google", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const maxAuditBefore = await getMaxAuditId();

    const capturedLogs: string[] = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const errSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((m: unknown) => {
      capturedLogs.push(String(m));
    });
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      capturedLogs.push(String(chunk));
      return true;
    }) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      capturedLogs.push(String(chunk));
      return true;
    }) as never);

    try {
      const badStrings = [
        { label: "null byte", value: `${ABUSE_KEY_PREFIX}-null\u0000tail-1234567890` },
        { label: "newline", value: `${ABUSE_KEY_PREFIX}-lf\ntail-1234567890` },
        { label: "carriage return", value: `${ABUSE_KEY_PREFIX}-cr\rtail-1234567890` },
        { label: "tab", value: `${ABUSE_KEY_PREFIX}-tab\ttail-1234567890` },
        { label: "SOH control char", value: `${ABUSE_KEY_PREFIX}-soh\x01tail-1234567890` },
        { label: "ESC control char", value: `${ABUSE_KEY_PREFIX}-esc\x1btail-1234567890` },
        { label: "DEL control char", value: `${ABUSE_KEY_PREFIX}-del\x7ftail-1234567890` },
        { label: "spaces only", value: " ".repeat(24) },
        { label: "mixed whitespace only", value: "\t \n \r ".repeat(4) },
        { label: "empty string", value: "" },
        { label: "leading/trailing space", value: ` ${makeAbuseKey("space")} ` },
        { label: "non-ASCII unicode", value: `${makeAbuseKey("uni")}é` },
      ];

      for (const c of badStrings) {
        const res = await api()
          .put(`/provider-accounts/${acctId}/secret`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .send({ apiKey: c.value });
        expect(res.status, c.label).toBeGreaterThanOrEqual(400);
        expect(res.status, c.label).toBeLessThan(500);
        assertNoInfoLeak(res, [ABUSE_KEY_PREFIX, c.value].filter((s) => s.length >= 6));
      }

      // Wrong JSON types for apiKey
      const wrongTypePayloads: Array<{ label: string; body: unknown; leakMarker?: string }> = [
        { label: "apiKey is number", body: { apiKey: 1234567890123456 } },
        { label: "apiKey is array", body: { apiKey: [makeAbuseKey("arr")] }, leakMarker: makeAbuseKey("arr") },
        { label: "apiKey is object", body: { apiKey: { value: makeAbuseKey("obj") } }, leakMarker: makeAbuseKey("obj") },
        { label: "apiKey is boolean", body: { apiKey: true } },
        { label: "apiKey is null", body: { apiKey: null } },
        { label: "top-level array", body: [makeAbuseKey("toparr")], leakMarker: makeAbuseKey("toparr") },
      ];

      for (const p of wrongTypePayloads) {
        const res = await api()
          .put(`/provider-accounts/${acctId}/secret`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .send(p.body as object);
        expect(res.status, p.label).toBeGreaterThanOrEqual(400);
        expect(res.status, p.label).toBeLessThan(500);
        assertNoInfoLeak(res, p.leakMarker ? [ABUSE_KEY_PREFIX, p.leakMarker] : [ABUSE_KEY_PREFIX]);
      }

      // Non-JSON Content-Type & malformed JSON for secret and usage-mode
      const rawPayloads: Array<{ label: string; url: string; contentType: string; raw: string }> = [
        {
          label: "secret text/plain",
          url: `/provider-accounts/${acctId}/secret`,
          contentType: "text/plain",
          raw: makeAbuseKey("txt"),
        },
        {
          label: "secret application/xml",
          url: `/provider-accounts/${acctId}/secret`,
          contentType: "application/xml",
          raw: `<apiKey>${makeAbuseKey("xml")}</apiKey>`,
        },
        {
          label: "secret malformed JSON",
          url: `/provider-accounts/${acctId}/secret`,
          contentType: "application/json",
          raw: `{"apiKey":"${makeAbuseKey("badjson")}`,
        },
        {
          label: "secret JSON primitive string",
          url: `/provider-accounts/${acctId}/secret`,
          contentType: "application/json",
          raw: JSON.stringify(makeAbuseKey("prim")),
        },
        {
          label: "usage-mode text/plain",
          url: `/provider-accounts/${acctId}/usage-mode`,
          contentType: "text/plain",
          raw: "usageMode=assisted",
        },
        {
          label: "usage-mode malformed JSON",
          url: `/provider-accounts/${acctId}/usage-mode`,
          contentType: "application/json",
          raw: '{"usageMode":"assisted"',
        },
      ];

      for (const r of rawPayloads) {
        const res = await api()
          .put(r.url)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .set("Content-Type", r.contentType)
          .send(r.raw);
        expect(res.status, r.label).toBeGreaterThanOrEqual(400);
        expect(res.status, r.label).toBeLessThan(500);
        assertNoInfoLeak(res, [ABUSE_KEY_PREFIX]);
      }

      // Wrong JSON types for usageMode
      for (const badBody of [{ usageMode: 123 }, { usageMode: ["api"] }, { usageMode: { mode: "api" } }]) {
        const res = await api()
          .put(`/provider-accounts/${acctId}/usage-mode`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .send(badBody);
        expect(res.status).toBe(422);
        assertNoInfoLeak(res, [ABUSE_KEY_PREFIX]);
      }

      const newAudits = await pool.query<{ action: string; metadata: unknown }>(
        "SELECT action, metadata FROM audit_events WHERE id > $1",
        [maxAuditBefore],
      );
      expect(JSON.stringify(newAudits.rows)).not.toContain(ABUSE_KEY_PREFIX);
      expect(capturedLogs.join("\n")).not.toContain(ABUSE_KEY_PREFIX);

      const secretCount = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM provider_secrets WHERE provider_account_id = $1",
        [acctId],
      );
      expect(Number(secretCount.rows[0]!.count)).toBe(0);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  // Finding F-05 (fixed by F05-JSON-ONLY): global jsonOnlyContentTypeMiddleware rejects non-JSON bodies with 415
  // before Express body parsers (express.urlencoded() only applies to explicit allowlisted form routes like /auth/active-org).
  it("rejects application/x-www-form-urlencoded body on PUT secret and PUT usage-mode with 415 (F-05)", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-payload-form", { provider: "google", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);

    const secretRes = await api()
      .put(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(token))
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send(`apiKey=${makeAbuseKey("form")}`);
    expect(secretRes.status).toBe(415);
    expect(secretRes.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    assertNoInfoLeak(secretRes, [ABUSE_KEY_PREFIX]);

    const umRes = await api()
      .put(`/provider-accounts/${acctId}/usage-mode`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(token))
      .set("Content-Type", "application/x-www-form-urlencoded")
      .send("usageMode=assisted");
    expect(umRes.status).toBe(415);
    expect(umRes.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
  });

  it("enforces 415 for text/plain and multipart/form-data on write routes while preserving allowlisted /auth/active-org form and bodyless POST /auth/logout", async () => {
    const { token } = await createSteppedUpSession(adminGhId, orgAId);

    for (const contentType of ["text/plain", "multipart/form-data; boundary=----AbuseBoundary"]) {
      const postProject = await api()
        .post("/projects")
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .set("Content-Type", contentType)
        .send("slug=non-json&name=NonJson");
      expect(postProject.status, `POST /projects ${contentType}`).toBe(415);
      expect(postProject.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });

      const postProvider = await api()
        .post("/provider-accounts")
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .set("Content-Type", contentType)
        .send("slug=non-json&name=NonJson&provider=anthropic");
      expect(postProvider.status, `POST /provider-accounts ${contentType}`).toBe(415);
      expect(postProvider.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    }

    // application/json with charset parameter continues to work
    const jsonCharsetRes = await api()
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(token))
      .set("Content-Type", "application/json; charset=utf-8")
      .send(JSON.stringify({ slug: "f05-json-charset", name: "F05 JSON Charset" }));
    expect(jsonCharsetRes.status).toBe(201);

    // Explicit allowlist: POST /auth/active-org still accepts application/x-www-form-urlencoded
    const formSwitch = await api()
      .post("/auth/active-org")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(token))
      .type("form")
      .send({ orgSlug: "org-test-a" });
    expect(formSwitch.status).toBe(303);
    expect(formSwitch.headers.location).toBe("/");

    // Bodyless POST /auth/logout is unaffected (even when browser sends form Content-Type with Content-Length: 0)
    const { token: logoutToken } = await createSteppedUpSession(adminGhId, orgAId, { withStepUp: false });
    const logoutRes = await api()
      .post("/auth/logout")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(logoutToken))
      .set("Content-Type", "application/x-www-form-urlencoded")
      .set("Content-Length", "0");
    expect(logoutRes.status).toBe(303);
    expect(logoutRes.headers.location).toBe("/login");
  });
});

describe("P10-01D Group 3: Concurrency (PUT/PUT, PUT/DELETE, usage-mode)", () => {
  it("handles 5 parallel PUT secret calls cleanly: all 2xx/409, single active DB secret, matching keyHint & decryptable", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-conc-5put", { provider: "anthropic", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const keys = ["k001", "k002", "k003", "k004", "k005"].map((tag) => makeAbuseKey(`conc5-${tag}`, 8) + tag);
    const expectedHints = new Set(keys.map((k) => k.slice(-4)));

    const responses = await Promise.all(
      keys.map((apiKey) =>
        api()
          .put(`/provider-accounts/${acctId}/secret`)
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", sessionCookieHeader(token))
          .send({ apiKey }),
      ),
    );

    for (const res of responses) {
      expect((res.status >= 200 && res.status < 300) || res.status === 409, `got status ${res.status}`).toBe(true);
      assertNoInfoLeak(res, keys);
    }

    const secrets = await pool.query<{ id: string; key_hint: string }>(
      "SELECT id, key_hint FROM provider_secrets WHERE provider_account_id = $1",
      [acctId],
    );
    expect(secrets.rows).toHaveLength(1);
    const activeSecret = secrets.rows[0]!;
    expect(expectedHints.has(activeSecret.key_hint)).toBe(true);

    const acctRow = await pool.query<{ secret_ref: string | null }>(
      "SELECT secret_ref FROM provider_accounts WHERE id = $1",
      [acctId],
    );
    expect(acctRow.rows[0]!.secret_ref).toBe(`db:${activeSecret.id}`);

    const getRes = await api()
      .get("/provider-accounts/abuse-conc-5put")
      .set("Cookie", sessionCookieHeader(token))
      .expect(200);
    expect(getRes.body).toMatchObject({
      secretRefStatus: "configured",
      keyHint: activeSecret.key_hint,
    });

    const resolved = await resolveProviderAccountSecret(pool, orgAId, acctId, {
      kekConfig: { dir: kekDir, currentVersion: 1 },
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(keys).toContain(resolved.apiKey);
      expect(resolved.apiKey.slice(-4)).toBe(activeSecret.key_hint);
    }
  });

  it("handles parallel PUT and DELETE secret calls cleanly: no 500, consistent final DB state, zero orphan rows", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-conc-put-del", { provider: "google", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const keys = ["pd01", "pd02", "pd03"].map((tag) => makeAbuseKey(`concpd-${tag}`, 8) + tag);

    const ops = [
      api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ apiKey: keys[0]! }),
      api()
        .delete(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token)),
      api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ apiKey: keys[1]! }),
      api()
        .delete(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token)),
      api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ apiKey: keys[2]! }),
    ];

    const responses = await Promise.all(ops);
    for (const res of responses) {
      expect(res.status).toBeLessThan(500);
      expect((res.status >= 200 && res.status < 300) || res.status === 409).toBe(true);
      assertNoInfoLeak(res, keys);
    }

    const secrets = await pool.query<{ id: string; key_hint: string }>(
      "SELECT id, key_hint FROM provider_secrets WHERE provider_account_id = $1",
      [acctId],
    );
    const acct = (
      await pool.query<{ secret_ref: string | null }>(
        "SELECT secret_ref FROM provider_accounts WHERE id = $1",
        [acctId],
      )
    ).rows[0]!;
    const getRes = await api()
      .get("/provider-accounts/abuse-conc-put-del")
      .set("Cookie", sessionCookieHeader(token))
      .expect(200);

    if (secrets.rows.length === 1) {
      const s = secrets.rows[0]!;
      expect(acct.secret_ref).toBe(`db:${s.id}`);
      expect(getRes.body).toMatchObject({ secretRefStatus: "configured", keyHint: s.key_hint });
      const resolved = await resolveGeminiProviderAccountSecret(pool, orgAId, acctId, {
        kekConfig: { dir: kekDir, currentVersion: 1 },
      });
      expect(resolved.ok).toBe(true);
    } else {
      expect(secrets.rows).toHaveLength(0);
      expect(acct.secret_ref).toBeNull();
      expect(getRes.body).toMatchObject({ secretRefStatus: "missing", keyHint: null });
    }

    // No orphan rows in provider_secrets across the entire DB
    const orphans = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM provider_secrets ps
         LEFT JOIN provider_accounts pa ON pa.id = ps.provider_account_id
        WHERE pa.id IS NULL OR pa.secret_ref IS DISTINCT FROM ('db:' || ps.id)`,
    );
    expect(Number(orphans.rows[0]!.count)).toBe(0);
  });

  it("handles 2 parallel PUT usage-mode calls (api, assisted) without 500 and keeps audit count aligned with transitions", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-conc-um", { provider: "google", usageMode: "assisted" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const maxAuditBefore = await getMaxAuditId();

    const [resApi, resAssisted] = await Promise.all([
      api()
        .put(`/provider-accounts/${acctId}/usage-mode`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ usageMode: "api" }),
      api()
        .put(`/provider-accounts/${acctId}/usage-mode`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ usageMode: "assisted" }),
    ]);

    expect(resApi.status).toBe(200);
    expect(resAssisted.status).toBe(200);
    assertNoInfoLeak(resApi);
    assertNoInfoLeak(resAssisted);

    const finalMode = (
      await pool.query<{ usage_mode: string }>("SELECT usage_mode FROM provider_accounts WHERE id = $1", [acctId])
    ).rows[0]!.usage_mode;
    expect(["api", "assisted"]).toContain(finalMode);

    const audits = await pool.query<{ metadata: { from: string; to: string } }>(
      `SELECT metadata
         FROM audit_events
        WHERE id > $1 AND target_id = $2 AND action = 'provider.usage_mode_set'
        ORDER BY id`,
      [maxAuditBefore, acctId],
    );

    // Account started in 'assisted':
    // - If 'api' acquired lock first then 'assisted': 2 transitions (assisted -> api -> assisted), finalMode = 'assisted'.
    // - If 'assisted' acquired lock first (no-op, no audit by GEM-5 design) then 'api': 1 transition (assisted -> api), finalMode = 'api'.
    const expectedAuditCount = finalMode === "assisted" ? 2 : 1;
    expect(audits.rows).toHaveLength(expectedAuditCount);
    expect(audits.rows[audits.rows.length - 1]!.metadata.to).toBe(finalMode);
  });
});

describe("P10-01D Group 4: CSRF, passkey revocation & logged-out sessions", () => {
  it("rejects PUT/DELETE secret and PUT usage-mode when Origin header (CSRF protection) is missing, wrong, or spoofed via Referer", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-csrf-acct", { provider: "anthropic", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const key = makeAbuseKey("csrf");

    // Seed an existing secret first so DELETE is also meaningful
    await api()
      .put(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(token))
      .send({ apiKey: key })
      .expect(200);

    const badOrigins: Array<{ label: string; origin?: string; referer?: string }> = [
      { label: "missing Origin" },
      { label: "evil Origin", origin: EVIL_ORIGIN },
      { label: "missing Origin with spoofed Referer", referer: `${ABUSE_ORIGIN}/provider-accounts` },
      { label: "null Origin", origin: "null" },
    ];

    for (const c of badOrigins) {
      const putSecret = api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Cookie", sessionCookieHeader(token))
        .send({ apiKey: makeAbuseKey("csrf-new") });
      if (c.origin !== undefined) putSecret.set("Origin", c.origin);
      if (c.referer !== undefined) putSecret.set("Referer", c.referer);
      const r1 = await putSecret;
      expect(r1.status, `PUT secret (${c.label})`).toBe(403);
      assertNoInfoLeak(r1, [ABUSE_KEY_PREFIX]);

      const delSecret = api().delete(`/provider-accounts/${acctId}/secret`).set("Cookie", sessionCookieHeader(token));
      if (c.origin !== undefined) delSecret.set("Origin", c.origin);
      if (c.referer !== undefined) delSecret.set("Referer", c.referer);
      const r2 = await delSecret;
      expect(r2.status, `DELETE secret (${c.label})`).toBe(403);
      assertNoInfoLeak(r2);

      const putUm = api()
        .put(`/provider-accounts/${acctId}/usage-mode`)
        .set("Cookie", sessionCookieHeader(token))
        .send({ usageMode: "assisted" });
      if (c.origin !== undefined) putUm.set("Origin", c.origin);
      if (c.referer !== undefined) putUm.set("Referer", c.referer);
      const r3 = await putUm;
      expect(r3.status, `PUT usage-mode (${c.label})`).toBe(403);
      assertNoInfoLeak(r3);
    }

    // Secret & usageMode remained untouched
    const resolved = await resolveProviderAccountSecret(pool, orgAId, acctId, {
      kekConfig: { dir: kekDir, currentVersion: 1 },
    });
    expect(resolved).toEqual({ ok: true, apiKey: key, providerAccountId: acctId });
    const modeRow = await pool.query<{ usage_mode: string }>(
      "SELECT usage_mode FROM provider_accounts WHERE id = $1",
      [acctId],
    );
    expect(modeRow.rows[0]!.usage_mode).toBe("api");
  });

  it("invalidates existing step-up immediately after passkey is revoked via DELETE /auth/passkeys/:id", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-passkey-revoke", { provider: "google", usageMode: "api" });
    const sess1 = await createSteppedUpSession(adminGhId, orgAId, { withStepUp: true });
    const credId = sess1.credentialDbId!;

    // Second session bound to the SAME passkey credential (simulating another active session with step-up)
    const sess2Token = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
       SELECT id, $2, now() + interval '1 hour', $3, now(), $4::uuid
         FROM users WHERE github_user_id = $1`,
      [adminGhId, createHash("sha256").update(sess2Token).digest(), orgAId, credId],
    );

    // Before revocation, step-up works
    const initialKey = makeAbuseKey("pk-before");
    await api()
      .put(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(sess1.token))
      .send({ apiKey: initialKey })
      .expect(200);

    // Revoke passkey via built-in DELETE /auth/passkeys/:id
    await api()
      .delete(`/auth/passkeys/${credId}`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(sess1.token))
      .expect(200);

    // Neither sess1 nor sess2 can use old step-up on any of the 3 endpoints
    for (const [label, tok] of [
      ["revoking session", sess1.token],
      ["sibling session with same passkey", sess2Token],
    ] as const) {
      const rPut = await api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(tok))
        .send({ apiKey: makeAbuseKey("pk-after") });
      expect(rPut.status, `PUT secret (${label})`).toBe(403);
      expect(rPut.body.message).toBe("step_up_required");
      assertNoInfoLeak(rPut, [ABUSE_KEY_PREFIX]);

      const rDel = await api()
        .delete(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(tok));
      expect(rDel.status, `DELETE secret (${label})`).toBe(403);
      expect(rDel.body.message).toBe("step_up_required");
      assertNoInfoLeak(rDel);

      const rUm = await api()
        .put(`/provider-accounts/${acctId}/usage-mode`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(tok))
        .send({ usageMode: "assisted" });
      expect(rUm.status, `PUT usage-mode (${label})`).toBe(403);
      expect(rUm.body.message).toBe("step_up_required");
      assertNoInfoLeak(rUm);
    }

    // Secret from before revocation was not overwritten or cleared
    const resolved = await resolveGeminiProviderAccountSecret(pool, orgAId, acctId, {
      kekConfig: { dir: kekDir, currentVersion: 1 },
    });
    expect(resolved).toEqual({ ok: true, apiKey: initialKey, providerAccountId: acctId });
  });

  it("blocks logged-out session from calling PUT secret, DELETE secret, and PUT usage-mode (401)", async () => {
    const acctId = await insertProviderAccount(orgAId, "abuse-logout-acct", { provider: "anthropic", usageMode: "api" });
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const cookie = sessionCookieHeader(token);

    const initialKey = makeAbuseKey("logout-init");
    await api()
      .put(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", cookie)
      .send({ apiKey: initialKey })
      .expect(200);

    await api()
      .post("/auth/logout")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", cookie)
      .expect(303);

    const rPut = await api()
      .put(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", cookie)
      .send({ apiKey: makeAbuseKey("logout-new") });
    expect(rPut.status).toBe(401);
    assertNoInfoLeak(rPut, [ABUSE_KEY_PREFIX]);

    const rDel = await api()
      .delete(`/provider-accounts/${acctId}/secret`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", cookie);
    expect(rDel.status).toBe(401);
    assertNoInfoLeak(rDel);

    const rUm = await api()
      .put(`/provider-accounts/${acctId}/usage-mode`)
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", cookie)
      .send({ usageMode: "assisted" });
    expect(rUm.status).toBe(401);
    assertNoInfoLeak(rUm);

    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    const resolved = await resolveProviderAccountSecret(pool, orgAId, acctId, {
      kekConfig: { dir: kekDir, currentVersion: 1 },
    });
    expect(resolved).toEqual({ ok: true, apiKey: initialKey, providerAccountId: acctId });
  });
});

describe("P10-01D Group 5: IDOR / invalid or non-existent account IDs", () => {
  it("returns 404 or 422 (never 500) for non-existent, path-traversal, null-byte, negative, and malformed UUID ids", async () => {
    const { token } = await createSteppedUpSession(adminGhId, orgAId);
    const validKey = makeAbuseKey("idor");

    const badIds: Array<{ label: string; rawParam: string }> = [
      { label: "non-existent UUID", rawParam: "00000000-0000-4000-8000-000000000099" },
      { label: "non-existent slug", rawParam: "nonexistent-provider-account" },
      { label: "raw traversal ../", rawParam: "../" },
      { label: "encoded traversal ..%2F..%2Fetc", rawParam: "..%2F..%2Fetc" },
      { label: "null byte %00", rawParam: "%00" },
      { label: "embedded null byte foo%00bar", rawParam: "foo%00bar" },
      { label: "negative integer -1", rawParam: "-1" },
      { label: "negative integer -99999", rawParam: "-99999" },
      { label: "non-hex uuid char", rawParam: "00000000-0000-0000-0000-00000000000g" },
      { label: "overlong uuid", rawParam: "12345678-1234-1234-1234-1234567890123" },
      { label: "short uuid", rawParam: "12345678-1234-1234-1234-12345678901" },
      { label: "SQL injection string", rawParam: encodeURIComponent("' OR 1=1 --") },
    ];

    for (const c of badIds) {
      const putSecret = await api()
        .put(`/provider-accounts/${c.rawParam}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ apiKey: validKey });
      expect([404, 422], `PUT secret (${c.label}) got ${putSecret.status}`).toContain(putSecret.status);
      assertNoInfoLeak(putSecret, [ABUSE_KEY_PREFIX]);

      const delSecret = await api()
        .delete(`/provider-accounts/${c.rawParam}/secret`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token));
      expect([404, 422], `DELETE secret (${c.label}) got ${delSecret.status}`).toContain(delSecret.status);
      assertNoInfoLeak(delSecret);

      const putUm = await api()
        .put(`/provider-accounts/${c.rawParam}/usage-mode`)
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", sessionCookieHeader(token))
        .send({ usageMode: "api" });
      expect([404, 422], `PUT usage-mode (${c.label}) got ${putUm.status}`).toContain(putUm.status);
      assertNoInfoLeak(putUm);
    }
  });
});
