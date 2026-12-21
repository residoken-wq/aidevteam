import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const VALID_SHA = "a".repeat(64);
const VALID_SHA_2 = "b".repeat(64);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration github_webhook_deliveries (P5-02)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "github_webhook_deliveries");
  if (!target) throw new Error("github_webhook_deliveries migration not found");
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

  it("applies migrations up -> down -> up cleanly (finding migration by name)", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);

    // Initial migrate up
    const applied = await migrateUp(pool, migDir);
    expect(applied).toEqual(versions);

    // Verify columns and received_at index exist
    const cols = await pool.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_name = 'github_webhook_deliveries'`,
    );
    const colNames = cols.rows.map((c) => c.column_name);
    expect(colNames).toEqual(
      expect.arrayContaining([
        "id",
        "delivery_id",
        "body_sha256",
        "event",
        "action",
        "installation_id",
        "hook_id",
        "status",
        "payload",
        "received_at",
      ]),
    );

    const idx = await pool.query<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE tablename = 'github_webhook_deliveries'`,
    );
    expect(idx.rows.some((r) => r.indexname === "github_webhook_deliveries_received_at_idx")).toBe(true);

    // Roll back migration github_webhook_deliveries
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    const checkDropped = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'github_webhook_deliveries'
       ) AS exists`,
    );
    expect(checkDropped.rows[0]!.exists).toBe(false);

    // Re-apply migrations
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);

    const checkRestored = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables WHERE table_name = 'github_webhook_deliveries'
       ) AS exists`,
    );
    expect(checkRestored.rows[0]!.exists).toBe(true);
  });

  it("enforces status CHECK, 64-char hex CHECK on body_sha256, and unique keys", async () => {
    await migrateUp(pool, migDir);

    // Valid received + ignored rows
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'ping', 'received', '{"zen":"keep it logically awesome"}')`,
      ["11111111-1111-1111-1111-111111111111", VALID_SHA],
    );
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'star', 'ignored', NULL)`,
      ["22222222-2222-2222-2222-222222222222", VALID_SHA_2],
    );

    // Invalid status rejected
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status)
         VALUES ($1, $2, 'ping', 'processed')`,
        ["33333333-3333-3333-3333-333333333333", "c".repeat(64)],
      ),
    ).rejects.toThrow();

    // Invalid body_sha256 (wrong length, uppercase, non-hex) rejected
    for (const badSha of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "z".repeat(64)]) {
      await expect(
        pool.query(
          `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status)
           VALUES ($1, $2, 'ping', 'received')`,
          ["44444444-4444-4444-4444-444444444444", badSha],
        ),
      ).rejects.toThrow();
    }

    // Duplicate delivery_id rejected
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status)
         VALUES ($1, $2, 'ping', 'received')`,
        ["11111111-1111-1111-1111-111111111111", "d".repeat(64)],
      ),
    ).rejects.toThrow();

    // Duplicate body_sha256 rejected
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status)
         VALUES ($1, $2, 'ping', 'received')`,
        ["55555555-5555-5555-5555-555555555555", VALID_SHA],
      ),
    ).rejects.toThrow();
  });
});
