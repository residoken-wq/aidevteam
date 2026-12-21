import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("0046_workers_remote_coding_type migration (D-6, D6-6a)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "workers_remote_coding_type");
  if (!target) throw new Error("workers_remote_coding_type migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeAll(() => {
    pool = testPool();
    migDir = migrationsDirUpTo(targetVersion);
  });

  beforeEach(async () => {
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool?.end();
  });

  async function orgId(): Promise<string> {
    const existing = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'wrc-org'");
    if (existing.rows[0]) return existing.rows[0].id;
    return (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('wrc-org', 'Org Giả WRC') RETURNING id")).rows[0]!.id;
  }

  async function insertWorker(slug: string, type: string): Promise<void> {
    await pool.query("INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, $2, 'Worker Giả', $3, $4)", [
      await orgId(),
      slug,
      type,
      `/srv/workers/${slug}`,
    ]);
  }

  it("applies up -> down -> up cleanly and widens the type check", async () => {
    expect(targetVersion).toBe("0046");
    await migrateUp(pool, migDir);
    await migrateDown(pool, 1, migDir);
    await expect(insertWorker("before-remote", "remote_coding")).rejects.toThrow(/workers_type_check/);
    await insertWorker("before-mock", "mock");

    await migrateUp(pool, migDir);
    await insertWorker("after-remote", "remote_coding");
    await expect(insertWorker("after-agy", "agy")).rejects.toThrow(/workers_type_check/);

    await pool.query("DELETE FROM workers WHERE type = 'remote_coding'");
    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0046");
    await expect(insertWorker("reverted-remote", "remote_coding")).rejects.toThrow(/workers_type_check/);
    await migrateUp(pool, migDir);
  });

  it("refuses to revert while remote_coding workers exist (fail closed)", async () => {
    await migrateUp(pool, migDir);
    await insertWorker("keep-remote", "remote_coding");
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/remote_coding exist/);
    const still = await pool.query<{ type: string }>("SELECT type FROM workers WHERE slug = 'keep-remote'");
    expect(still.rows[0]!.type).toBe("remote_coding");
  });
});
