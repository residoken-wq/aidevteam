import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration provider_usage (P4-09)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "provider_usage");
  if (!target) throw new Error("provider_usage migration not found");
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

  it("applies migrations up → down → up cleanly (finding migration by name)", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);

    // Initial migrate up
    const applied = await migrateUp(pool, migDir);
    expect(applied).toEqual(versions);

    // Verify columns exist
    const cols = await pool.query<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable
         FROM information_schema.columns
        WHERE table_name = 'provider_usage'
        ORDER BY column_name`,
    );
    const colNames = cols.rows.map((c) => c.column_name);
    expect(colNames).toContain("id");
    expect(colNames).toContain("org_id");
    expect(colNames).toContain("provider");
    expect(colNames).toContain("model");
    expect(colNames).toContain("purpose");
    expect(colNames).toContain("status");
    expect(colNames).toContain("reserved_usd_micros");
    expect(colNames).toContain("cost_usd_micros");
    expect(colNames).toContain("input_tokens");
    expect(colNames).toContain("output_tokens");
    expect(colNames).toContain("cache_read_tokens");
    expect(colNames).toContain("cache_write_tokens");
    expect(colNames).toContain("request_id");
    expect(colNames).toContain("created_at");
    expect(colNames).toContain("finished_at");

    // Roll back migration provider_usage
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    // Verify table dropped
    const checkTable = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'provider_usage'
       ) AS exists`,
    );
    expect(checkTable.rows[0]!.exists).toBe(false);

    // Re-apply migrations
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);

    // Verify table exists again
    const checkTableRe = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'provider_usage'
       ) AS exists`,
    );
    expect(checkTableRe.rows[0]!.exists).toBe(true);
  });

  it("enforces append-only trigger: prevents DELETE and illegal UPDATEs", async () => {
    await migrateUp(pool, migDir);

    // Seed test org
    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('test-org', 'Test Org') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    // 1. Insert row in 'reserved' status
    const insertRes = await pool.query<{ id: string }>(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', 'reserved', 100000)
       RETURNING id`,
      [orgId],
    );
    const usageId = insertRes.rows[0]!.id;

    // 2. DELETE is blocked
    await expect(
      pool.query("DELETE FROM provider_usage WHERE id = $1", [usageId]),
    ).rejects.toThrow(/append-only: DELETE is not allowed/);

    // 3. TRUNCATE is blocked
    await expect(
      pool.query("TRUNCATE TABLE provider_usage"),
    ).rejects.toThrow(/append-only/);

    // 4. Updating immutable field (e.g. org_id or provider or purpose) is blocked
    await expect(
      pool.query(
        "UPDATE provider_usage SET purpose = 'manager_review' WHERE id = $1",
        [usageId],
      ),
    ).rejects.toThrow(/immutable fields cannot be updated/);

    // 5. Updating to invalid status (e.g. directly to 'other') is blocked
    await expect(
      pool.query(
        "UPDATE provider_usage SET status = 'cancelled' WHERE id = $1",
        [usageId],
      ),
    ).rejects.toThrow();

    // 6. Valid transition: reserved -> completed
    await pool.query(
      `UPDATE provider_usage
          SET status = 'completed',
              cost_usd_micros = 85000,
              input_tokens = 100,
              output_tokens = 50,
              finished_at = now()
        WHERE id = $1`,
      [usageId],
    );

    // 7. Modifying a completed row is blocked
    await expect(
      pool.query(
        "UPDATE provider_usage SET cost_usd_micros = 90000 WHERE id = $1",
        [usageId],
      ),
    ).rejects.toThrow(/transition from completed/);

    // 8. Reserved -> failed is allowed
    const failRow = await pool.query<{ id: string }>(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_review', 'reserved', 50000)
       RETURNING id`,
      [orgId],
    );
    const failId = failRow.rows[0]!.id;

    await pool.query(
      `UPDATE provider_usage
          SET status = 'failed',
              cost_usd_micros = 0,
              finished_at = now()
        WHERE id = $1`,
      [failId],
    );

    // 9. Modifying a failed row is blocked
    await expect(
      pool.query(
        "UPDATE provider_usage SET status = 'completed' WHERE id = $1",
        [failId],
      ),
    ).rejects.toThrow(/transition from failed/);
  });

  it("enforces column check constraints", async () => {
    await migrateUp(pool, migDir);

    const orgRes = await pool.query<{ id: string }>(
      "INSERT INTO orgs (slug, name) VALUES ('test-org-2', 'Test Org 2') RETURNING id",
    );
    const orgId = orgRes.rows[0]!.id;

    // provider must be 'anthropic'
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'openai', 'claude-opus-5-5', 'manager_plan', 1000)`,
        [orgId],
      ),
    ).rejects.toThrow();

    // purpose must be manager_plan or manager_review
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-opus-5-5', 'random_purpose', 1000)`,
        [orgId],
      ),
    ).rejects.toThrow();

    // negative reserved_usd_micros rejected
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-opus-5-5', 'manager_plan', -10)`,
        [orgId],
      ),
    ).rejects.toThrow();
  });
});
