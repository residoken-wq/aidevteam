import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);
const TENANT_HASH_B = "b".repeat(64);

const INSERT_LINK = `INSERT INTO support_ticket_duplicate_links
  (org_id, product_id, ticket_id, duplicate_of_ticket_id, linked_by_github_user_id)
  VALUES ($1, $2, $3, $4, $5) RETURNING id`;

describe("0048_support_ticket_duplicate_links migration up/down and constraints (P8-07C)", { timeout: 30_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_ticket_duplicate_links");
  if (!target) throw new Error("support_ticket_duplicate_links migration not found");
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

  it("applies 0048 up -> down -> up cleanly", async () => {
    expect(targetVersion).toBe("0048");

    await migrateUp(pool, migDir);
    expect(await tableNames(pool)).toContain("support_ticket_duplicate_links");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0048");
    expect(await tableNames(pool)).not.toContain("support_ticket_duplicate_links");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0048"]);
  }, 120_000);

  async function seedTickets() {
    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('sdl-org-a', 'SDL Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('sdl-org-b', 'SDL Org B') RETURNING id")).rows[0]!.id;
    const projA1 = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sdl-proj-a1', 'SDL Proj A1') RETURNING id", [orgA])).rows[0]!.id;
    const projA2 = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sdl-proj-a2', 'SDL Proj A2') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'sdl-proj-b', 'SDL Proj B') RETURNING id", [orgB])).rows[0]!.id;

    const prodA1 = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'sdl-prod-a1', 'SDL Prod A1') RETURNING id", [orgA, projA1])).rows[0]!.id;
    const prodA2 = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'sdl-prod-a2', 'SDL Prod A2') RETURNING id", [orgA, projA2])).rows[0]!.id;
    const prodB = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'sdl-prod-b', 'SDL Prod B') RETURNING id", [orgB, projB])).rows[0]!.id;

    const envA1 = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_sdl_org_a1', 'env:AIDEV_SECRET_SUPPORT_SDLA1') RETURNING id`,
      [orgA, prodA1],
    )).rows[0]!.id;
    const envA2 = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_sdl_org_a2', 'env:AIDEV_SECRET_SUPPORT_SDLA2') RETURNING id`,
      [orgA, prodA2],
    )).rows[0]!.id;
    const envB = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_sdl_org_b1', 'env:AIDEV_SECRET_SUPPORT_SDLB1') RETURNING id`,
      [orgB, prodB],
    )).rows[0]!.id;

    const convA1 = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_sdl_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA1, envA1, TENANT_HASH_A, createHash("sha256").update("tok-sdl-a1").digest()],
    )).rows[0]!.id;
    const convA2 = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_sdl_02', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA2, envA2, TENANT_HASH_A, createHash("sha256").update("tok-sdl-a2").digest()],
    )).rows[0]!.id;
    const convB = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_sdl_03', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgB, projB, envB, TENANT_HASH_B, createHash("sha256").update("tok-sdl-b1").digest()],
    )).rows[0]!.id;

    const mkTicket = async (orgId: string, projId: string, prodId: string, envId: string, convId: string, tenant: string, title: string) =>
      (await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_sdl_01', 'bug', $7, 'Desc') RETURNING id`,
        [orgId, projId, prodId, envId, convId, tenant, title],
      )).rows[0]!.id;

    const tA1a = await mkTicket(orgA, projA1, prodA1, envA1, convA1, TENANT_HASH_A, "Ticket A1a");
    const tA1b = await mkTicket(orgA, projA1, prodA1, envA1, convA1, TENANT_HASH_A, "Ticket A1b");
    const tA1c = await mkTicket(orgA, projA1, prodA1, envA1, convA1, TENANT_HASH_A, "Ticket A1c");
    const tA2 = await mkTicket(orgA, projA2, prodA2, envA2, convA2, TENANT_HASH_A, "Ticket A2");
    const tB = await mkTicket(orgB, projB, prodB, envB, convB, TENANT_HASH_B, "Ticket B");

    return { orgA, orgB, prodA1, prodA2, prodB, tA1a, tA1b, tA1c, tA2, tB };
  }

  it("enforces no self-link, single canonical target per ticket, same org and same product FKs, and cascade delete", async () => {
    await migrateUp(pool, migDir);
    const { orgA, prodA1, tA1a, tA1b, tA1c, tA2, tB } = await seedTickets();

    // Self-link rejected
    await expect(pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tA1a, 900000401])).rejects.toThrow();

    // Cross-product target rejected
    await expect(pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tA2, 900000401])).rejects.toThrow();

    // Cross-org target rejected
    await expect(pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tB, 900000401])).rejects.toThrow();

    // Invalid github_user_id rejected
    await expect(pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tA1b, 0])).rejects.toThrow();

    // Valid link succeeds
    await pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tA1b, 900000401]);

    // Second link from same ticket rejected (UNIQUE(org_id, ticket_id))
    await expect(pool.query(INSERT_LINK, [orgA, prodA1, tA1a, tA1c, 900000401])).rejects.toThrow();

    // Cascade delete when canonical ticket is removed
    await pool.query("DELETE FROM support_tickets WHERE id = $1", [tA1b]);
    const left = await pool.query("SELECT 1 FROM support_ticket_duplicate_links WHERE ticket_id = $1", [tA1a]);
    expect(left.rowCount).toBe(0);
  });
});
