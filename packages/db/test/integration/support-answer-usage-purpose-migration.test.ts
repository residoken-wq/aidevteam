import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** P8-03B: migration 0070 (provider_usage purpose 'support_answer'). Fake data only. */
describe("Migration 0070_support_answer_usage_purpose (P8-03B)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "support_answer_usage_purpose");
  if (!target) throw new Error("support_answer_usage_purpose migration not found");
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

  it("applies up → down → up and refuses down while support_answer usage rows exist", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const orgA = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('org-sup-ans-a', 'Org Sup Ans A') RETURNING id",
      )
    ).rows[0]!.id;

    // Allows purpose = 'support_answer'
    await pool.query(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'support_answer', 100)`,
      [orgA],
    );

    // Down fails closed while provider_usage has purpose = 'support_answer'
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/contains support_answer records/);

    // Remove row and revert
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DELETE FROM provider_usage WHERE purpose = 'support_answer'");
    await pool.query(
      `CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
         FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation()`,
    );

    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);

    // Reverted constraint rejects 'support_answer'
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'support_answer', 100)`,
        [orgA],
      ),
    ).rejects.toThrow(/provider_usage_purpose_check/);

    // Re-up restores constraint
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    await pool.query(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'support_answer', 100)`,
      [orgA],
    );
  });
});
