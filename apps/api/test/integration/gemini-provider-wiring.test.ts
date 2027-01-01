import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { ManagerError } from "../../src/manager/errors";
import type { PricingTable } from "../../src/manager/pricing";
import { buildAdapterMetadata, type ProviderAdapter } from "../../src/providers/provider-adapter";
import { createCodingAdapterResolver, geminiKeyResolver, type GeminiWiringConfig } from "../../src/providers/coding-adapters";
import type { GeminiClientInterface, GeminiGenerateRequest } from "../../src/providers/gemini-client";
import { resolveGeminiProviderAccountSecret, resolveProviderAccountSecret } from "../../src/providers/provider-secret-resolver";
import { setProviderSecret } from "../../src/providers/provider-secrets";
import { testConfig } from "../helpers";

/**
 * GEM-2 against a real database: GEMINI_CODING_ENABLED wiring, usage_mode, the `google` key resolver (db: only),
 * per-org `google` budget with real provider_usage rows, and the API defaults. The Gemini client is always a fake;
 * the real API is never called. Fake data only (seeded org-test-a/b, fake key assembled at runtime, fake model).
 */
const MODEL = "gemini-test-model";
const PRICING: PricingTable = { [MODEL]: { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0, cacheWritePer1M: 0 } };
const ACTOR = 900000501;
const fakeKeyFor = (tag: string) => ["AIza", "Sy", "GEM2", tag, "0000000000000000000000"].join("");

const input: CodingPatchInput = {
  taskTitle: "Refactor utils",
  taskDescription: "Update helper",
  files: [{ path: "src/utils.ts", content: "export const x = 1;\n" }],
};
const proposal: CodingPatchProposal = {
  summary: "Bump x",
  patch: ["--- a/src/utils.ts", "+++ b/src/utils.ts", "@@ -1,1 +1,1 @@", "-export const x = 1;", "+export const x = 2;"].join("\n"),
  touchedPaths: ["src/utils.ts"],
  notes: [],
};

function fakeGemini(): { factory: (apiKey: string) => GeminiClientInterface; keys: string[]; calls: GeminiGenerateRequest[] } {
  const keys: string[] = [];
  const calls: GeminiGenerateRequest[] = [];
  return {
    keys,
    calls,
    factory: (apiKey) => {
      keys.push(apiKey);
      return {
        async generateContent(req) {
          calls.push(req);
          return {
            text: JSON.stringify(proposal),
            responseId: `resp_gem2_${calls.length}`,
            finishReason: "STOP",
            usage: { promptTokenCount: 100, candidatesTokenCount: 50 },
          };
        },
      };
    },
  };
}

const anthropicNeverCalled: ProviderAdapter = {
  metadata: buildAdapterMetadata({
    id: "fake-anthropic",
    provider: "anthropic",
    capabilities: ["propose_patch"],
    auth: { kind: "org_api_key", secretSource: "secret_ref" },
    license: {
      provider: "anthropic",
      termsUrl: "UNVERIFIED",
      approvedBy: "UNVERIFIED",
      accountBinding: "org_api_key",
    },
  }),
  async proposePatch() {
    throw new Error("anthropic adapter must not be called here");
  },
};

