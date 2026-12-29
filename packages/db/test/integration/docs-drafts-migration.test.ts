import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

/** P9-01B: migration 0063 (docs_drafts table + provider_usage purpose 'docs_draft'). Fake data only. */
describe("Migration 0063_docs_drafts (P9-01B)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "docs_drafts");
  if (!target) throw new Error("docs_drafts migration not found");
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

  it("applies up → down → up and enforces constraints and fail-safe revert", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const orgA = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('org-docs-a', 'Org Docs A') RETURNING id",
      )
    ).rows[0]!.id;
    const orgB = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('org-docs-b', 'Org Docs B') RETURNING id",
      )
    ).rows[0]!.id;
    const projectA = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-docs-a', 'Proj Docs A') RETURNING id",
        [orgA],
      )
    ).rows[0]!.id;
    const userA = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000101, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;

    // provider_usage allows purpose = 'docs_draft'
    const usageId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'docs_draft', 100) RETURNING id`,
        [orgA],
      )
    ).rows[0]!.id;

    // Cross-org project FK rejected
    await expect(
      pool.query(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, content, model, created_by)
         VALUES ($1, $2, '1.0.0', $3, '{"ok":true}'::jsonb, 'claude-haiku-5-5', $4)`,
        [orgB, projectA, "a".repeat(40), userA],
      ),
    ).rejects.toThrow(/docs_drafts_project_same_org_fk/);

    // Cross-org usage FK rejected
    await expect(
      pool.query(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, content, model, usage_id, created_by)
         VALUES ($1, $2, '1.0.0', $3, '{"ok":true}'::jsonb, 'claude-haiku-5-5', $4, $5)`,
        [
          orgB,
          (
            await pool.query<{ id: string }>(
              "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-docs-b', 'Proj Docs B') RETURNING id",
              [orgB],
            )
          ).rows[0]!.id,
          "a".repeat(40),
          usageId,
          userA,
        ],
      ),
    ).rejects.toThrow(/docs_drafts_usage_same_org_fk/);

    // Invalid state rejected
    await expect(
      pool.query(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, state, content, model, created_by)
         VALUES ($1, $2, '1.0.0', $3, 'INVALID', '{"ok":true}'::jsonb, 'claude-haiku-5-5', $4)`,
        [orgA, projectA, "a".repeat(40), userA],
      ),
    ).rejects.toThrow(/docs_drafts_state_check/);

    // Valid insert defaults state to DRAFT
    const draft = (
      await pool.query<{ id: string; state: string; content_truncated: boolean }>(
        `INSERT INTO docs_drafts (org_id, project_id, release_version, target_sha, content, model, usage_id, created_by)
         VALUES ($1, $2, '1.0.0', $3, '{"ok":true}'::jsonb, 'claude-haiku-5-5', $4, $5)
         RETURNING id, state, content_truncated`,
        [orgA, projectA, "a".repeat(40), usageId, userA],
      )
    ).rows[0]!;
    expect(draft.state).toBe("DRAFT");
    expect(draft.content_truncated).toBe(false);

    // Down fails closed while provider_usage has purpose = 'docs_draft'
    await expect(migrateDown(pool, 1, migDir)).rejects.toThrow(/contains docs_draft records/);

    // Clean up docs_drafts + docs_draft provider_usage row, then down succeeds
    await pool.query("DELETE FROM docs_drafts");
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DELETE FROM provider_usage WHERE purpose = 'docs_draft'");
    await pool.query(
      `CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
         FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation()`,
    );

    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const tbl = await pool.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'docs_drafts'",
    );
    expect(tbl.rowCount).toBe(0);

    // Restored 0057 check constraint rejects 'docs_draft'
    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, reserved_usd_micros)
         VALUES ($1, 'anthropic', 'claude-haiku-5-5', 'docs_draft', 100)`,
        [orgA],
      ),
    ).rejects.toThrow(/provider_usage_purpose_check/);

    // Re-up restores table and constraint
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
    const tbl2 = await pool.query(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'docs_drafts'",
    );
    expect(tbl2.rowCount).toBe(1);
  });
});
