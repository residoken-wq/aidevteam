import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const TENANT = "d".repeat(64);

describe("0045_support_tickets_closed_at migration (D-3, D-2026-12-12-12)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_tickets_closed_at");
  if (!target) throw new Error("support_tickets_closed_at migration not found");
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

  async function columns(): Promise<string[]> {
    const r = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'support_tickets'",
    );
    return r.rows.map((x) => x.column_name);
  }

  async function seedTicketDeps(): Promise<{ insert: (status: string, closedAt?: string | null) => Promise<string> }> {
    const orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('cat-org', 'Cat Org') RETURNING id")).rows[0]!.id;
    const projId = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'cat-proj', 'Cat Proj') RETURNING id", [orgId])).rows[0]!.id;
    const prodId = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'cat-prod', 'Cat Prod') RETURNING id",
        [orgId, projId],
      )
    ).rows[0]!.id;
    const envId = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_cat_org_01', 'env:AIDEV_SECRET_SUPPORT_CAT') RETURNING id`,
        [orgId, prodId],
      )
    ).rows[0]!.id;
    const convId = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_cat_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgId, projId, envId, TENANT, createHash("sha256").update("tok-cat").digest()],
      )
    ).rows[0]!.id;
    return {
      insert: async (status, closedAt) => {
        const cols = closedAt === undefined ? "" : ", closed_at";
        const vals = closedAt === undefined ? "" : ", $8";
        const params: unknown[] = [orgId, projId, prodId, envId, convId, TENANT, status];
        if (closedAt !== undefined) params.push(closedAt);
        return (
          await pool.query<{ id: string }>(
            `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description, status${cols})
             VALUES ($1, $2, $3, $4, $5, $6, 'usr_cat_01', 'bug', 'Ticket giả', 'Mô tả giả', $7${vals}) RETURNING id`,
            params,
          )
        ).rows[0]!.id;
      },
    };
  }

  const closedAtOf = async (id: string) =>
    (await pool.query<{ closed_at: Date | null }>("SELECT closed_at FROM support_tickets WHERE id = $1", [id])).rows[0]!.closed_at;

  it("applies 0045 up -> down -> up cleanly and backfills tickets closed before it with now()", async () => {
    expect(targetVersion).toBe("0045");

    // Stop just before 0045, close a ticket the old way, then apply 0045.
    await migrateUp(pool, migDir);
    await migrateDown(pool, 1, migDir);
    expect(await columns()).not.toContain("closed_at");
    const deps = await seedTicketDeps();
    const legacyClosed = await deps.insert("closed");
    const legacyOpen = await deps.insert("open");

    // Take the reference time from PostgreSQL, the same clock that backfills closed_at with now().
    // Date.now() on the test runner can differ from the DB server clock by seconds when PG is remote.
    const before = (await pool.query<{ t: Date }>("SELECT now() AS t")).rows[0]!.t.getTime();
    await migrateUp(pool, migDir);
    expect(await columns()).toContain("closed_at");
    const backfilled = await closedAtOf(legacyClosed);
    expect(backfilled).not.toBeNull();
    // Same clock now; 1s only absorbs timestamp rounding.
    expect(backfilled!.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(await closedAtOf(legacyOpen)).toBeNull();

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0045");
    expect(await columns()).not.toContain("closed_at");
    await migrateUp(pool, migDir);
    expect(await columns()).toContain("closed_at");
  });

  it("sets closed_at when a ticket is closed, clears it on reopen, and keeps the constraint", async () => {
    await migrateUp(pool, migDir);
    const { insert } = await seedTicketDeps();

    const t = await insert("open");
    expect(await closedAtOf(t)).toBeNull();

    await pool.query("UPDATE support_tickets SET status = 'closed' WHERE id = $1", [t]);
    const firstClose = await closedAtOf(t);
    expect(firstClose).not.toBeNull();

    // Touching other columns of a closed ticket keeps its close time.
    await pool.query("UPDATE support_tickets SET title = 'Ticket giả đổi tên' WHERE id = $1", [t]);
    expect(await closedAtOf(t)).toEqual(firstClose);

    await pool.query("UPDATE support_tickets SET status = 'triaged' WHERE id = $1", [t]);
    expect(await closedAtOf(t)).toBeNull();

    // An open ticket cannot be given a close time.
    await pool.query("UPDATE support_tickets SET closed_at = now() WHERE id = $1", [t]);
    expect(await closedAtOf(t)).toBeNull();

    // An explicit close time on insert is kept (used by data imports and tests).
    const explicit = await insert("closed", "2026-08-01T00:00:00.000Z");
    expect((await closedAtOf(explicit))!.toISOString()).toBe("2026-08-01T00:00:00.000Z");
    const defaulted = await insert("closed", null);
    expect(await closedAtOf(defaulted)).not.toBeNull();

    // The CHECK still holds when the trigger is bypassed.
    await pool.query("ALTER TABLE support_tickets DISABLE TRIGGER support_tickets_maintain_closed_at");
    await expect(pool.query("UPDATE support_tickets SET closed_at = NULL WHERE id = $1", [explicit])).rejects.toThrow(
      /support_tickets_closed_at_check/,
    );
    await expect(insert("open", "2026-08-01T00:00:00.000Z")).rejects.toThrow(/support_tickets_closed_at_check/);
    await pool.query("ALTER TABLE support_tickets ENABLE TRIGGER support_tickets_maintain_closed_at");
  });
});
