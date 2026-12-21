import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, tableNames, testPool } from "./helpers";

const SUPPORT_TABLES = [
  "support_conversations",
  "support_messages",
  "support_product_environments",
  "support_product_releases",
  "support_products",
  "support_tenants",
  "support_token_nonces",
];

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("0039_support_registry migration up/down and constraints (P8-02A)", { timeout: 120_000 }, () => {
  let pool: Pool;
  const target = loadMigrations().find((m) => m.name === "support_registry");
  if (!target) throw new Error("support_registry migration not found");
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

  it("applies 0039 up -> down -> up cleanly", async () => {
    await migrateUp(pool, migDir);
    const tablesAfterUp = await tableNames(pool);
    for (const t of SUPPORT_TABLES) {
      expect(tablesAfterUp).toContain(t);
    }

    const reverted = await migrateDown(pool, 1, migDir);
    expect(reverted[reverted.length - 1]).toBe(targetVersion);

    const tablesAfterDown = await tableNames(pool);
    for (const t of SUPPORT_TABLES) {
      expect(tablesAfterDown).not.toContain(t);
    }

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces same-org composite FKs, unique keys, and check constraints", async () => {
    await migrateUp(pool, migDir);

    const orgA = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sup-a', 'Org Sup A') RETURNING id")).rows[0]!.id;
    const orgB = (await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-sup-b', 'Org Sup B') RETURNING id")).rows[0]!.id;
    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-a', 'Proj A') RETURNING id", [orgA])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-b', 'Proj B') RETURNING id", [orgB])).rows[0]!.id;

    // Cross-org project FK rejected
    await expect(
      pool.query(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'demo-erp', 'Demo ERP')",
        [orgA, projB],
      ),
    ).rejects.toThrow();

    const prodA = (
      await pool.query<{ id: string }>(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'demo-erp', 'Demo ERP') RETURNING id",
        [orgA, projA],
      )
    ).rows[0]!.id;

    // 1-to-1 project uniqueness enforced
    await expect(
      pool.query(
        "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'demo-erp-2', 'Demo ERP 2')",
        [orgA, projA],
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    // Environment same-org FK and secret_ref check
    await expect(
      pool.query(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_testkey01', 'plaintext-secret')`,
        [orgA, prodA],
      ),
    ).rejects.toThrow();

    const envRow = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
         VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_testkey01', 'env:AIDEV_SECRET_SUPPORT_DEMO_ERP')
         RETURNING id`,
        [orgA, prodA],
      )
    ).rows[0]!.id;

    // Nonce PK prevents replay
    await pool.query(
      "INSERT INTO support_token_nonces (org_id, product_env_id, nonce, expires_at) VALUES ($1, $2, 'nonce_abc1234567890', now() + interval '10 minutes')",
      [orgA, envRow],
    );
    await expect(
      pool.query(
        "INSERT INTO support_token_nonces (org_id, product_env_id, nonce, expires_at) VALUES ($1, $2, 'nonce_abc1234567890', now() + interval '10 minutes')",
        [orgA, envRow],
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    // Conversation identity invariant: anonymous=true cannot have tenant_hash/subject_ref
    const tokenHash = Buffer.alloc(32, 1);
    await expect(
      pool.query(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, $4, 'usr_01', true, '1.0.0', $5, now() + interval '2 hours')`,
        [orgA, projA, envRow, "a".repeat(64), tokenHash],
      ),
    ).rejects.toThrow();

    // Valid anonymous conversation + message <= 4000 chars
    const convId = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (org_id, project_id, product_env_id, anonymous, sdk_version, token_hash, token_expires_at)
         VALUES ($1, $2, $3, true, '1.0.0', $4, now() + interval '2 hours') RETURNING id`,
        [orgA, projA, envRow, tokenHash],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        "INSERT INTO support_messages (conversation_id, org_id, role, body) VALUES ($1, $2, 'end_user', $3)",
        [convId, orgA, "x".repeat(4001)],
      ),
    ).rejects.toThrow();
  });
});
