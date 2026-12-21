import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const TENANT_HASH_A = "a".repeat(64);
const INSERT_DECISION = `INSERT INTO support_ticket_severity_decisions
  (org_id, ticket_id, suggested_severity, selected_severity, overridden, reason, decided_by_user_id, decided_by_github_user_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`;

describe("0044_support_ticket_severity_decisions migration (P8-09B)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_ticket_severity_decisions");
  if (!target) throw new Error("support_ticket_severity_decisions migration not found");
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

  it("applies 0044 up -> down -> up cleanly", async () => {
    expect(targetVersion).toBe("0044");

    await migrateUp(pool, migDir);
    expect(await tableNames(pool)).toContain("support_ticket_severity_decisions");

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe("0044");
    expect(await tableNames(pool)).not.toContain("support_ticket_severity_decisions");

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual(["0044"]);
  });

  async function seed(): Promise<{ orgA: string; orgB: string; ticketA: string; userId: string }> {
    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000201, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;
    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('ssd-org-a', 'SSD Org A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('ssd-org-b', 'SSD Org B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'ssd-proj-a', 'SSD Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const prodA = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'ssd-prod-a', 'SSD Prod A') RETURNING id", [orgA, projA])).rows[0]!.id;
    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_ssd_org_a01', 'env:AIDEV_SECRET_SUPPORT_SSDA') RETURNING id`,
      [orgA, prodA],
    )).rows[0]!.id;
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_ssd_01', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgA, projA, envA, TENANT_HASH_A, createHash("sha256").update("tok-ssd-a").digest()],
    )).rows[0]!.id;
    const ticketA = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_ssd_01', 'bug', 'Ticket A', 'Desc A') RETURNING id`,
      [orgA, projA, prodA, envA, convA, TENANT_HASH_A],
    )).rows[0]!.id;
    return { orgA, orgB, ticketA, userId };
  }

  it("enforces same-org FK, severity values, overridden consistency and reason length", async () => {
    await migrateUp(pool, migDir);
    const { orgA, orgB, ticketA, userId } = await seed();
    const reason = "Khach hang bao loi thanh toan";

    // Cross-org ticket reference rejected
    await expect(pool.query(INSERT_DECISION, [orgB, ticketA, "SEV3", "SEV3", false, reason, userId, 900000201])).rejects.toThrow();
    // Unknown severity rejected
    await expect(pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV5", true, reason, userId, 900000201])).rejects.toThrow();
    // overridden must match (suggested <> selected)
    await expect(pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV2", false, reason, userId, 900000201])).rejects.toThrow();
    await expect(pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV3", true, reason, userId, 900000201])).rejects.toThrow();
    // Reason too short (after trim) rejected
    await expect(pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV3", false, "   short   ", userId, 900000201])).rejects.toThrow();

    // Valid rows succeed, several decisions per ticket allowed (history)
    await pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV3", false, reason, userId, 900000201]);
    await pool.query(INSERT_DECISION, [orgA, ticketA, "SEV3", "SEV2", true, reason, userId, 900000201]);
    const count = await pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM support_ticket_severity_decisions WHERE org_id = $1 AND ticket_id = $2",
      [orgA, ticketA],
    );
    expect(count.rows[0]!.n).toBe("2");
  });

  it("rows are immutable (UPDATE rejected) and are removed together with their ticket (cascade)", async () => {
    await migrateUp(pool, migDir);
    const { orgA, ticketA, userId } = await seed();
    const id = (
      await pool.query<{ id: string }>(INSERT_DECISION, [orgA, ticketA, "SEV4", "SEV4", false, "Cau hoi huong dan su dung", userId, 900000201])
    ).rows[0]!.id;

    await expect(
      pool.query("UPDATE support_ticket_severity_decisions SET selected_severity = 'SEV1' WHERE id = $1", [id]),
    ).rejects.toThrow();
    await pool.query("DELETE FROM support_tickets WHERE id = $1", [ticketA]);
    const left = await pool.query("SELECT 1 FROM support_ticket_severity_decisions WHERE id = $1", [id]);
    expect(left.rowCount).toBe(0);
  });
});
