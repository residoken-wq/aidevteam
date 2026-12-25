import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** SEC-1: migration 0059 (provider_secrets table and db:<uuid> secret_ref CHECK constraint). */
describe("Migration 0059_provider_secrets (SEC-1)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "provider_secrets");
  if (!target) throw new Error("provider_secrets migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeEach(async () => {
    migDir = migDir ?? migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("applies up → enforces schema & constraints → blocks down with data → rolls back cleanly after clear → reapplies up", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const orgA = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sec-a', 'Org Sec A') RETURNING id")
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sec-b', 'Org Sec B') RETURNING id")
    ).rows[0]!.id;

    const acctA = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status)
         VALUES ($1, 'claude-a', 'Claude A', 'anthropic', 'approved')
         RETURNING id`,
        [orgA],
      )
    ).rows[0]!.id;

    // Cross-org FK rejected
    await expect(
      pool.query(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1, 'abcd', 900000001)`,
        [orgB, acctA, randomBytes(16), randomBytes(12), randomBytes(16), randomBytes(61)],
      ),
    ).rejects.toThrow(/foreign key/i);

    // Bad nonce length, auth_tag length, key_hint length rejected
    await expect(
      pool.query(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1, 'abcd', 900000001)`,
        [orgA, acctA, randomBytes(16), randomBytes(8), randomBytes(16), randomBytes(61)],
      ),
    ).rejects.toThrow(/check constraint/i);

    await expect(
      pool.query(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1, 'abc', 900000001)`,
        [orgA, acctA, randomBytes(16), randomBytes(12), randomBytes(16), randomBytes(61)],
      ),
    ).rejects.toThrow(/check constraint/i);

    // Valid insert succeeds and db:<uuid> is accepted on provider_accounts
    const secretId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
           kek_version, key_hint, created_by_github_user_id
         )
         VALUES ($1, $2, $3, $4, $5, $6, 1, 'abcd', 900000001)
         RETURNING id`,
        [orgA, acctA, randomBytes(16), randomBytes(12), randomBytes(16), randomBytes(61)],
      )
    ).rows[0]!.id;

    await pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [acctA, `db:${secretId}`]);

    // Malformed db: ref is rejected by CHECK
    await expect(
      pool.query(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
         VALUES ($1, 'claude-bad-db', 'Bad DB', 'anthropic', 'db:not-a-uuid')`,
        [orgA],
      ),
    ).rejects.toThrow(/check constraint/i);

    // Down migration fails closed while provider_secrets or db: refs exist
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/provider_secrets rows exist/);

    await pool.query("DELETE FROM provider_secrets WHERE id = $1", [secretId]);
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/db: secret_ref exist/);

    await pool.query("UPDATE provider_accounts SET secret_ref = NULL WHERE id = $1", [acctA]);
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);

    // After down, db:<uuid> is rejected again by restored CHECK constraint
    await expect(
      pool.query("UPDATE provider_accounts SET secret_ref = $2 WHERE id = $1", [acctA, `db:${secretId}`]),
    ).rejects.toThrow(/check constraint/i);

    // Re-applying up succeeds
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
  }, 120_000);
});