describe("GEM-2 Gemini provider wiring (database)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgA: string;
  let orgB: string;
  let kekDir: string;
  let logs: string[];

  const wiring = (over: { enabled?: boolean; allowlist?: string[]; monthlyBudgetUsd?: number } = {}): GeminiWiringConfig => ({
    geminiModels: { provider: "google", allowlist: over.allowlist ?? [MODEL] },
    geminiCoding: {
      enabled: over.enabled ?? true,
      monthlyBudgetUsd: over.monthlyBudgetUsd ?? 10,
      pricingTable: PRICING,
      priceSources: {},
    },
    providerSecretKek: { dir: kekDir, currentVersion: 1 },
  });

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) throw new Error("TEST_DATABASE_URL with a *_test database is required");
    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
    orgA = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgB = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User GEM2') ON CONFLICT DO NOTHING", [ACTOR]);
    kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-gem2-kek-"));
    fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });
  });

  beforeEach(async () => {
    logs = [];
    for (const level of ["log", "warn", "error", "debug"] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((msg: unknown) => {
        logs.push(String(msg));
      });
    }
    // provider_usage and audit_events are append-only; the test resets them by lifting the guards briefly.
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_no_truncate ON provider_usage");
    await pool.query("TRUNCATE TABLE provider_usage");
    await pool.query(`
      CREATE TRIGGER provider_usage_no_truncate BEFORE TRUNCATE ON provider_usage
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
      CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
        FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
    `);
    await pool.query("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events");
    await pool.query("TRUNCATE TABLE audit_events");
    await pool.query(`
      CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
    `);
    await pool.query("DELETE FROM provider_secrets");
    await pool.query("DELETE FROM agent_runs");
    await pool.query("DELETE FROM tasks");
    await pool.query("ALTER TABLE agent_config_versions DISABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agent_config_versions");
    await pool.query("ALTER TABLE agent_config_versions ENABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agents");
    await pool.query("DELETE FROM provider_accounts");
    await pool.query("DELETE FROM org_budgets");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    fs.rmSync(kekDir, { recursive: true, force: true });
    await pool.end();
  });

  let seq = 0;
  async function account(
    orgId: string,
    opts: { provider?: string; usageMode?: "api" | "assisted"; secretRef?: string | null } = {},
  ): Promise<string> {
    seq += 1;
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status, usage_mode, secret_ref)
         VALUES ($1, $2, 'Acct GEM2', $3, 'approved', $4, $5) RETURNING id`,
        [orgId, `acct-gem2-${seq}`, opts.provider ?? "google", opts.usageMode ?? "api", opts.secretRef ?? null],
      )
    ).rows[0]!.id;
  }

  async function storeKey(orgId: string, providerAccountId: string, apiKey: string): Promise<void> {
    await setProviderSecret(
      pool,
      { orgId, providerAccountId, apiKey, actorGithubUserId: ACTOR },
      { env: { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" } },
    );
  }

  async function googleBudget(orgId: string, micros: number): Promise<void> {
    await pool.query(
      "INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros, timezone) VALUES ($1, 'google', $2, 'Asia/Ho_Chi_Minh')",
      [orgId, micros],
    );
  }

  async function runFor(orgId: string, providerAccountId: string, model: string | null = MODEL): Promise<string> {
    seq += 1;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $3) RETURNING id", [
        orgId,
        `proj-gem2-${seq}-${Date.now()}`,
        `Proj GEM2 ${seq} ${Date.now()}`,
      ])
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'w-gem2-' || substr(md5(random()::text), 1, 8), 'Worker GEM2', 'mock', '/srv/workers/gem2-' || substr(md5(random()::text), 1, 8), true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name, model, provider_account_id) VALUES ($1, 'agent-gem2-' || substr(md5(random()::text), 1, 8), 'Agent GEM2', $2, $3) RETURNING id",
        [orgId, model, providerAccountId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, 1, 'GEM2 task', $3) RETURNING id",
        [orgId, projectId, agentId],
      )
    ).rows[0]!.id;
    return (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      )
    ).rows[0]!.id;
  }

  async function dump(table: "audit_events" | "provider_usage"): Promise<string> {
    return JSON.stringify((await pool.query(`SELECT * FROM ${table}`)).rows);
  }

  async function usageRows(): Promise<{ org_id: string; provider: string; status: string; cost_usd_micros: string | null }[]> {
    return (
      await pool.query<{ org_id: string; provider: string; status: string; cost_usd_micros: string | null }>(
        "SELECT org_id, provider, status, cost_usd_micros::text FROM provider_usage ORDER BY created_at",
      )
    ).rows;
  }

  const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    return err instanceof ManagerError ? err.code : (err as { code?: string } | undefined)?.code;
  };

  it("GEMINI_CODING_ENABLED=false (default): google run → provider_adapter_disabled, no key read, no call, no usage", async () => {
    const g = fakeGemini();
    const acct = await account(orgA);
    const key = fakeKeyFor("OFF");
    await storeKey(orgA, acct, key);
    await googleBudget(orgA, 5_000_000);
    const resolver = createCodingAdapterResolver(pool, wiring({ enabled: false }), anthropicNeverCalled, {
      geminiClientFactory: g.factory,
    });
    const runId = await runFor(orgA, acct);
    expect(await codeOf(resolver.proposePatch(orgA, input, runId))).toBe("provider_adapter_disabled");
    expect(g.keys).toEqual([]);
    expect(g.calls).toEqual([]);
    expect(await usageRows()).toEqual([]);
    const audits = await dump("audit_events");
    expect(audits).toContain("coding.provider_adapter_disabled");
    expect(audits).not.toContain(key);
  });

  it("missing instance cap with the flag on still leaves google unregistered (fail closed)", async () => {
    const g = fakeGemini();
    const acct = await account(orgA);
    const cfg = wiring();
    cfg.geminiCoding = { ...cfg.geminiCoding!, monthlyBudgetUsd: null };
    const resolver = createCodingAdapterResolver(pool, cfg, anthropicNeverCalled, { geminiClientFactory: g.factory });
    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, acct)))).toBe("provider_adapter_disabled");
    expect(g.calls).toEqual([]);
  });

  it("usage_mode=assisted (google or anthropic) → provider_usage_mode_assisted before any adapter, key or call", async () => {
    const g = fakeGemini();
    const google = await account(orgA);
    const key = fakeKeyFor("ASST");
    await storeKey(orgA, google, key);
    await pool.query("UPDATE provider_accounts SET usage_mode = 'assisted' WHERE id = $1", [google]);
    const anthropic = await account(orgA, { provider: "anthropic", usageMode: "assisted" });
    await googleBudget(orgA, 5_000_000);
    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });

    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, google)))).toBe("provider_usage_mode_assisted");
    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, anthropic, null)))).toBe(
      "provider_usage_mode_assisted",
    );
    expect(g.calls).toEqual([]);
    expect(await usageRows()).toEqual([]);
    // Defence in depth: both key resolvers refuse an assisted account even when a key is stored.
    const kek = { kekConfig: { dir: kekDir, currentVersion: 1 } };
    expect(await resolveGeminiProviderAccountSecret(pool, orgA, google, kek)).toEqual({
      ok: false,
      code: "provider_key_unavailable",
      reason: "usage_mode_assisted",
    });
    expect(await resolveProviderAccountSecret(pool, orgA, anthropic, kek)).toMatchObject({ ok: false, reason: "usage_mode_assisted" });
    expect(await dump("audit_events")).not.toContain(key);
  });

  it("flag on + api account + db: key + org budget → Gemini adapter; usage row provider=google completed; key never in DB, audit or logs", async () => {
    const g = fakeGemini();
    const acct = await account(orgA);
    const key = fakeKeyFor("OKAY");
    await storeKey(orgA, acct, key);
    await googleBudget(orgA, 5_000_000);
    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });

    await expect(resolver.proposePatch(orgA, input, await runFor(orgA, acct))).resolves.toEqual(proposal);
    expect(g.keys).toEqual([key]);
    expect(g.calls.map((c) => c.model)).toEqual([MODEL]);
    expect(JSON.stringify(g.calls)).not.toContain(key);
    // 100 input × 1 + 50 output × 4 micro-USD per token (test-only price).
    expect(await usageRows()).toEqual([{ org_id: orgA, provider: "google", status: "completed", cost_usd_micros: "300" }]);
    const audits = await dump("audit_events");
    expect(audits).toContain("coding.patch_proposed");
    expect(audits).not.toContain(key);
    expect(await dump("provider_usage")).not.toContain(key);
    expect(logs.join("\n")).not.toContain(key);
  });

  it("budget: org google cap exceeded → budget_exceeded before any call; another org with its own budget is unaffected", async () => {
    const g = fakeGemini();
    const acctA = await account(orgA);
    const acctB = await account(orgB);
    await storeKey(orgA, acctA, fakeKeyFor("BDGA"));
    await storeKey(orgB, acctB, fakeKeyFor("BDGB"));
    await googleBudget(orgA, 1_000); // far below the reserve estimate
    await googleBudget(orgB, 5_000_000);
    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });

    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, acctA)))).toBe("budget_exceeded");
    expect(g.calls).toEqual([]);
    const reasons = await pool.query<{ reason: string }>(
      "SELECT metadata->>'reason' AS reason FROM audit_events WHERE action = 'coding.budget_exceeded' AND org_id = $1",
      [orgA],
    );
    expect(reasons.rows).toEqual([{ reason: "org_budget_exceeded" }]);

    await expect(resolver.proposePatch(orgB, input, await runFor(orgB, acctB))).resolves.toEqual(proposal);
    expect(await usageRows()).toEqual([{ org_id: orgB, provider: "google", status: "completed", cost_usd_micros: "300" }]);
  });

  it("budget: no org google budget → refused (org_budget_not_configured); the instance cap is enforced too", async () => {
    const g = fakeGemini();
    const acct = await account(orgA);
    await storeKey(orgA, acct, fakeKeyFor("NOBG"));
    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });
    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, acct)))).toBe("budget_exceeded");

    await googleBudget(orgA, 5_000_000);
    const tiny = createCodingAdapterResolver(pool, wiring({ monthlyBudgetUsd: 0.0001 }), anthropicNeverCalled, {
      geminiClientFactory: g.factory,
    });
    expect(await codeOf(tiny.proposePatch(orgA, input, await runFor(orgA, acct)))).toBe("budget_exceeded");
    expect(g.calls).toEqual([]);
    const reasons = await pool.query<{ reason: string }>(
      "SELECT metadata->>'reason' AS reason FROM audit_events WHERE action = 'coding.budget_exceeded' ORDER BY id",
    );
    expect(reasons.rows.map((r) => r.reason)).toEqual(["org_budget_not_configured", "instance_budget_exceeded"]);
  });

  it("cross-org: another org's google account never yields its key, and the call fails closed", async () => {
    const g = fakeGemini();
    const acctA = await account(orgA);
    const key = fakeKeyFor("XORG");
    await storeKey(orgA, acctA, key);
    await googleBudget(orgB, 5_000_000);
    expect(await geminiKeyResolver(pool, wiring())(orgB, acctA)).toBeNull();
    expect(await resolveGeminiProviderAccountSecret(pool, orgB, acctA, { kekConfig: { dir: kekDir, currentVersion: 1 } })).toMatchObject({
      ok: false,
      reason: "account_not_found",
    });

    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });
    const gemini = await resolver.adapterFor(orgA, acctA);
    expect(await codeOf(gemini.proposePatch(orgB, input, { providerAccountId: acctA, model: MODEL }))).toBe(
      "provider_key_unavailable",
    );
    expect(g.keys).toEqual([]);
    expect(await usageRows()).toEqual([]);
    expect(await dump("audit_events")).not.toContain(key);
  });

  it("google accounts accept only db: keys: env:/file: refs and missing keys → provider_key_unavailable, no call", async () => {
    const g = fakeGemini();
    const envRef = await account(orgA, { secretRef: "env:AIDEV_SECRET_GOOGLE_GEM2_TEST" });
    const fileRef = await account(orgA, { secretRef: "file:/run/secrets/google-gem2-test" });
    const noKey = await account(orgA);
    await googleBudget(orgA, 5_000_000);
    const kek = { kekConfig: { dir: kekDir, currentVersion: 1 }, env: { AIDEV_SECRET_GOOGLE_GEM2_TEST: fakeKeyFor("ENVR") } };
    expect(await resolveGeminiProviderAccountSecret(pool, orgA, envRef, kek)).toMatchObject({ ok: false, reason: "secret_ref_disallowed" });
    expect(await resolveGeminiProviderAccountSecret(pool, orgA, fileRef, kek)).toMatchObject({ ok: false, reason: "secret_ref_disallowed" });
    expect(await resolveGeminiProviderAccountSecret(pool, orgA, noKey, kek)).toMatchObject({ ok: false, reason: "secret_missing" });

    const resolver = createCodingAdapterResolver(pool, wiring(), anthropicNeverCalled, { geminiClientFactory: g.factory });
    for (const acct of [envRef, fileRef, noKey]) {
      expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, acct)))).toBe("provider_key_unavailable");
    }
    expect(g.keys).toEqual([]);
  });

  it("no priced/allowlisted Gemini model (shipped default) → model_not_allowed before key, budget or call", async () => {
    const g = fakeGemini();
    const acct = await account(orgA);
    await storeKey(orgA, acct, fakeKeyFor("NOPR"));
    await googleBudget(orgA, 5_000_000);
    const resolver = createCodingAdapterResolver(pool, wiring({ allowlist: [] }), anthropicNeverCalled, {
      geminiClientFactory: g.factory,
    });
    expect(await codeOf(resolver.proposePatch(orgA, input, await runFor(orgA, acct)))).toBe("model_not_allowed");
    expect(g.keys).toEqual([]);
    expect(await usageRows()).toEqual([]);
  });
});

describe("GEM-2 API: provider account defaults and agent model per provider", { timeout: 60_000 }, () => {
  const ORIGIN = "https://cc.example.com";
  const noGithub: GithubOAuthClient = {
    exchangeCodeForIdentity: async () => {
      throw new Error("not used");
    },
  };
  let pool: Pool;
  let app: INestApplication;
  let maintA = "";
  let kekDir: string;

  const api = () => request(app.getHttpServer());
  const write = (method: "post" | "patch", p: string) => api()[method](p).set("Origin", ORIGIN).set("Cookie", `${SESSION_COOKIE}=${maintA}`);

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) throw new Error("TEST_DATABASE_URL with a *_test database is required");
    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES (900000003, 'fake') ON CONFLICT DO NOTHING");
    await grantRole(pool, 900000003, "org-test-a", "maintainer");
    maintA = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
      [900000003, createHash("sha256").update(maintA).digest()],
    );
    kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-gem2-api-kek-"));
    fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });
    app = await createApp({
      config: {
        ...testConfig(),
        geminiModels: { provider: "google", allowlist: [MODEL] },
        geminiCoding: { enabled: true, monthlyBudgetUsd: 10, pricingTable: PRICING, priceSources: {} },
      },
      pool,
      githubClient: noGithub,
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    fs.rmSync(kekDir, { recursive: true, force: true });
  });

  it("new accounts: anthropic starts api, google (and others) start assisted", async () => {
    await write("post", "/provider-accounts").send({ slug: "gem2-claude", name: "Claude", provider: "anthropic" }).expect(201);
    await write("post", "/provider-accounts").send({ slug: "gem2-gemini", name: "Gemini", provider: "google" }).expect(201);
    await write("post", "/provider-accounts").send({ slug: "gem2-codex", name: "Codex", provider: "openai" }).expect(201);
    const r = await pool.query<{ slug: string; usage_mode: string }>(
      "SELECT slug, usage_mode FROM provider_accounts WHERE slug LIKE 'gem2-%' ORDER BY slug",
    );
    expect(r.rows).toEqual([
      { slug: "gem2-claude", usage_mode: "api" },
      { slug: "gem2-codex", usage_mode: "assisted" },
      { slug: "gem2-gemini", usage_mode: "assisted" },
    ]);
  });

  it("GEM-6: GET /agent-models returns byProvider with google models when GEMINI_CODING_ENABLED=true", async () => {
    const r = await api().get("/agent-models").set("Cookie", `${SESSION_COOKIE}=${maintA}`).expect(200);
    expect(r.body).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        { provider: "anthropic", models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" },
        { provider: "google", models: [MODEL], defaultModel: null },
      ],
    });
  });

  it("agent model is checked against the bound provider's allowlist on create and update", async () => {
    await pool.query("UPDATE provider_accounts SET license_status = 'approved' WHERE slug IN ('gem2-claude', 'gem2-gemini')");
    // Gemini model on a google account: allowed (in GEMINI_MODEL_ALLOWLIST).
    await write("post", "/agents").send({ slug: "gem2-agent-g", name: "G", model: MODEL, providerAccountSlug: "gem2-gemini" }).expect(201);
    // Google agent with no model (null/omitted): allowed on write.
    await write("post", "/agents").send({ slug: "gem6-agent-g-empty", name: "G Empty", providerAccountSlug: "gem2-gemini" }).expect(201);
    // Anthropic model or unallowlisted Gemini model on a google account: refused with 422.
    const r1 = await write("post", "/agents")
      .send({ slug: "gem2-agent-x", name: "X", model: "claude-opus-5-5", providerAccountSlug: "gem2-gemini" })
      .expect(422);
    expect(r1.body.message).toBe("model_not_allowed");
    const rUnlisted = await write("post", "/agents")
      .send({ slug: "gem6-agent-g-unlisted", name: "G Unlisted", model: "gemini-not-in-allowlist", providerAccountSlug: "gem2-gemini" })
      .expect(422);
    expect(rUnlisted.body.message).toBe("model_not_allowed");
    await write("post", "/agents").send({ slug: "gem2-agent-y", name: "Y", model: MODEL, providerAccountSlug: "gem2-claude" }).expect(422);
    await write("post", "/agents").send({ slug: "gem2-agent-z", name: "Z", model: MODEL }).expect(422);
    // Switching account without changing the model re-checks the model against the new provider.
    await write("post", "/agents").send({ slug: "gem2-agent-c", name: "C", model: "claude-opus-5-5", providerAccountSlug: "gem2-claude" }).expect(201);
    expect((await write("patch", "/agents/gem2-agent-c").send({ providerAccountSlug: "gem2-gemini" }).expect(422)).body.message).toBe(
      "model_not_allowed",
    );
    await write("patch", "/agents/gem2-agent-c").send({ providerAccountSlug: "gem2-gemini", model: MODEL }).expect(200);
    // Changing only the model of a google-bound agent uses the Gemini allowlist.
    await write("patch", "/agents/gem2-agent-g").send({ model: "claude-opus-5-5" }).expect(422);
    expect(
      (await write("patch", "/agents/gem2-agent-g").send({ model: "gemini-not-in-allowlist" }).expect(422)).body.message,
    ).toBe("model_not_allowed");
    await write("patch", "/agents/gem2-agent-g").send({ model: null }).expect(200);
  });

  it("a stored google key never appears in provider account API output", async () => {
    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    await pool.query("UPDATE provider_accounts SET usage_mode = 'api' WHERE slug = 'gem2-gemini'");
    const acct = (await pool.query<{ id: string }>("SELECT id FROM provider_accounts WHERE slug = 'gem2-gemini'")).rows[0]!.id;
    const key = fakeKeyFor("APIO");
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [ACTOR]);
    await setProviderSecret(
      pool,
      { orgId, providerAccountId: acct, apiKey: key, actorGithubUserId: ACTOR },
      { env: { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" } },
    );
    const list = await api().get("/provider-accounts").set("Cookie", `${SESSION_COOKIE}=${maintA}`).expect(200);
    const one = await api().get("/provider-accounts/gem2-gemini").set("Cookie", `${SESSION_COOKIE}=${maintA}`).expect(200);
    expect(one.body.secretRefStatus).toBe("configured");
    for (const body of [list.text, one.text]) {
      expect(body).not.toContain(key);
      expect(body).not.toContain("db:");
    }
  });
});
