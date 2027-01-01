import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { createPool, migrateUp, rewrapProviderSecrets, seed, setOrgBudget, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/bootstrap";
import type { ClaudeClientInterface } from "../../src/manager/claude-client";
import { ClaudeCodingAdapter } from "../../src/providers/claude-coding-adapter";
import { resolveCodingProviderKey, resolveProviderAccountSecret } from "../../src/providers/provider-secret-resolver";
import { clearProviderSecret, setProviderSecret } from "../../src/providers/provider-secrets";
import { testConfig } from "../helpers";

const makeTestKey = (tag: string) => ["sk", "ant", "test"].join("-") + "-" + tag + "-" + "k".repeat(24);

const validProposalJson = JSON.stringify({
  summary: "Updated utils",
  patch: [
    "--- a/src/utils.ts",
    "+++ b/src/utils.ts",
    "@@ -1,1 +1,1 @@",
    "-export const a = 1;",
    "+export const a = 2;",
  ].join("\n"),
  touchedPaths: ["src/utils.ts"],
  notes: [],
});

function makeFakeClient(): ClaudeClientInterface {
  return {
    async createMessage() {
      return {
        id: "msg_sec1_test",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: validProposalJson }],
        stop_reason: "end_turn",
        usage: { input_tokens: 50, output_tokens: 25 },
      };
    },
  };
}

