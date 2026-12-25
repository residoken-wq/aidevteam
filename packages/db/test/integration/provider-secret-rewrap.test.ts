import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rewrapProviderSecrets } from "../../src/admin";
import { migrateUp } from "../../src/migrate";
import { decryptProviderSecret, encryptProviderSecret } from "../../src/provider-secret-envelope";
import { resetSchema, testPool } from "./helpers";

const makeTestKey = (tag: string) => ["sk", "ant", "test"].join("-") + "-" + tag + "-" + "k".repeat(24);

describe("provider secret rewrap CLI & admin (SEC-4)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let kekDir: string;
  let orgAId: string;
  let orgBId: string;
  const actorGithubId = 900000501;
  const nonAllowlistedGithubId = 900000599;

  beforeAll(async () => {
    pool = testPool();
    await resetSchema(pool);
    await migrateUp(pool);
  });

  beforeEach(async () => {
    kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-sec4-kek-"));

    await pool.query("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events");
    await pool.query("TRUNCATE TABLE audit_events");
    await pool.query(`
      CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
    `);
    await pool.query("DELETE FROM provider_secrets");
    await pool.query("DELETE FROM provider_accounts");
    await pool.query("DELETE FROM orgs");
    await pool.query("DELETE FROM user_allowlist");

    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01')", [
      actorGithubId,
    ]);
    orgAId = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('sec4-org-a', 'SEC4 Org A') RETURNING id")
    ).rows[0]!.id;
    orgBId = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('sec4-org-b', 'SEC4 Org B') RETURNING id")
    ).rows[0]!.id;
  });

  afterAll(async () => {
    await pool?.end();
  });

  function writeKekFile(version: number, keyBytes: Buffer): void {
    fs.writeFileSync(path.join(kekDir, `aidev-kek-v${version}`), `${keyBytes.toString("hex")}\n`, {
      mode: 0o400,
    });
  }

  async function seedSecret(
    orgId: string,
    slug: string,
    kekVersion: number,
    kek: Buffer,
    plaintext: string,
  ): Promise<{ accountId: string; secretId: string }> {
    const accountId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status)
         VALUES ($1, $2, $3, 'anthropic', 'approved')
         RETURNING id`,
        [orgId, slug, `Account ${slug}`],
      )
    ).rows[0]!.id;
    const enc = encryptProviderSecret({
      plaintext,
      orgId,
      providerAccountId: accountId,
      kekVersion,
      kek,
    });
    const secretId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          orgId,
          accountId,
          enc.ciphertext,
          enc.nonce,
          enc.authTag,
          enc.wrappedDek,
          enc.kekVersion,
          plaintext.slice(-4),
          actorGithubId,
        ],
      )
    ).rows[0]!.id;
    await pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [accountId, `db:${secretId}`]);
    return { accountId, secretId };
  }

  it("rewraps 3 v1 records to v2 via admin CLI, writes batch audits, and is idempotent on rerun", async () => {
    const kek1 = randomBytes(32);
    const kek2 = randomBytes(32);
    writeKekFile(1, kek1);
    writeKekFile(2, kek2);

    const key1 = makeTestKey("one-1");
    const key2 = makeTestKey("two-2");
    const key3 = makeTestKey("three-3");
    const s1 = await seedSecret(orgAId, "acct-1", 1, kek1, key1);
    const s2 = await seedSecret(orgAId, "acct-2", 1, kek1, key2);
    const s3 = await seedSecret(orgBId, "acct-3", 1, kek1, key3);

    const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
    const cliEnv = {
      ...process.env,
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      PROVIDER_SECRET_KEK_DIR: kekDir,
      PROVIDER_SECRET_KEK_CURRENT: "2",
    };

    try {
      // --dry-run counts without modifying DB or writing audit
      const dryOut = execFileSync(
        process.execPath,
        [cliPath, "provider", "secret", "rewrap", "--to-kek", "2", String(actorGithubId), "--dry-run"],
        { env: cliEnv, encoding: "utf8" },
      );
      expect(dryOut).toContain("dry_run=true");
      expect(dryOut).toContain("rewrapped=0");
      expect(dryOut).toContain("remaining=3");
      expect(dryOut).toContain("by_version=v1:3");

      const beforeRows = await pool.query<{ kek_version: number; rotated_at: Date | null }>(
        "SELECT kek_version, rotated_at FROM provider_secrets ORDER BY id",
      );
      expect(beforeRows.rows.every((r) => r.kek_version === 1 && r.rotated_at === null)).toBe(true);
      expect(
        (await pool.query("SELECT 1 FROM audit_events WHERE action = 'provider.secret_rewrapped'")).rowCount,
      ).toBe(0);

      // Run real rewrap with --batch 2 so 3 rows split into 2 batches
      const runOut = execFileSync(
        process.execPath,
        [cliPath, "provider", "secret", "rewrap", "--to-kek", "2", String(actorGithubId), "--batch", "2"],
        { env: cliEnv, encoding: "utf8" },
      );
      expect(runOut).toContain("dry_run=false");
      expect(runOut).toContain("to_kek=2");
      expect(runOut).toContain("rewrapped=3");
      expect(runOut).toContain("remaining=0");
      expect(runOut).toContain("by_version=v2:3");
      expect(runOut).toContain("remaining_by_version=none");

      // All 3 rows are now at v2 with rotated_at set, decryptable with kek2, and rejected with kek1
      const rows = await pool.query<{
        id: string;
        org_id: string;
        provider_account_id: string;
        ciphertext: Buffer;
        nonce: Buffer;
        auth_tag: Buffer;
        wrapped_dek: Buffer;
        kek_version: number;
        rotated_at: Date | null;
      }>("SELECT * FROM provider_secrets");
      expect(rows.rows).toHaveLength(3);

      const expectedBySecret = new Map([
        [s1.secretId, key1],
        [s2.secretId, key2],
        [s3.secretId, key3],
      ]);
      for (const r of rows.rows) {
        expect(r.kek_version).toBe(2);
        expect(r.rotated_at).toBeInstanceOf(Date);
        const rec = {
          orgId: r.org_id,
          providerAccountId: r.provider_account_id,
          kekVersion: r.kek_version,
          ciphertext: r.ciphertext,
          nonce: r.nonce,
          authTag: r.auth_tag,
          wrappedDek: r.wrapped_dek,
        };
        expect(decryptProviderSecret(rec, kek2)).toBe(expectedBySecret.get(r.id));
        expect(() => decryptProviderSecret(rec, kek1)).toThrow();
      }

      // Audit events: 2 batches (count 2, then count 1), no key/DEK/KEK leaked
      const audits = await pool.query<{
        actor_github_user_id: string;
        metadata: Record<string, unknown>;
      }>(
        "SELECT actor_github_user_id::text, metadata FROM audit_events WHERE action = 'provider.secret_rewrapped' ORDER BY id",
      );
      expect(audits.rows).toHaveLength(2);
      expect(audits.rows[0]).toEqual({
        actor_github_user_id: String(actorGithubId),
        metadata: { source: "cli", from_versions: [1], to_version: 2, count: 2 },
      });
      expect(audits.rows[1]).toEqual({
        actor_github_user_id: String(actorGithubId),
        metadata: { source: "cli", from_versions: [1], to_version: 2, count: 1 },
      });
      const serialized = JSON.stringify(audits.rows);
      expect(serialized).not.toContain(key1);
      expect(serialized).not.toContain(key2);
      expect(serialized).not.toContain(key3);
      expect(serialized).not.toContain(kek1.toString("hex"));
      expect(serialized).not.toContain(kek2.toString("hex"));

      // Second run is idempotent: nothing left to rewrap, no extra audit
      const rerunOut = execFileSync(
        process.execPath,
        [cliPath, "provider", "secret", "rewrap", "--to-kek", "2", String(actorGithubId)],
        { env: cliEnv, encoding: "utf8" },
      );
      expect(rerunOut).toContain("rewrapped=0");
      expect(rerunOut).toContain("remaining=0");
      expect(
        (await pool.query("SELECT 1 FROM audit_events WHERE action = 'provider.secret_rewrapped'")).rowCount,
      ).toBe(2);
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("refuses when an old KEK file in DB is missing, when target KEK is missing, or when actor is not allowlisted", async () => {
    const kek1 = randomBytes(32);
    const kek2 = randomBytes(32);
    const kek3 = randomBytes(32);
    // Write only v2 and v3 to disk — intentionally omit v1!
    writeKekFile(2, kek2);
    writeKekFile(3, kek3);

    await seedSecret(orgAId, "acct-v1", 1, kek1, makeTestKey("old-missing"));
    await seedSecret(orgBId, "acct-v2", 2, kek2, makeTestKey("present-v2"));

    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "3" };

    try {
      // Missing old KEK v1 -> stops and writes NOTHING (even v2 row remains untouched)
      await expect(
        rewrapProviderSecrets(pool, { toKekVersion: 3, actorGithubUserId: actorGithubId }, { env }),
      ).rejects.toThrow(/missing KEK file.*1/);

      const versionsAfterMissing = await pool.query<{ kek_version: number }>(
        "SELECT kek_version FROM provider_secrets ORDER BY kek_version",
      );
      expect(versionsAfterMissing.rows.map((r) => r.kek_version)).toEqual([1, 2]);
      expect(
        (await pool.query("SELECT 1 FROM audit_events WHERE action = 'provider.secret_rewrapped'")).rowCount,
      ).toBe(0);

      // Missing target KEK v4 -> stops and writes nothing
      await expect(
        rewrapProviderSecrets(pool, { toKekVersion: 4, actorGithubUserId: actorGithubId }, { env }),
      ).rejects.toThrow(/target KEK version 4/);

      // Non-allowlisted actor -> refused even on dry-run and real run
      writeKekFile(1, kek1);
      await expect(
        rewrapProviderSecrets(pool, { toKekVersion: 3, actorGithubUserId: nonAllowlistedGithubId }, { env }),
      ).rejects.toThrow(/allowlist/);
      await expect(
        rewrapProviderSecrets(
          pool,
          { toKekVersion: 3, actorGithubUserId: nonAllowlistedGithubId, dryRun: true },
          { env },
        ),
      ).rejects.toThrow(/allowlist/);

      const versionsAfterDeny = await pool.query<{ kek_version: number }>(
        "SELECT kek_version FROM provider_secrets ORDER BY kek_version",
      );
      expect(versionsAfterDeny.rows.map((r) => r.kek_version)).toEqual([1, 2]);
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });

  it("rolls back a failing batch without losing prior batches and succeeds on idempotent retry", async () => {
    const kek1 = randomBytes(32);
    const kek2 = randomBytes(32);
    writeKekFile(1, kek1);
    writeKekFile(2, kek2);

    const s1 = await seedSecret(orgAId, "b-1", 1, kek1, makeTestKey("b1"));
    const s2 = await seedSecret(orgAId, "b-2", 1, kek1, makeTestKey("b2"));
    const s3 = await seedSecret(orgAId, "b-3", 1, kek1, makeTestKey("b3"));
    const s4 = await seedSecret(orgAId, "b-4", 1, kek1, makeTestKey("b4"));

    // Corrupt row 4's ciphertext so batch 2 (rows 3 & 4) fails mid-batch after updating row 3
    const origRow4 = await pool.query<{ ciphertext: Buffer }>(
      "SELECT ciphertext FROM provider_secrets WHERE id = $1",
      [s4.secretId],
    );
    const badCipher = Buffer.from(origRow4.rows[0]!.ciphertext);
    badCipher[0] = (badCipher[0] ?? 0) ^ 0xff;
    await pool.query("UPDATE provider_secrets SET ciphertext = $2 WHERE id = $1", [s4.secretId, badCipher]);

    const env = { PROVIDER_SECRET_KEK_DIR: kekDir, PROVIDER_SECRET_KEK_CURRENT: "2" };
    try {
      await expect(
        rewrapProviderSecrets(pool, { toKekVersion: 2, actorGithubUserId: actorGithubId, batchSize: 2 }, { env }),
      ).rejects.toThrow(/decrypt/);

      // Batch 1 (s1, s2) committed at v2; Batch 2 (s3, s4) rolled back so s3 stays at v1!
      const stateAfterFail = await pool.query<{ id: string; kek_version: number }>(
        "SELECT id, kek_version FROM provider_secrets ORDER BY created_at, id",
      );
      expect(stateAfterFail.rows).toEqual([
        { id: s1.secretId, kek_version: 2 },
        { id: s2.secretId, kek_version: 2 },
        { id: s3.secretId, kek_version: 1 },
        { id: s4.secretId, kek_version: 1 },
      ]);
      expect(
        (await pool.query("SELECT 1 FROM audit_events WHERE action = 'provider.secret_rewrapped'")).rowCount,
      ).toBe(1);

      // Restore s4 ciphertext and rerun -> finishes s3 and s4 cleanly
      await pool.query("UPDATE provider_secrets SET ciphertext = $2 WHERE id = $1", [
        s4.secretId,
        origRow4.rows[0]!.ciphertext,
      ]);
      const retry = await rewrapProviderSecrets(
        pool,
        { toKekVersion: 2, actorGithubUserId: actorGithubId, batchSize: 2 },
        { env },
      );
      expect(retry.rewrappedCount).toBe(2);
      expect(retry.remainingCount).toBe(0);
      expect(retry.countsByVersion).toEqual({ 2: 4 });
      expect(
        (await pool.query("SELECT 1 FROM audit_events WHERE action = 'provider.secret_rewrapped'")).rowCount,
      ).toBe(2);
    } finally {
      fs.rmSync(kekDir, { recursive: true, force: true });
    }
  });
});
