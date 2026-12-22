import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createOrg } from "../../src/admin";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration 0054_provider_secret_ref_nullable (MO-06b)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const allMigrations = loadMigrations();
  const target = allMigrations.find((m) => m.name === "provider_secret_ref_nullable");
  if (!target) throw new Error("provider_secret_ref_nullable migration not found");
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

  it("drops NOT NULL, preserves CHECK on non-NULL values, blocks down when NULL exists, and rolls back cleanly once NULLs are resolved (up -> down -> up)", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const col = await pool.query<{ is_nullable: string }>(
      `SELECT is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'provider_accounts'
          AND column_name = 'secret_ref'`,
    );
    expect(col.rows[0]?.is_nullable).toBe("YES");

    const orgAId = await createOrg(pool, "alpha-test", "Alpha Test");
    const orgBId = await createOrg(pool, "beta-test", "Beta Test");

    // Multiple NULL secret_ref rows are allowed (partial unique index ignores NULL)
    const acctA = (
      await pool.query<{ id: string; secret_ref: string | null }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider)
         VALUES ($1, 'acct-alpha', 'Alpha Account', 'anthropic')
         RETURNING id, secret_ref`,
        [orgAId],
      )
    ).rows[0]!;
    expect(acctA.secret_ref).toBeNull();

    const acctB = (
      await pool.query<{ id: string; secret_ref: string | null }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
         VALUES ($1, 'acct-beta', 'Beta Account', 'anthropic', NULL)
         RETURNING id, secret_ref`,
        [orgBId],
      )
    ).rows[0]!;
    expect(acctB.secret_ref).toBeNull();

    // Existing CHECK constraint still rejects invalid non-NULL secret_ref values
    const fakeKey = ["sk", "-ant-api03-", "FAKE".repeat(6)].join("");
    await expect(
      pool.query(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
         VALUES ($1, 'acct-bad', 'Bad Account', 'anthropic', $2)`,
        [orgAId, fakeKey],
      ),
    ).rejects.toThrow(/check constraint/);

    await expect(
      pool.query(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
         VALUES ($1, 'acct-env-bad', 'Bad Env Account', 'anthropic', 'env:DATABASE_URL')`,
        [orgAId],
      ),
    ).rejects.toThrow(/check constraint/);

    // Down migration must fail explicitly when any NULL secret_ref row exists
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/NULL secret_ref/i);

    // Confirm column is still nullable and NULL rows were NOT backfilled
    const stillNull = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM provider_accounts WHERE secret_ref IS NULL",
    );
    expect(stillNull.rows[0]?.n).toBe(2);

    // Populate non-NULL refs, then down migration succeeds and restores NOT NULL
    await pool.query(
      "UPDATE provider_accounts SET secret_ref = 'env:AIDEV_SECRET_ANTHROPIC_ALPHA_TEST' WHERE id = $1",
      [acctA.id],
    );
    await pool.query(
      "UPDATE provider_accounts SET secret_ref = 'env:AIDEV_SECRET_ANTHROPIC_BETA_TEST' WHERE id = $1",
      [acctB.id],
    );

    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const colAfterDown = await pool.query<{ is_nullable: string }>(
      `SELECT is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'provider_accounts'
          AND column_name = 'secret_ref'`,
    );
    expect(colAfterDown.rows[0]?.is_nullable).toBe("NO");

    // Re-apply 0054 cleanly
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    const colAfterReUp = await pool.query<{ is_nullable: string }>(
      `SELECT is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'provider_accounts'
          AND column_name = 'secret_ref'`,
    );
    expect(colAfterReUp.rows[0]?.is_nullable).toBe("YES");
  });
});