describe("Provider secrets envelope store & db: resolver (SEC-1)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  let kekDir: string;
  const actorGithubId = 900000401;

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
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01') ON CONFLICT DO NOTHING",
      [actorGithubId],
    );
  });

  beforeEach(async () => {
    kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-sec1-kek-"));
    const k1 = randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${k1}\n`, { mode: 0o400 });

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

  afterAll(async () => {
    await pool.end();
  });

  async function insertAccount(
    orgId: string,
    slug: string,
    opts?: { provider?: string; licenseStatus?: string; archived?: boolean; secretRef?: string | null },
  ): Promise<string> {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, archived_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        orgId,
        slug,
        `Account ${slug}`,
        opts?.provider ?? "anthropic",
        opts?.secretRef ?? null,
        opts?.licenseStatus ?? "approved",
        opts?.archived ? new Date() : null,
      ],
    );
    return res.rows[0]!.id;
  }

  it("sets, rotates, resolves without caching, clears, and leaves zero plaintext anywhere in DB/audit/logs", async () => {
    const acctA = await insertAccount(orgAId, "acct-a-db");
    const secretKey1 = makeTestKey("alpha1-hint");
    const secretKey2 = makeTestKey("alpha2-rot8");
    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };

    const logMessages: string[] = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation((msg: unknown) => {
      logMessages.push(String(msg));
    });
    const errSpy = vi.spyOn(Logger.prototype, "error").mockImplementation((msg: unknown) => {
      logMessages.push(String(msg));
    });
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation((msg: unknown) => {
      logMessages.push(String(msg));
    });

    try {
      const setRes = await setProviderSecret(
        pool,
        { orgId: orgAId, providerAccountId: acctA, apiKey: secretKey1, actorGithubUserId: actorGithubId },
        { env },
      );
      expect(setRes.action).toBe("provider.secret_set");
      expect(setRes.keyHint).toBe(secretKey1.slice(-4));
      expect(setRes.kekVersion).toBe(1);

      const acctRow = await pool.query<{ secret_ref: string | null }>(
        "SELECT secret_ref FROM provider_accounts WHERE id = $1",
        [acctA],
      );
      expect(acctRow.rows[0]?.secret_ref).toBe(`db:${setRes.secretId}`);

      const resolved1 = await resolveProviderAccountSecret(pool, orgAId, acctA, { env });
      expect(resolved1).toEqual({ ok: true, apiKey: secretKey1, providerAccountId: acctA });

      // Add v2 KEK and rotate; resolver reflects new key immediately (no cache)
      const k2 = randomBytes(32).toString("hex");
      fs.writeFileSync(path.join(kekDir, "aidev-kek-v2"), `${k2}\n`, { mode: 0o400 });
      const envV2 = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "2" };

      const rotRes = await setProviderSecret(
        pool,
        { orgId: orgAId, providerAccountId: acctA, apiKey: secretKey2, actorGithubUserId: actorGithubId },
        { env: envV2 },
      );
      expect(rotRes.action).toBe("provider.secret_rotated");
      expect(rotRes.secretId).toBe(setRes.secretId);
      expect(rotRes.kekVersion).toBe(2);
      expect(rotRes.keyHint).toBe(secretKey2.slice(-4));

      const resolved2 = await resolveProviderAccountSecret(pool, orgAId, acctA, { env: envV2 });
      expect(resolved2).toEqual({ ok: true, apiKey: secretKey2, providerAccountId: acctA });

      // Scan EVERY table in public schema for plaintext key leakage
      const tablesRes = await pool.query<{ table_name: string }>(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
      );
      for (const { table_name } of tablesRes.rows) {
        const dump = await pool.query(`SELECT row_to_json(t)::text AS row_text FROM "${table_name}" t`);
        for (const r of dump.rows) {
          expect(r.row_text).not.toContain(secretKey1);
          expect(r.row_text).not.toContain(secretKey2);
        }
      }

      // Audit events contain expected metadata and no plaintext keys
      const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata
           FROM audit_events
          WHERE action IN ('provider.secret_set', 'provider.secret_rotated')
          ORDER BY id`,
      );
      expect(audits.rows).toEqual([
        {
          action: "provider.secret_set",
          metadata: { account_id: acctA, provider: "anthropic", key_hint: secretKey1.slice(-4), kek_version: 1 },
        },
        {
          action: "provider.secret_rotated",
          metadata: { account_id: acctA, provider: "anthropic", key_hint: secretKey2.slice(-4), kek_version: 2 },
        },
      ]);

      // Clear deletes provider_secrets row, clears secret_ref, audits provider.secret_cleared
      const clearRes = await clearProviderSecret(pool, {
        orgId: orgAId,
        providerAccountId: acctA,
        actorGithubUserId: actorGithubId,
      });
      expect(clearRes).toEqual({
        accountId: acctA,
        orgId: orgAId,
        provider: "anthropic",
        status: "missing",
        clearedSecretId: setRes.secretId,
      });
      const afterClear = await resolveProviderAccountSecret(pool, orgAId, acctA, { env: envV2 });
      expect(afterClear).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_missing" });

      const clearedAudit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        "SELECT action, metadata FROM audit_events WHERE action = 'provider.secret_cleared'",
      );
      expect(clearedAudit.rows).toHaveLength(1);
      expect(clearedAudit.rows[0]?.metadata).toEqual({
        account_id: acctA,
        provider: "anthropic",
        key_hint: secretKey2.slice(-4),
        kek_version: 2,
      });

      const joinedLogs = logMessages.join("\n");
      expect(joinedLogs).not.toContain(secretKey1);
      expect(joinedLogs).not.toContain(secretKey2);
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      warnSpy.mockRestore();
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("blocks copying ciphertext between accounts (same org or cross-org) and blocks cross-org secret_ref", async () => {
    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };
    try {
      const acctA1 = await insertAccount(orgAId, "acct-a1");
      const acctA2 = await insertAccount(orgAId, "acct-a2");
      const acctB1 = await insertAccount(orgBId, "acct-b1");
      const secretKey = makeTestKey("copy-attack");

      const setA1 = await setProviderSecret(
        pool,
        { orgId: orgAId, providerAccountId: acctA1, apiKey: secretKey, actorGithubUserId: actorGithubId },
        { env },
      );

      // Copy acctA1's ciphertext/nonce/auth_tag/wrapped_dek into acctA2 (same org)
      const copiedSameOrg = await pool.query<{ id: string }>(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         SELECT org_id, $2, ciphertext, nonce, auth_tag, wrapped_dek, kek_version, key_hint, created_by_github_user_id
           FROM provider_secrets
          WHERE id = $1
         RETURNING id`,
        [setA1.secretId, acctA2],
      );
      await pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [
        acctA2,
        `db:${copiedSameOrg.rows[0]!.id}`,
      ]);

      const resSameOrg = await resolveProviderAccountSecret(pool, orgAId, acctA2, { env });
      expect(resSameOrg).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_decrypt_failed" });

      // Copy acctA1's ciphertext into acctB1 (cross-org)
      const copiedCrossOrg = await pool.query<{ id: string }>(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         SELECT $2, $3, ciphertext, nonce, auth_tag, wrapped_dek, kek_version, key_hint, created_by_github_user_id
           FROM provider_secrets
          WHERE id = $1
         RETURNING id`,
        [setA1.secretId, orgBId, acctB1],
      );
      await pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [
        acctB1,
        `db:${copiedCrossOrg.rows[0]!.id}`,
      ]);

      const resCrossOrg = await resolveProviderAccountSecret(pool, orgBId, acctB1, { env });
      expect(resCrossOrg).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_decrypt_failed" });

      // Clear acctA1's pointer (secret row remains), then point acctB1 at acctA1's secret_ref ->
      // WHERE id=$1 AND org_id=$2 AND provider_account_id=$3 rejects
      await pool.query("UPDATE provider_accounts SET secret_ref = NULL WHERE id = $1", [acctA1]);
      await pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [acctB1, `db:${setA1.secretId}`]);
      const resCrossRef = await resolveProviderAccountSecret(pool, orgBId, acctB1, { env });
      expect(resCrossRef).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_missing" });
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("fails closed on wrong KEK or missing KEK while app startup and env:/file: accounts continue working", async () => {
    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };
    try {
      const acctDb = await insertAccount(orgBId, "acct-b-db");
      const envKey = makeTestKey("env-works");
      const acctEnv = await insertAccount(orgBId, "acct-b-env", {
        secretRef: "env:AIDEV_SECRET_ANTHROPIC_ORG_B_ENV",
      });
      const dbKey = makeTestKey("db-secret");

      await setProviderSecret(
        pool,
        { orgId: orgBId, providerAccountId: acctDb, apiKey: dbKey, actorGithubUserId: actorGithubId },
        { env },
      );

      // Wrong KEK content at v1 -> secret_decrypt_failed
      const wrongKekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-wrong-kek-"));
      try {
        fs.writeFileSync(path.join(wrongKekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, {
          mode: 0o400,
        });
        const wrongRes = await resolveProviderAccountSecret(pool, orgBId, acctDb, {
          env: { PROVIDER_SECRET_KEK_DIR: wrongKekDir, PROVIDER_SECRET_KEK_CURRENT: "1" },
        });
        expect(wrongRes).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_decrypt_failed" });
      } finally {
        fs.rmSync(wrongKekDir, { recursive: true, force: true });
      }

      // Missing KEK file / missing config -> secret_store_unavailable for db:, env: still works, app boots
      fs.rmSync(path.join(kekDir, "aidev-kek-v1"));
      const missingFileRes = await resolveProviderAccountSecret(pool, orgBId, acctDb, { env });
      expect(missingFileRes).toEqual({ ok: false, code: "provider_key_unavailable", reason: "secret_store_unavailable" });

      const unconfiguredRes = await resolveProviderAccountSecret(pool, orgBId, acctDb, {
        env: {},
      });
      expect(unconfiguredRes).toEqual({
        ok: false,
        code: "provider_key_unavailable",
        reason: "secret_store_unavailable",
      });

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgBId, providerAccountId: acctDb, apiKey: dbKey, actorGithubUserId: actorGithubId },
          { env: {} },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "secret_store_unavailable" }));

      // env: still works even when KEK is missing
      const envRes = await resolveProviderAccountSecret(pool, orgBId, acctEnv, {
        env: { AIDEV_SECRET_ANTHROPIC_ORG_B_ENV: envKey },
      });
      expect(envRes).toEqual({ ok: true, apiKey: envKey, providerAccountId: acctEnv });

      // Non-default org does not fall back to default key when db: fails closed
      await expect(
        resolveCodingProviderKey(
          pool,
          {
            orgId: orgBId,
            providerAccountId: acctDb,
            defaultApiKey: makeTestKey("default"),
            defaultBudgetOrg: "org-test-a",
          },
          { env: {} },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "provider_key_unavailable" }));

      // App still starts cleanly without KEK configuration
      const app = await createApp({
        pool,
        config: testConfig({ providerSecretKek: { dir: null, currentVersion: null } }),
      });
      await app.close();
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("rejects cross-org, unsupported-provider, assisted, unapproved, prohibited, and archived accounts on setProviderSecret", async () => {
    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };
    try {
      const acctB = await insertAccount(orgBId, "acct-b-approved");
      // GEM-2: google is a store provider now; openai is not. A google account in `assisted` mode holds no key.
      const acctOpenai = await insertAccount(orgAId, "acct-openai", { provider: "openai" });
      const acctGoogleAssisted = await insertAccount(orgAId, "acct-google-assisted", { provider: "google" });
      await pool.query("UPDATE provider_accounts SET usage_mode = 'assisted' WHERE id = $1", [acctGoogleAssisted]);
      const acctUnverified = await insertAccount(orgAId, "acct-unverified", { licenseStatus: "unverified" });
      const acctProhibited = await insertAccount(orgAId, "acct-prohibited", { licenseStatus: "prohibited" });
      const acctArchived = await insertAccount(orgAId, "acct-archived", { archived: true });
      const key = makeTestKey("rejections");

      // Cross-org: orgA actor trying to set secret on orgB's account
      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctB, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "account_not_found" }));

      await expect(
        clearProviderSecret(pool, {
          orgId: orgAId,
          providerAccountId: acctB,
          actorGithubUserId: actorGithubId,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: "account_not_found" }));

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctOpenai, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "provider_mismatch" }));

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctGoogleAssisted, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "usage_mode_assisted" }));

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctUnverified, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "license_not_approved" }));

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctProhibited, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "license_not_approved" }));

      await expect(
        setProviderSecret(
          pool,
          { orgId: orgAId, providerAccountId: acctArchived, apiKey: key, actorGithubUserId: actorGithubId },
          { env },
        ),
      ).rejects.toThrowError(expect.objectContaining({ code: "account_archived" }));

      const count = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_secrets");
      expect(count.rows[0]?.n).toBe(0);
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("wires db: resolution through ClaudeCodingAdapter using config.providerSecretKek", async () => {
    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };
    try {
      await setOrgBudget(pool, {
        orgSlug: "org-test-b",
        provider: "anthropic",
        monthlyBudgetUsdMicros: 50_000_000n,
        githubUserId: actorGithubId,
      });
      const acctB = await insertAccount(orgBId, "acct-b-coding");
      const dbKey = makeTestKey("coding-adapter");
      await setProviderSecret(
        pool,
        { orgId: orgBId, providerAccountId: acctB, apiKey: dbKey, actorGithubUserId: actorGithubId },
        { env },
      );

      const usedKeys: string[] = [];
      const adapter = new ClaudeCodingAdapter(
        pool,
        testConfig({
          claudeManager: { enabled: true, apiKey: makeTestKey("default"), monthlyBudgetUsd: 100 },
          defaultBudgetOrg: "org-test-a",
          providerSecretKek: { dir: kekDir, currentVersion: 1 },
        }),
        {
          clientFactory: (apiKey) => {
            usedKeys.push(apiKey);
            return makeFakeClient();
          },
        },
      );

      const proposal = await adapter.proposePatch(
        orgBId,
        {
          taskTitle: "Test",
          taskDescription: "Update constant",
          files: [{ path: "src/utils.ts", content: "export const a = 1;" }],
        },
        { providerAccountId: acctB },
      );
      expect(proposal.summary).toBe("Updated utils");
      expect(usedKeys).toEqual([dbKey]);
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("keeps db: resolver working with KEK v2 after rewrapping 3 v1 records and removing KEK v1 (SEC-4)", async () => {
    const kek2Hex = randomBytes(32).toString("hex");
    fs.writeFileSync(path.join(kekDir, "aidev-kek-v2"), `${kek2Hex}\n`, { mode: 0o400 });
    const envV1 = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "1" };

    try {
      const a1 = await insertAccount(orgAId, "acct-rewrap-1");
      const a2 = await insertAccount(orgAId, "acct-rewrap-2");
      const a3 = await insertAccount(orgBId, "acct-rewrap-3");
      const k1 = makeTestKey("rewrap-1");
      const k2 = makeTestKey("rewrap-2");
      const k3 = makeTestKey("rewrap-3");

      await setProviderSecret(
        pool,
        { orgId: orgAId, providerAccountId: a1, apiKey: k1, actorGithubUserId: actorGithubId },
        { env: envV1 },
      );
      await setProviderSecret(
        pool,
        { orgId: orgAId, providerAccountId: a2, apiKey: k2, actorGithubUserId: actorGithubId },
        { env: envV1 },
      );
      await setProviderSecret(
        pool,
        { orgId: orgBId, providerAccountId: a3, apiKey: k3, actorGithubUserId: actorGithubId },
        { env: envV1 },
      );

      const envV2 = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "2" };
      const res = await rewrapProviderSecrets(
        pool,
        { toKekVersion: 2, actorGithubUserId: actorGithubId },
        { env: envV2 },
      );
      expect(res.rewrappedCount).toBe(3);
      expect(res.remainingCount).toBe(0);
      expect(res.countsByVersion).toEqual({ 2: 3 });

      // Remove old KEK v1 from disk; resolver must still resolve all 3 accounts using KEK v2
      fs.rmSync(path.join(kekDir, "aidev-kek-v1"));
      await expect(resolveProviderAccountSecret(pool, orgAId, a1, { env: envV2 })).resolves.toEqual({
        ok: true,
        apiKey: k1,
        providerAccountId: a1,
      });
      await expect(resolveProviderAccountSecret(pool, orgAId, a2, { env: envV2 })).resolves.toEqual({
        ok: true,
        apiKey: k2,
        providerAccountId: a2,
      });
      await expect(resolveProviderAccountSecret(pool, orgBId, a3, { env: envV2 })).resolves.toEqual({
        ok: true,
        apiKey: k3,
        providerAccountId: a3,
      });
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });
});
