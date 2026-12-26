import { type INestApplication, Logger } from "@nestjs/common";
import { createPool, grantPlatformAdmin, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { EmailMessage, EmailTransport } from "../../src/notifications/email-sender";
import {
  resolveGeminiProviderAccountSecret,
  resolveProviderAccountSecret,
} from "../../src/providers/provider-secret-resolver";
import { testConfig } from "../helpers";

/**
 * SEC-3 integration tests:
 * - Org API: PUT / DELETE /provider-accounts/:id/secret (with @RequirePermission + @RequireRecentStepUp)
 * - Platform API: PUT / DELETE /platform/orgs/:orgSlug/provider-accounts/:id/secret
 * - GET /provider-accounts returns nullable keyHint alongside secretRefStatus
 * - Error mapping (404 cross-org, 422 provider/license/archived/strict, 503 secret_store_unavailable, 403 step_up_required)
 * - No plaintext apiKey in DB, API responses, logs, or audit
 * - Notification behavior: skipped without error when unconfigured; sent (without key) when configured
 */
const ORIGIN = "https://cc.example.com";
const makeTestKey = (tag: string) => ["sk", "ant", "sec3"].join("-") + "-" + tag + "-" + "k".repeat(24);

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

describe("SEC-3: Write-only provider secret API, RBAC, step-up, platform, and notifications", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let kekDir: string;
  let orgAId: string;
  let orgBId: string;
  const tokens: Record<string, string> = {};

  async function createSession(
    githubUserId: number,
    opts?: { activeOrgId?: string; stepUpAgeSeconds?: number | null },
  ): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    let credId: string | null = null;
    if (opts?.stepUpAgeSeconds !== undefined && opts.stepUpAgeSeconds !== null) {
      const credRes = await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
         SELECT id, $2, 'sec3-passkey', '\\x01020304'::bytea, 1
           FROM users WHERE github_user_id = $1
         RETURNING id`,
        [githubUserId, `sec3-cred-${githubUserId}-${randomBytes(8).toString("hex")}`],
      );
      credId = credRes.rows[0]!.id;
    }
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
       SELECT id,
              $2,
              now() + interval '1 hour',
              $3,
              CASE WHEN $4::integer IS NOT NULL THEN now() - make_interval(secs => $4::integer) ELSE NULL END,
              $5
         FROM users WHERE github_user_id = $1`,
      [
        githubUserId,
        createHash("sha256").update(token).digest(),
        opts?.activeOrgId ?? null,
        opts?.stepUpAgeSeconds ?? null,
        credId,
      ],
    );
    return token;
  }

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());

  async function insertAccount(
    orgId: string,
    slug: string,
    opts?: { provider?: string; usageMode?: "api" | "assisted"; licenseStatus?: string; archived?: boolean },
  ): Promise<string> {
    const provider = opts?.provider ?? "anthropic";
    const usageMode = opts?.usageMode ?? (provider === "anthropic" ? "api" : "assisted");
    const r = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status, archived_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        orgId,
        slug,
        `Account ${slug}`,
        provider,
        usageMode,
        opts?.licenseStatus ?? "approved",
        opts?.archived ? new Date() : null,
      ],
    );
    return r.rows[0]!.id;
  }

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

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    for (const id of [900000001, 900000002, 900000003, 900000005, 900000006]) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
        [id, `test-user-${id}`],
      );
    }

    await grantRole(pool, 900000001, "org-test-a", "org_admin");
    await grantRole(pool, 900000002, "org-test-a", "viewer");
    await grantRole(pool, 900000003, "org-test-a", "maintainer");
    await grantRole(pool, 900000005, "org-test-b", "org_admin");
    await grantPlatformAdmin(pool, 900000006, "sec3-platform-admin");
  });

  beforeEach(async () => {
    kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-sec3-kek-"));
    fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });

    await pool.query("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events");
    await pool.query("TRUNCATE TABLE audit_events");
    await pool.query(`
      CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
    `);
    await pool.query("DELETE FROM provider_secrets");
    await pool.query("DELETE FROM provider_accounts");
    await pool.query("DELETE FROM sessions");
    await pool.query("DELETE FROM webauthn_credentials");

    tokens.adminA_stepUp = await createSession(900000001, { activeOrgId: orgAId, stepUpAgeSeconds: 10 });
    tokens.adminA_noStepUp = await createSession(900000001, { activeOrgId: orgAId, stepUpAgeSeconds: null });
    tokens.adminA_expiredStepUp = await createSession(900000001, { activeOrgId: orgAId, stepUpAgeSeconds: 360 });
    tokens.viewerA_stepUp = await createSession(900000002, { activeOrgId: orgAId, stepUpAgeSeconds: 10 });
    tokens.maintA_stepUp = await createSession(900000003, { activeOrgId: orgAId, stepUpAgeSeconds: 10 });
    tokens.adminB_stepUp = await createSession(900000005, { activeOrgId: orgBId, stepUpAgeSeconds: 10 });
    tokens.platform_stepUp = await createSession(900000006, { stepUpAgeSeconds: 10 });
    tokens.platform_noStepUp = await createSession(900000006, { stepUpAgeSeconds: null });

    app = await createApp({
      config: testConfig({
        providerSecretKek: { dir: kekDir, currentVersion: 1 },
      }),
      pool,
      githubClient: noGithub,
    });
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  async function closeApp() {
    if (app) {
      await app.close();
    }
    fs.rmSync(kekDir, { recursive: true, force: true });
  }

  it("PUT/DELETE with step-up succeeds, updates GET keyHint, never leaks plaintext in DB/response/logs/audit, and skips notification when unconfigured", async () => {
    const acctId = await insertAccount(orgAId, "claude-sec3-main");
    const key1 = makeTestKey("1st9");
    const key2 = makeTestKey("2nd0");

    const capturedLogs: string[] = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
    });
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
    });
    const errSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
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
      const putRes1 = await api()
        .put(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key1 })
        .expect(200);

      expect(putRes1.body).toEqual({
        status: "configured",
        keyHint: key1.slice(-4),
        kekVersion: 1,
        updatedAt: expect.any(String),
      });
      expect(JSON.stringify(putRes1.body)).not.toContain(key1);

      const listAfterSet = await api()
        .get("/provider-accounts")
        .set("Cookie", as("adminA_stepUp"))
        .expect(200);
      expect(listAfterSet.body.items[0]).toMatchObject({
        slug: "claude-sec3-main",
        secretRefStatus: "configured",
        keyHint: key1.slice(-4),
      });
      expect(JSON.stringify(listAfterSet.body)).not.toContain(key1);

      const resolved1 = await resolveProviderAccountSecret(pool, orgAId, acctId, {
        kekConfig: { dir: kekDir, currentVersion: 1 },
      });
      expect(resolved1).toEqual({ ok: true, apiKey: key1, providerAccountId: acctId });

      // Rotate via slug path as well
      const putRes2 = await api()
        .put("/provider-accounts/claude-sec3-main/secret")
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key2 })
        .expect(200);
      expect(putRes2.body.keyHint).toBe(key2.slice(-4));

      // Scan EVERY table in public schema for plaintext key leakage
      const tablesRes = await pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
      );
      for (const { table_name } of tablesRes.rows) {
        const dump = await pool.query(`SELECT row_to_json(t)::text AS row_text FROM "${table_name}" t`);
        for (const r of dump.rows) {
          expect(r.row_text).not.toContain(key1);
          expect(r.row_text).not.toContain(key2);
        }
      }

      // Delete key
      const delRes = await api()
        .delete(`/provider-accounts/${acctId}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .expect(200);
      expect(delRes.body).toEqual({ status: "missing" });

      const listAfterDel = await api()
        .get("/provider-accounts")
        .set("Cookie", as("adminA_stepUp"))
        .expect(200);
      expect(listAfterDel.body.items[0]).toMatchObject({
        slug: "claude-sec3-main",
        secretRefStatus: "missing",
        keyHint: null,
      });

      const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata
           FROM audit_events
          WHERE action IN ('provider.secret_set', 'provider.secret_rotated', 'provider.secret_cleared')
          ORDER BY id`,
      );
      expect(audits.rows.map((r) => r.action)).toEqual([
        "provider.secret_set",
        "provider.secret_rotated",
        "provider.secret_cleared",
      ]);

      const joinedLogs = capturedLogs.join("\n");
      expect(joinedLogs).not.toContain(key1);
      expect(joinedLogs).not.toContain(key2);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      await closeApp();
    }
  });

  it("enforces step-up (missing, expired, other session), RBAC (maintainer/viewer 403), cross-org (404), and strict body (422)", async () => {
    try {
      const acctA = await insertAccount(orgAId, "acct-a-gate");
      const acctB = await insertAccount(orgBId, "acct-b-gate");
      const key = makeTestKey("gate");

      // Missing step-up -> 403 step_up_required
      const noStepPut = await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_noStepUp"))
        .send({ apiKey: key })
        .expect(403);
      expect(noStepPut.body.message).toBe("step_up_required");

      const noStepDel = await api()
        .delete(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_noStepUp"))
        .expect(403);
      expect(noStepDel.body.message).toBe("step_up_required");

      // Expired step-up (> 5 min) -> 403 step_up_required
      const expPut = await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_expiredStepUp"))
        .send({ apiKey: key })
        .expect(403);
      expect(expPut.body.message).toBe("step_up_required");

      // Other session's step-up does NOT grant step-up to adminA_noStepUp
      // (adminA_stepUp belongs to the same user 900000001 on a DIFFERENT session)
      await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_noStepUp"))
        .send({ apiKey: key })
        .expect(403);

      // Maintainer & viewer with step-up -> 403 (missing provider_secret:write)
      await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA_stepUp"))
        .send({ apiKey: key })
        .expect(403);
      await api()
        .delete(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA_stepUp"))
        .expect(403);
      await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("viewerA_stepUp"))
        .send({ apiKey: key })
        .expect(403);

      // org_admin of org B targeting org A's account -> 404
      await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminB_stepUp"))
        .send({ apiKey: key })
        .expect(404);
      await api()
        .delete(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminB_stepUp"))
        .expect(404);

      // org_admin of org A targeting org B's account -> 404
      await api()
        .put(`/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(404);

      // Strict body rejecting orgId -> 422
      const orgIdRes = await api()
        .put(`/provider-accounts/${acctA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key, orgId: orgBId })
        .expect(422);
      expect(JSON.stringify(orgIdRes.body)).not.toContain(key);
    } finally {
      await closeApp();
    }
  });

  it("maps assisted/unsupported-provider/unapproved/archived to 422 and missing KEK to 503 secret_store_unavailable", async () => {
    try {
      const openaiAcct = await insertAccount(orgAId, "openai-assisted", { provider: "openai", usageMode: "assisted" });
      const googleAssistedAcct = await insertAccount(orgAId, "google-assisted", { provider: "google", usageMode: "assisted" });
      const anthropicAssistedAcct = await insertAccount(orgAId, "claude-assisted", { provider: "anthropic", usageMode: "assisted" });
      const unapprovedAcct = await insertAccount(orgAId, "claude-unapproved", { licenseStatus: "unverified" });
      const archivedAcct = await insertAccount(orgAId, "claude-archived", { archived: true });
      const validAcct = await insertAccount(orgAId, "claude-valid");
      const key = makeTestKey("err1");

      const openaiRes = await api()
        .put(`/provider-accounts/${openaiAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(422);
      expect(openaiRes.body.message).toBe("provider_mismatch");

      const googleAssistedRes = await api()
        .put(`/provider-accounts/${googleAssistedAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(422);
      expect(googleAssistedRes.body.message).toBe("usage_mode_assisted");

      const anthropicAssistedRes = await api()
        .put(`/provider-accounts/${anthropicAssistedAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(422);
      expect(anthropicAssistedRes.body.message).toBe("usage_mode_assisted");

      const unapprovedRes = await api()
        .put(`/provider-accounts/${unapprovedAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(422);
      expect(unapprovedRes.body.message).toBe("license_not_approved");

      const archivedRes = await api()
        .put(`/provider-accounts/${archivedAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(422);
      expect(archivedRes.body.message).toBe("account_archived");

      // Re-create app with no KEK configured -> 503 secret_store_unavailable
      await app.close();
      app = await createApp({
        config: testConfig({
          providerSecretKek: { dir: null, currentVersion: null },
        }),
        pool,
        githubClient: noGithub,
      });
      await app.init();

      const kekMissingRes = await api()
        .put(`/provider-accounts/${validAcct}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: key })
        .expect(503);
      expect(kekMissingRes.body.message).toBe("secret_store_unavailable");
      expect(JSON.stringify(kekMissingRes.body)).not.toContain(key);
    } finally {
      await closeApp();
    }
  });

  it("platform admin sets and clears secret for any org (with step-up required) and sends notification email when channel is configured", async () => {
    const sentEmails: EmailMessage[] = [];
    const fakeTransport: EmailTransport = {
      async sendMail(msg) {
        sentEmails.push(msg);
        return { messageId: `msg-${sentEmails.length}` };
      },
    };

    try {
      await app.close();
      app = await createApp({
        config: testConfig({
          providerSecretKek: { dir: kekDir, currentVersion: 1 },
          notificationEmail: {
            enabled: true,
            host: "smtp.example.com",
            port: 465,
            secure: true,
            requireTls: true,
            user: "alerts@example.com",
            passwordFile: "/unused/in/test",
            from: "alerts@example.com",
            to: ["org-admins@example.com"],
          },
        }),
        pool,
        githubClient: noGithub,
        providerSecretEmailTransport: fakeTransport,
      });
      await app.init();

      const acctB = await insertAccount(orgBId, "claude-b-plat");
      const key1 = makeTestKey("plat1");
      const key2 = makeTestKey("plat2");

      // Platform admin without step-up -> 403 step_up_required
      const noStepRes = await api()
        .put(`/platform/orgs/org-test-b/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("platform_noStepUp"))
        .send({ apiKey: key1 })
        .expect(403);
      expect(noStepRes.body.message).toBe("step_up_required");

      // org_admin (not platform admin) -> 403
      await api()
        .put(`/platform/orgs/org-test-b/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminB_stepUp"))
        .send({ apiKey: key1 })
        .expect(403);

      // Platform admin with step-up -> 200 (set)
      const setRes = await api()
        .put(`/platform/orgs/org-test-b/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("platform_stepUp"))
        .send({ apiKey: key1 })
        .expect(200);
      expect(setRes.body.keyHint).toBe(key1.slice(-4));

      // Rotate
      const rotRes = await api()
        .put(`/platform/orgs/org-test-b/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("platform_stepUp"))
        .send({ apiKey: key2 })
        .expect(200);
      expect(rotRes.body.keyHint).toBe(key2.slice(-4));

      // Clear
      await api()
        .delete(`/platform/orgs/org-test-b/provider-accounts/${acctB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("platform_stepUp"))
        .expect(200);

      expect(sentEmails).toHaveLength(3);
      expect(sentEmails[0]!.subject).toContain("đã đặt key");
      expect(sentEmails[1]!.subject).toContain("đã thay key");
      expect(sentEmails[2]!.subject).toContain("đã xoá key");
      for (const mail of sentEmails) {
        expect(mail.text).toContain("org-test-b");
        expect(mail.text).toContain("claude-b-plat");
        expect(mail.text).toContain("900000005");
        expect(mail.text).not.toContain(key1);
        expect(mail.text).not.toContain(key2);
      }
    } finally {
      await closeApp();
    }
  });

  it("GEM-3: allows google api account secret set/clear with step-up, blocks maintainer/cross-org, and never leaks plaintext", async () => {
    const googleApiA = await insertAccount(orgAId, "google-api-a", { provider: "google", usageMode: "api" });
    const googleApiB = await insertAccount(orgBId, "google-api-b", { provider: "google", usageMode: "api" });
    const googleKey = ["AI", "zaSyFakeGeminiKeyForGem3Test"].join("") + "0123456789";

    const capturedLogs: string[] = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
    });
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
    });
    const errSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((msg: unknown) => {
      capturedLogs.push(String(msg));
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
      // Maintainer (even with step-up) -> 403
      await api()
        .put(`/provider-accounts/${googleApiA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("maintA_stepUp"))
        .send({ apiKey: googleKey })
        .expect(403);

      // Cross-org org_admin -> 404
      await api()
        .put(`/provider-accounts/${googleApiB}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: googleKey })
        .expect(404);

      // org_admin with step-up -> 200
      const putRes = await api()
        .put(`/provider-accounts/${googleApiA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .send({ apiKey: googleKey })
        .expect(200);
      expect(putRes.body).toEqual({
        status: "configured",
        keyHint: googleKey.slice(-4),
        kekVersion: 1,
        updatedAt: expect.any(String),
      });
      expect(JSON.stringify(putRes.body)).not.toContain(googleKey);

      const getRes = await api()
        .get("/provider-accounts/google-api-a")
        .set("Cookie", as("adminA_stepUp"))
        .expect(200);
      expect(getRes.body).toMatchObject({
        slug: "google-api-a",
        provider: "google",
        usageMode: "api",
        secretRefStatus: "configured",
        keyHint: googleKey.slice(-4),
      });
      expect(JSON.stringify(getRes.body)).not.toContain(googleKey);

      const resolved = await resolveGeminiProviderAccountSecret(pool, orgAId, googleApiA, {
        kekConfig: { dir: kekDir, currentVersion: 1 },
      });
      expect(resolved).toEqual({ ok: true, apiKey: googleKey, providerAccountId: googleApiA });

      // Audit must not contain plaintext key
      const audits = await pool.query<{ action: string; metadata: unknown }>(
        "SELECT action, metadata FROM audit_events WHERE target_id = $1",
        [googleApiA],
      );
      expect(audits.rows.map((r) => r.action)).toEqual(["provider.secret_set"]);
      expect(JSON.stringify(audits.rows)).not.toContain(googleKey);

      // Delete works too
      await api()
        .delete(`/provider-accounts/${googleApiA}/secret`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA_stepUp"))
        .expect(200);

      expect(capturedLogs.join("\n")).not.toContain(googleKey);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      await closeApp();
    }
  });
});
