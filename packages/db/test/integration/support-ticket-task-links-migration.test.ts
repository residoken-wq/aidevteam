import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);

describe("0043_support_ticket_task_links migration up/down and constraints (P8-08B)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_ticket_task_links");
  if (!target) throw new Error("support_ticket_task_links migration not found");
  const targetVersion = target.version;
  let migDir: string;

  beforeAll(async () => {
    pool = testPool();
    migDir = migrationsDirUpTo(targetVersion);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir);
    await pool?.end();
  });

  it("applies 0043 up -> down -> up cleanly", async () => {
    expect(targetVersion).toBe("0043");

    await migrateUp(pool, migDir);
    const tablesAfterUp = await tableNames(pool);
    expect(tablesAfterUp).toContain("support_ticket_task_links");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0043");

    const tablesAfterDown = await tableNames(pool);
    expect(tablesAfterDown).not.toContain("support_ticket_task_links");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0043"]);
  });

  it("enforces UNIQUE(org_id, ticket_id) and same-org FKs to support_tickets and tasks", async () => {
    await migrateUp(pool, migDir);

    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000101, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('stl-org-a', 'STL Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('stl-org-b', 'STL Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'stl-proj-a', 'STL Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'stl-proj-b', 'STL Proj B') RETURNING id", [orgB])).rows[0]!.id;
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'stl-prod-a', 'STL Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_stl_org_a01', 'env:AIDEV_SECRET_SUPPORT_STLA') RETURNING id`,
      [orgA, prodA],
    )).rows[0]!.id;
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_stl_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA, envA, TENANT_HASH_A, createHash("sha256").update("tok-stl-a").digest()],
    )).rows[0]!.id;
    const ticketA = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_stl_01', 'bug', 'Ticket A', 'Desc A') RETURNING id`,
      [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
    )).rows[0]!.id;

    const taskA1 = (await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title, created_by_user_id) VALUES ($1, $2, 1, 'Task A1', $3) RETURNING id",
      [orgA, projA, userId],
    )).rows[0]!.id;
    const taskA2 = (await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title, created_by_user_id) VALUES ($1, $2, 2, 'Task A2', $3) RETURNING id",
      [orgA, projA, userId],
    )).rows[0]!.id;
    const taskB1 = (await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title, created_by_user_id) VALUES ($1, $2, 1, 'Task B1', $3) RETURNING id",
      [orgB, projB, userId],
    )).rows[0]!.id;

    // Cross-org task FK rejected
    await expect(
      pool.query(
        "INSERT INTO support_ticket_task_links (org_id, ticket_id, task_id, created_by_user_id) VALUES ($1, $2, $3, $4)",
        [orgA, ticketA, taskB1, userId],
      ),
    ).rejects.toThrow();

    // Valid link succeeds
    await pool.query(
      "INSERT INTO support_ticket_task_links (org_id, ticket_id, task_id, created_by_user_id) VALUES ($1, $2, $3, $4)",
      [orgA, ticketA, taskA1, userId],
    );

    // Duplicate (org_id, ticket_id) rejected
    await expect(
      pool.query(
        "INSERT INTO support_ticket_task_links (org_id, ticket_id, task_id, created_by_user_id) VALUES ($1, $2, $3, $4)",
        [orgA, ticketA, taskA2, userId],
      ),
    ).rejects.toThrow();
  });
});
