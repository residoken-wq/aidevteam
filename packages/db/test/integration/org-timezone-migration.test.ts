import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration 0056_org_timezone (MO-09)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const allMigrations = loadMigrations();
  const target = allMigrations.find((m) => m.name === "org_timezone");
  if (!target) throw new Error("org_timezone migration not found");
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

  it("applies up → down → up, sets default on existing orgs, and enforces CHECK constraint", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    // Roll back 0056 so we can insert a pre-0056 org row, then re-apply 0056
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    await pool.query("INSERT INTO orgs (slug, name) VALUES ('legacy-org', 'Legacy Org')");

    // Apply 0056
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);

    const orgRes = await pool.query<{ timezone: string }>(
      "SELECT timezone FROM orgs WHERE slug = 'legacy-org'",
    );
    expect(orgRes.rows[0]?.timezone).toBe("Asia/Ho_Chi_Minh");

    // Valid timezones succeed
    await pool.query("UPDATE orgs SET timezone = 'UTC' WHERE slug = 'legacy-org'");
    await pool.query("UPDATE orgs SET timezone = 'America/Argentina/Buenos_Aires' WHERE slug = 'legacy-org'");

    // Invalid timezones rejected by CHECK constraint
    for (const badTz of ["", "../etc", "A".repeat(65), "Invalid", "Asia / Ho_Chi_Minh"]) {
      await expect(
        pool.query("UPDATE orgs SET timezone = $1 WHERE slug = 'legacy-org'", [badTz]),
      ).rejects.toThrow(/orgs_timezone_check/);
    }

    // Roll back 0056
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const colAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'orgs' AND column_name = 'timezone'
       ) AS exists`,
    );
    expect(colAfterDown.rows[0]?.exists).toBe(false);

    // Re-apply 0056
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    const orgResAfterReup = await pool.query<{ timezone: string }>(
      "SELECT timezone FROM orgs WHERE slug = 'legacy-org'",
    );
    expect(orgResAfterReup.rows[0]?.timezone).toBe("Asia/Ho_Chi_Minh");
  });
});
