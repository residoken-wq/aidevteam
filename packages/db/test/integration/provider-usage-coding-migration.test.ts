import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration provider_usage_coding (P4-10)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  beforeEach(() => resetSchema(pool));
  afterAll(() => pool.end());

  it("applies migrations up → down → up cleanly (finding migration by name)", async () => {
    const all = loadMigrations();
    const targetMigration = all.find((m) => m.name === "provider_usage_coding");
    expect(targetMigration).toBeDefined();

    const versions = all.map((m) => m.version);
    const targetVersion = targetMigration!.version;
    const targetIdx = versions.indexOf(targetVersion);
    expect(targetIdx).toBeGreaterThanOrEqual(0);

    // Initial migrate up
    const applied = await migrateUp(pool);
    expect(applied).toEqual(versions);

    // Seed test org
    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('test-org', 'Test Org') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    // Verify purpose = 'coding_patch' is accepted
    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-opus-5-5', 'coding_patch', 'reserved', 100000)
       RETURNING id`,
      [orgId],
    );
    expect(insertRes.rows[0]?.id).toBeDefined();

    // Verify invalid purpose is rejected
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-opus-5-5', 'invalid_purpose', 1000)`,
        [orgId],
      ),
    ).rejects.toThrow();

    // Attempting to migrate down while a coding_patch row exists must be blocked (RAISE EXCEPTION)
    const stepsDown = versions.length - targetIdx;
    await expect(migrateDown(pool, stepsDown)).rejects.toThrow(
      /provider_usage contains coding_patch records/,
    );

    // Verify data was NOT deleted or altered
    const countCheck = await pool.query<{ count: string }>(
      "SELECT count(*)::text as count FROM provider_usage WHERE purpose = 'coding_patch'",
    );
    expect(countCheck.rows[0]?.count).toBe("1");

    // Remove the coding_patch row (temporarily disable append-only trigger for test cleanup)
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DELETE FROM provider_usage WHERE purpose = 'coding_patch'");
    await pool.query(`
      CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
        FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
    `);

    // Now migrate down should succeed (recompute remaining steps above targetIdx since earlier migrateDown may have reverted newer migrations)
    const appliedAfter = await pool.query<{ version: string }>("SELECT version FROM schema_migrations ORDER BY version");
    const remainingDown = appliedAfter.rows.length - targetIdx;
    const rolledBack = await migrateDown(pool, remainingDown);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    // After reverting 0023, coding_patch must now be rejected by the old constraint
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-opus-5-5', 'coding_patch', 'reserved', 100000)`,
        [orgId],
      ),
    ).rejects.toThrow();

    // Re-apply migrations
    const reApplied = await migrateUp(pool);
    expect(reApplied).toEqual(versions.slice(targetIdx));

    // Re-verify purpose = 'coding_patch' is accepted again
    const reInsert = await pool.query<{ id: string }>(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-opus-5-5', 'coding_patch', 'reserved', 100000)
       RETURNING id`,
      [orgId],
    );
    expect(reInsert.rows[0]?.id).toBeDefined();
  });
});
