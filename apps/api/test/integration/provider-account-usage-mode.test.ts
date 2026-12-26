import { type INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * GEM-5 integration tests:
 * - PUT /provider-accounts/:id/usage-mode (org_admin + passkey step-up)
 * - RBAC: maintainer/viewer/project_member -> 403; unauthenticated -> 401; missing/expired step-up -> 403 step_up_required
 * - Cross-org -> 404; strict body -> 422
 * - Archived account -> 422 account_archived
 * - Non-api provider (openai/github/other) -> api -> 422 provider_mismatch
 * - Audit `provider.usage_mode_set` with from/to and actor, no secrets
 */
const ORIGIN = "https://cc.example.com";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

describe("GEM-5: PUT /provider-accounts/:id/usage-mode", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let orgAId: string;
  let orgBId: string;
  const tokens: Record<string, string> = {};

  async function createSession(
    githubUserId: number,
    opts?: { activeOrgId?: string; stepUpAgeSeconds?: number | null },
  ): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    let credId: string | null = null;
    if (opts?.stepUpAgeSeconds !== undefined && opts?.stepUpAgeSeconds !== null) {
      const credRes = await pool.query<{ id: string }>(
        `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
         SELECT id, $2, 'gem5-passkey', '\\x01020304'::bytea, 1
           FROM users WHERE github_user_id = $1
         RETURNING id`,
        [githubUserId, `gem5-cred-${githubUserId}-${randomBytes(8).toString("hex")}`],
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
    opts?: { provider?: string; usageMode?: "api" | "assisted"; archived?: boolean },
  ): Promise<string> {
    const provider = opts?.provider ?? "google";
    const usageMode = opts?.usageMode ?? (provider === "anthropic" ? "api" : "assisted");
    const r = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, archived_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [orgId, slug, `Account ${slug}`, provider, usageMode, opts?.archived ? new Date() : null],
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

    for (const id of [900000001, 900000002, 900000003, 900000004, 900000005]) {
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
    await grantRole(pool, 900000004, "org-test-a", "project_member");
    await grantRole(pool, 900000005, "org-test-b", "org_admin");

    app = await createApp({
      config: testConfig(),
      pool,
      githubClient: noGithub,
    });
    await app.init();
  });

  beforeEach(async () => {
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
    tokens.pmA_stepUp = await createSession(900000004, { activeOrgId: orgAId, stepUpAgeSeconds: 10 });
    tokens.adminB_stepUp = await createSession(900000005, { activeOrgId: orgBId, stepUpAgeSeconds: 10 });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it("org_admin with recent step-up switches google (assisted <-> api) and anthropic (api <-> assisted), returns DTO, and audits provider.usage_mode_set", async () => {
    const googleId = await insertAccount(orgAId, "gemini-gem5", { provider: "google", usageMode: "assisted" });
    const claudeId = await insertAccount(orgAId, "claude-gem5", { provider: "anthropic", usageMode: "api" });

    // By UUID: google assisted -> api
    const r1 = await api()
      .put(`/provider-accounts/${googleId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(200);
    expect(r1.body).toMatchObject({
      slug: "gemini-gem5",
      provider: "google",
      usageMode: "api",
      secretRefStatus: "missing",
      keyHint: null,
      archivedAt: null,
    });
    expect(r1.body).not.toHaveProperty("id");
    expect(r1.body).not.toHaveProperty("secretRef");

    // No-op (api -> api) returns 200 without creating duplicate audit event
    await api()
      .put(`/provider-accounts/${googleId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(200);

    // By slug: anthropic api -> assisted
    const r2 = await api()
      .put("/provider-accounts/claude-gem5/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "assisted" })
      .expect(200);
    expect(r2.body).toMatchObject({
      slug: "claude-gem5",
      provider: "anthropic",
      usageMode: "assisted",
    });

    // Switch google back api -> assisted
    const r3 = await api()
      .put("/provider-accounts/gemini-gem5/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "assisted" })
      .expect(200);
    expect(r3.body.usageMode).toBe("assisted");

    const audits = await pool.query<{
      target_id: string;
      actor_github_user_id: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT target_id, actor_github_user_id::text, metadata
         FROM audit_events
        WHERE action = 'provider.usage_mode_set'
        ORDER BY id`,
    );
    expect(audits.rows).toEqual([
      {
        target_id: googleId,
        actor_github_user_id: "900000001",
        metadata: { account_id: googleId, provider: "google", from: "assisted", to: "api" },
      },
      {
        target_id: claudeId,
        actor_github_user_id: "900000001",
        metadata: { account_id: claudeId, provider: "anthropic", from: "api", to: "assisted" },
      },
      {
        target_id: googleId,
        actor_github_user_id: "900000001",
        metadata: { account_id: googleId, provider: "google", from: "api", to: "assisted" },
      },
    ]);
  });

  it("enforces step-up (403 step_up_required), RBAC (maintainer/viewer/pm 403), auth/CSRF, and cross-org isolation (404)", async () => {
    const acctA = await insertAccount(orgAId, "google-a-gate", { provider: "google", usageMode: "assisted" });
    const acctB = await insertAccount(orgBId, "google-b-gate", { provider: "google", usageMode: "assisted" });

    // Unauthenticated -> 401
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .send({ usageMode: "api" })
      .expect(401);

    // Mismatched Origin -> 403
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(403);

    // org_admin missing step-up -> 403 step_up_required
    const noStep = await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_noStepUp"))
      .send({ usageMode: "api" })
      .expect(403);
    expect(noStep.body.message).toBe("step_up_required");

    // org_admin expired step-up -> 403 step_up_required
    const expStep = await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_expiredStepUp"))
      .send({ usageMode: "api" })
      .expect(403);
    expect(expStep.body.message).toBe("step_up_required");

    // maintainer, viewer, project_member (even with step-up) -> 403
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintA_stepUp"))
      .send({ usageMode: "api" })
      .expect(403);
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewerA_stepUp"))
      .send({ usageMode: "api" })
      .expect(403);
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("pmA_stepUp"))
      .send({ usageMode: "api" })
      .expect(403);

    // Cross-org by UUID and by slug -> 404
    await api()
      .put(`/provider-accounts/${acctB}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(404);
    await api()
      .put("/provider-accounts/google-b-gate/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(404);
    await api()
      .put(`/provider-accounts/${acctA}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminB_stepUp"))
      .send({ usageMode: "api" })
      .expect(404);

    // Non-existent account -> 404
    await api()
      .put("/provider-accounts/00000000-0000-0000-0000-000000000000/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(404);

    // Org A and Org B accounts remain unchanged
    const rows = await pool.query<{ slug: string; usage_mode: string }>(
      "SELECT slug, usage_mode FROM provider_accounts WHERE slug IN ('google-a-gate', 'google-b-gate') ORDER BY slug",
    );
    expect(rows.rows).toEqual([
      { slug: "google-a-gate", usage_mode: "assisted" },
      { slug: "google-b-gate", usage_mode: "assisted" },
    ]);
  });

  it("rejects extra fields (422), invalid mode (422), archived (422 account_archived), and openai -> api (422 provider_mismatch)", async () => {
    const googleId = await insertAccount(orgAId, "google-strict", { provider: "google", usageMode: "assisted" });
    const archivedId = await insertAccount(orgAId, "google-archived", { provider: "google", usageMode: "assisted", archived: true });
    const openaiId = await insertAccount(orgAId, "openai-assisted", { provider: "openai", usageMode: "assisted" });

    // Extra field in body -> 422
    await api()
      .put(`/provider-accounts/${googleId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api", extraField: true })
      .expect(422);

    await api()
      .put(`/provider-accounts/${googleId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api", orgId: orgBId })
      .expect(422);

    // Invalid usageMode -> 422
    await api()
      .put(`/provider-accounts/${googleId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "subscription" })
      .expect(422);

    // Archived account -> 422 account_archived
    const archivedRes = await api()
      .put(`/provider-accounts/${archivedId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(422);
    expect(archivedRes.body.message).toBe("account_archived");

    // Non-api provider (openai) selecting api -> 422 provider_mismatch
    const mismatchRes = await api()
      .put(`/provider-accounts/${openaiId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA_stepUp"))
      .send({ usageMode: "api" })
      .expect(422);
    expect(mismatchRes.body.message).toBe("provider_mismatch");
  });
});
