import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** GEM-2: migration 0061 (provider_accounts.usage_mode, provider_usage.provider allows google). */
describe("Migration 0061_provider_usage_mode_google (GEM-2)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "provider_usage_mode_google");
  if (!target) throw new Error("provider_usage_mode_google migration not found");
  const all = loadMigrations();
  const previous = all[all.findIndex((m) => m.version === target.version) - 1]!;
  let prevDir: string;
  let targetDir: string;

  beforeEach(async () => {
    prevDir = prevDir ?? migrationsDirUpTo(previous.version);
    targetDir = targetDir ?? migrationsDirUpTo(target.version);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(prevDir);
    cleanupMigrationsDir(targetDir);
    await pool.end();
  });

  async function orgId(): Promise<string> {
    return (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('gem2-org', 'Org Giả GEM2') RETURNING id"))
      .rows[0]!.id;
  }

  async function account(org: string, slug: string, provider: string): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider) VALUES ($1, $2, $3, $4) RETURNING id",
        [org, slug, `Acct ${slug}`, provider],
      )
    ).rows[0]!.id;
  }

  const usage = (org: string, provider: string) =>
    pool.query(
      `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros)
       VALUES ($1, $2, 'test-model', 'coding_patch', 'reserved', 1)`,
      [org, provider],
    );

  it("up: anthropic rows stay api, older non-anthropic rows become assisted; constraints; down → up round trip", async () => {
    await migrateUp(pool, prevDir);
    const org = await orgId();
    const anth = await account(org, "acct-anth", "anthropic");
    const goog = await account(org, "acct-goog", "google");
    const other = await account(org, "acct-other", "other");
    // Before 0061: provider_usage accepts only anthropic.
    await expect(usage(org, "google")).rejects.toThrow(/check constraint/i);

    expect(await migrateUp(pool, targetDir)).toEqual([target.version]);

    const modes = await pool.query<{ id: string; usage_mode: string }>("SELECT id, usage_mode FROM provider_accounts");
    const byId = Object.fromEntries(modes.rows.map((r) => [r.id, r.usage_mode]));
    expect(byId).toEqual({ [anth]: "api", [goog]: "assisted", [other]: "assisted" });

    // New rows default to api (unchanged behaviour for every anthropic insert path); bad values rejected.
    const fresh = await account(org, "acct-goog-new", "google");
    expect((await pool.query("SELECT usage_mode FROM provider_accounts WHERE id = $1", [fresh])).rows[0]).toEqual({ usage_mode: "api" });
    await expect(
      pool.query("UPDATE provider_accounts SET usage_mode = 'subscription' WHERE id = $1", [fresh]),
    ).rejects.toThrow(/check constraint/i);
    await expect(pool.query("UPDATE provider_accounts SET usage_mode = NULL WHERE id = $1", [fresh])).rejects.toThrow(/null value/i);

    // provider_usage: anthropic and google accepted, anything else rejected.
    await usage(org, "anthropic");
    await expect(usage(org, "openai")).rejects.toThrow(/check constraint/i);

    // Down with only anthropic usage succeeds and removes the column; up again succeeds.
    expect(await migrateDown(pool, 1, targetDir)).toEqual([target.version]);
    const col = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'provider_accounts' AND column_name = 'usage_mode'",
    );
    expect(col.rowCount).toBe(0);
    await expect(usage(org, "google")).rejects.toThrow(/check constraint/i);
    expect(await migrateUp(pool, targetDir)).toEqual([target.version]);
    await usage(org, "google");
  });

  it("down fails closed while google usage rows exist (provider_usage is append-only)", async () => {
    await migrateUp(pool, targetDir);
    const org = await orgId();
    await usage(org, "google");
    await expect(migrateDown(pool, 1, targetDir)).rejects.toThrow(/cannot revert 0061_provider_usage_mode_google/);
    const col = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'provider_accounts' AND column_name = 'usage_mode'",
    );
    expect(col.rowCount).toBe(1);
  });
});
