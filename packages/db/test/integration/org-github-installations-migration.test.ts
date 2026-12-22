import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  addOrgGithubInstallation,
  createOrg,
  listOrgGithubInstallations,
  revokeOrgGithubInstallation,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

describe("Migration 0053_org_github_installations (MO-07)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const allMigrations = loadMigrations();
  const target = allMigrations.find((m) => m.name === "org_github_installations");
  if (!target) throw new Error("org_github_installations migration not found");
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

  it("applies up → down → up cleanly and does not backfill org_github_installations or org_id", async () => {
    const versions = loadMigrations(migDir).map((m) => m.version);
    expect(await migrateUp(pool, migDir)).toEqual(versions);

    const cols = await pool.query<{ table_name: string; column_name: string; is_nullable: string }>(
      `SELECT table_name, column_name, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (
            table_name = 'org_github_installations'
            OR (table_name = 'github_repositories' AND column_name = 'installation_id')
            OR (table_name = 'github_webhook_deliveries' AND column_name = 'org_id')
          )
        ORDER BY table_name, column_name`,
    );
    expect(cols.rows).toEqual([
      { table_name: "github_repositories", column_name: "installation_id", is_nullable: "YES" },
      { table_name: "github_webhook_deliveries", column_name: "org_id", is_nullable: "YES" },
      { table_name: "org_github_installations", column_name: "account_id", is_nullable: "YES" },
      { table_name: "org_github_installations", column_name: "account_login", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "created_at", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "created_by_github_user_id", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "id", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "installation_id", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "org_id", is_nullable: "NO" },
      { table_name: "org_github_installations", column_name: "revoked_at", is_nullable: "YES" },
    ]);

    const countRes = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM org_github_installations");
    expect(countRes.rows[0]?.n).toBe(0);

    // Roll back 0053
    expect(await migrateDown(pool, 1, migDir)).toEqual([targetVersion]);
    const tableAfterDown = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'org_github_installations'
       ) AS exists`,
    );
    expect(tableAfterDown.rows[0]?.exists).toBe(false);

    // Re-apply 0053
    expect(await migrateUp(pool, migDir)).toEqual([targetVersion]);
  });

  it("enforces allowlist, uniqueness across orgs, and writes audits for add/revoke/list", async () => {
    await migrateUp(pool, migDir);
    await createOrg(pool, "alpha-test", "Alpha Test");
    await createOrg(pool, "beta-test", "Beta Test");
    await addToAllowlist(pool, 900000001, "Test User 01");

    // Non-allowlisted user rejected
    await expect(
      addOrgGithubInstallation(pool, {
        orgSlug: "alpha-test",
        installationId: 910001,
        accountLogin: "alpha-gh",
        githubUserId: 900000099,
      }),
    ).rejects.toThrow(/allowlist/i);

    const added = await addOrgGithubInstallation(pool, {
      orgSlug: "alpha-test",
      installationId: 910001,
      accountLogin: "alpha-gh",
      githubUserId: 900000001,
    });
    expect(added.installationId).toBe(910001);
    expect(added.orgSlug).toBe("alpha-test");
    expect(added.revokedAt).toBeNull();

    // Same installation cannot be bound to another org
    await expect(
      addOrgGithubInstallation(pool, {
        orgSlug: "beta-test",
        installationId: 910001,
        accountLogin: "beta-gh",
        githubUserId: 900000001,
      }),
    ).rejects.toThrow(/another org/i);

    const listed = await listOrgGithubInstallations(pool, "alpha-test");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.installationId).toBe(910001);

    const revoked = await revokeOrgGithubInstallation(pool, {
      installationId: 910001,
      githubUserId: 900000001,
    });
    expect(revoked.revoked).toBe(true);
    expect(revoked.revokedAt).not.toBeNull();

    const audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE action LIKE 'admin.github_installation%' ORDER BY occurred_at ASC`,
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      "admin.github_installation_added",
      "admin.github_installations_listed",
      "admin.github_installation_revoked",
    ]);
  });
});
