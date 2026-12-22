import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration 0052_org_budgets (MO-05)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const allMigrations = loadMigrations();
  const target = allMigrations.find((m) => m.name === "org_budgets");
  if (!target) throw new Error("org_budgets migration not found");
  const targetVersion = target.version;
  const prevVersion = allMigrations[allMigrations.indexOf(target) - 1]?.version;
  if (!prevVersion) throw new Error("previous migration before org_budgets not found");

  let migDir: string;

  beforeEach(async () => {
    migDir = migDir ?? migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool.end();
  });

  it("applies up → down → up cleanly, adds expected columns/indexes, and does not seed org_budgets from env", async () => {
    process.env.CLAUDE_MANAGER_MONTHLY_BUDGET_USD = "999";
    process.env.DEFAULT_BUDGET_ORG = "org-test-a";
    try {
      const versions = loadMigrations(migDir).map((m) => m.version);
      expect(await migrateUp(pool, migDir)).toEqual(versions);

      const tableCheck = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'org_budgets'
         ) AS exists`,
      );
      expect(tableCheck.rows[0]?.exists).toBe(true);

      const cols = await pool.query<{ table_name: string; column_name: string; is_nullable: string }>(
        `SELECT table_name, column_name, is_nullable
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (
              table_name = 'org_budgets'
              OR (table_name = 'provider_accounts' AND column_name = 'monthly_budget_usd')
              OR (table_name = 'provider_usage' AND column_name IN ('provider_account_id', 'idempotency_key'))
            )
          ORDER BY table_name, column_name`,
      );
      expect(cols.rows).toEqual([
        { table_name: "org_budgets", column_name: "monthly_budget_usd_micros", is_nullable: "NO" },
        { table_name: "org_budgets", column_name: "org_id", is_nullable: "NO" },
        { table_name: "org_budgets", column_name: "provider", is_nullable: "NO" },
        { table_name: "org_budgets", column_name: "timezone", is_nullable: "NO" },
        { table_name: "org_budgets", column_name: "updated_at", is_nullable: "NO" },
        { table_name: "org_budgets", column_name: "updated_by_github_user_id", is_nullable: "YES" },
        { table_name: "provider_accounts", column_name: "monthly_budget_usd", is_nullable: "YES" },
        { table_name: "provider_usage", column_name: "idempotency_key", is_nullable: "YES" },
        { table_name: "provider_usage", column_name: "provider_account_id", is_nullable: "YES" },
      ]);

      // No rows seeded into org_budgets by migration
      const countRes = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM org_budgets");
      expect(countRes.rows[0]?.n).toBe(0);

      // Roll back 0052
      expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
      const tableAfterDown = await pool.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'org_budgets'
         ) AS exists`,
      );
      expect(tableAfterDown.rows[0]?.exists).toBe(false);

      // Re-apply 0052
      expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    } finally {
      delete process.env.CLAUDE_MANAGER_MONTHLY_BUDGET_USD;
      delete process.env.DEFAULT_BUDGET_ORG;
    }
  });

  it("aborts with a clear message (without leaking secret_ref) if duplicate secret_ref exists before migrating", async () => {
    const prevDir = migrationsDirUpTo(prevVersion);
    try {
      await migrateUp(pool, prevDir);

      const org1 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('dup-org-1', 'Dup 1') RETURNING id")).rows[0]!.id;
      const org2 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('dup-org-2', 'Dup 2') RETURNING id")).rows[0]!.id;
      const sharedRef = "env:AIDEV_SECRET_SHARED_DUP_TEST";

      await pool.query(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
         VALUES ($1, 'acct-1', 'Acct 1', 'anthropic', $3),
                ($2, 'acct-1', 'Acct 1', 'anthropic', $3)`,
        [org1, org2, sharedRef],
      );

      let thrown: unknown;
      try {
        await migrateUp(pool, migDir);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(String(thrown)).toMatch(/duplicate secret_ref/i);
      expect(String(thrown)).not.toContain(sharedRef);
    } finally {
      cleanupMigrationsDir(prevDir);
    }
  });

  it("preserves NULL provider_account_id on pre-existing usage rows and enforces unique secret_ref + same-org FK", async () => {
    const prevDir = migrationsDirUpTo(prevVersion);
    try {
      await migrateUp(pool, prevDir);

      const org1 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mig-org-1', 'Mig 1') RETURNING id")).rows[0]!.id;
      const org2 = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('mig-org-2', 'Mig 2') RETURNING id")).rows[0]!.id;

      const pa1 = (
        await pool.query<{ id: string }>(
          `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
           VALUES ($1, 'claude-main', 'Claude 1', 'anthropic', 'env:AIDEV_SECRET_ORG1_KEY') RETURNING id`,
          [org1],
        )
      ).rows[0]!.id;

      const oldUsageId = (
        await pool.query<{ id: string }>(
          `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
           VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', 'completed', 1000) RETURNING id`,
          [org1],
        )
      ).rows[0]!.id;

      await migrateUp(pool, migDir);

      // Existing provider_usage row stays NULL (no guessing)
      const oldUsage = await pool.query<{ provider_account_id: string | null }>(
        "SELECT provider_account_id FROM provider_usage WHERE id = $1",
        [oldUsageId],
      );
      expect(oldUsage.rows[0]?.provider_account_id).toBeNull();

      // Cross-org duplicate secret_ref is blocked by unique index
      await expect(
        pool.query(
          `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref)
           VALUES ($1, 'claude-main', 'Claude 2', 'anthropic', 'env:AIDEV_SECRET_ORG1_KEY')`,
          [org2],
        ),
      ).rejects.toThrow(/unique|duplicate/i);

      // Cross-org provider_account_id on provider_usage is blocked by composite FK
      await expect(
        pool.query(
          `INSERT INTO provider_usage (org_id, provider, provider_account_id, model, purpose, status, reserved_usd_micros)
           VALUES ($1, 'anthropic', $2, 'claude-opus-5-5', 'manager_plan', 'reserved', 1000)`,
          [org2, pa1],
        ),
      ).rejects.toThrow(/foreign key/i);
    } finally {
      cleanupMigrationsDir(prevDir);
    }
  });
});
