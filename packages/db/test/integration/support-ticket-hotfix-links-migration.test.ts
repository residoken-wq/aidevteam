import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);

describe("support_ticket_hotfix_links migration up/down and constraints (TICKET-HOTFIX-1)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_ticket_hotfix_links");
  if (!target) throw new Error("support_ticket_hotfix_links migration not found");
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

  it("applies up -> down -> up cleanly when empty", async () => {
    await migrateUp(pool, migDir);
    const tablesAfterUp = await tableNames(pool);
    expect(tablesAfterUp).toContain("support_ticket_hotfix_links");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe(targetVersion);

    const tablesAfterDown = await tableNames(pool);
    expect(tablesAfterDown).not.toContain("support_ticket_hotfix_links");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("refuses down migration when support_ticket_hotfix_links contains data, and enforces FKs and uniqueness", async () => {
    await migrateUp(pool, migDir);

    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000111, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;

    const orgA = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('shl-org-a', 'SHL Org A') RETURNING id",
      )
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('shl-org-b', 'SHL Org B') RETURNING id",
      )
    ).rows[0]!.id;
    const projA1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'shl-proj-a1', 'SHL Proj A1') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const projA2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'shl-proj-a2', 'SHL Proj A2') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const projB = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'shl-proj-b', 'SHL Proj B') RETURNING id",
        [orgB],
      )
    ).rows[0]!.id;

    const prodA = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'shl-prod-a', 'SHL Prod A') RETURNING id",
        [orgA, projA1],
      )
    ).rows[0]!.id;
    const envA = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_shl_org_a01', 'env:AIDEV_SECRET_SUPPORT_SHLA') RETURNING id`,
        [orgA, prodA],
      )
    ).rows[0]!.id;
    const convA = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_shl_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
        [orgA, projA1, envA, TENANT_HASH_A, createHash("sha256").update("tok-shl-a").digest()],
      )
    ).rows[0]!.id;
    const ticketA1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_shl_01', 'bug', 'Ticket A1', 'Desc A1') RETURNING id`,
        [orgA, projA1, prodA, envA, convA, TENANT_HASH_A],
      )
    ).rows[0]!.id;
    const ticketA2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
         VALUES ($1, $2, $3, $4, $5, $6, 'usr_shl_01', 'bug', 'Ticket A2', 'Desc A2') RETURNING id`,
        [orgA, projA1, prodA, envA, convA, TENANT_HASH_A],
      )
    ).rows[0]!.id;

    const hotfixA1 = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
         VALUES ($1, $2, 'INC-20261231-001', 'SEV1', 'Justified SEV1 incident for migration test', 900000111) RETURNING id`,
        [orgA, projA1],
      )
    ).rows[0]!.id;
    const hotfixA1Second = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
         VALUES ($1, $2, 'INC-20261231-002', 'SEV2', 'Justified SEV2 incident for migration test', 900000111) RETURNING id`,
        [orgA, projA1],
      )
    ).rows[0]!.id;
    const hotfixA2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
         VALUES ($1, $2, 'INC-20261231-003', 'SEV1', 'Other project hotfix in same org for FK test', 900000111) RETURNING id`,
        [orgA, projA2],
      )
    ).rows[0]!.id;
    const hotfixB = (
      await pool.query<{ id: string }>(
        `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
         VALUES ($1, $2, 'INC-20261231-004', 'SEV1', 'Other org hotfix for FK isolation test', 900000111) RETURNING id`,
        [orgB, projB],
      )
    ).rows[0]!.id;

    // Cross-org hotfix FK rejected
    await expect(
      pool.query(
        "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
        [orgA, ticketA1, hotfixB, projA1, userId],
      ),
    ).rejects.toThrow();

    // Cross-project (same org) hotfix FK rejected
    await expect(
      pool.query(
        "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
        [orgA, ticketA1, hotfixA2, projA1, userId],
      ),
    ).rejects.toThrow();

    // Valid links succeed: 1 hotfix can link multiple tickets
    await pool.query(
      "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
      [orgA, ticketA1, hotfixA1, projA1, userId],
    );
    await pool.query(
      "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
      [orgA, ticketA2, hotfixA1, projA1, userId],
    );

    // Duplicate (org_id, ticket_id) rejected: 1 ticket -> max 1 hotfix
    await expect(
      pool.query(
        "INSERT INTO support_ticket_hotfix_links (org_id, ticket_id, hotfix_id, project_id, created_by_user_id) VALUES ($1, $2, $3, $4, $5)",
        [orgA, ticketA1, hotfixA1Second, projA1, userId],
      ),
    ).rejects.toThrow();

    // Down migration must refuse while table has data
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/contains records/);
    expect(await tableNames(pool)).toContain("support_ticket_hotfix_links");
  });
});
