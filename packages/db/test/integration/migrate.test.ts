import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp, migrationStatus } from "../../src/migrate";
import { resetSchema, tableNames, testPool } from "./helpers";

const EXPECTED_TABLES = [
  "agent_config_versions",
  "agent_runs",
  "agents",
  "audit_events",
  "audit_seals",
  "deployment_records",
  "docs_drafts",
  "docs_publications",
  "epics",
  "fix_loop_escalations",
  "github_check_runs",
  "github_commit_statuses",
  "github_issues",
  "github_pull_requests",
  "github_repositories",
  "github_webhook_deliveries",
  "hotfix_events",
  "hotfixes",
  "milestones",
  "notification_outbox",
  "oauth_login_states",
  "org_budgets",
  "org_github_installations",
  "orgs",
  "platform_admins",
  "pr_reviews",
  "project_assignments",
  "project_repositories",
  "projects",
  "provider_accounts",
  "provider_secrets",
  "provider_usage",
  "rate_limit_hits",
  "release_approval_verifications",
  "release_approvals",
  "release_manifests",
  "release_trains",
  "role_bindings",
  "roles",
  "run_events",
  "run_llm_tokens",
  "run_patch_proposals",
  "run_tool_approvals",
  "runner_credentials",
  "schema_migrations",
  "sessions",
  "sprints",
  "support_conversations",
  "support_kb_documents",
  "support_kb_edit_proposals",
  "support_messages",
  "support_product_connector_configs",
  "support_product_environments",
  "support_product_releases",
  "support_products",
  "support_tenants",
  "support_ticket_duplicate_links",
  "support_ticket_evidence_links",
  "support_ticket_fix_verifications",
  "support_ticket_hotfix_links",
  "support_ticket_severity_decisions",
  "support_ticket_task_links",
  "support_tickets",
  "support_token_nonces",
  "task_comments",
  "task_dependencies",
  "task_pull_requests",
  "tasks",
  "user_allowlist",
  "users",
  "webauthn_challenges",
  "webauthn_credentials",
  "worker_instances",
  "workers",
  "worktree_leases",
];

// Multi-cycle up -> down -> up across 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL (especially under concurrent cluster load).
describe("migrations up/down (AC-1)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  beforeEach(() => resetSchema(pool));
  afterAll(() => pool.end());

  it("up → down → up on an empty database", async () => {
    const all = loadMigrations().map((m) => m.version);
    expect(await migrateUp(pool)).toEqual(all);
    expect(await tableNames(pool)).toEqual(EXPECTED_TABLES);

    expect(await migrateDown(pool, all.length)).toEqual([...all].reverse());
    expect(await tableNames(pool)).toEqual(["schema_migrations"]);
    const fn = await pool.query("SELECT 1 FROM pg_proc WHERE proname = 'forbid_mutation'");
    expect(fn.rowCount).toBe(0);

    expect(await migrateUp(pool)).toEqual(all);
    expect(await tableNames(pool)).toEqual(EXPECTED_TABLES);
  }, 120_000);

  it("is idempotent: a second up applies nothing", async () => {
    await migrateUp(pool);
    expect(await migrateUp(pool)).toEqual([]);
    expect((await migrationStatus(pool)).pending).toEqual([]);
  }, 60_000);

  it("serialises concurrent runners (advisory lock): each migration applied once", async () => {
    const results = await Promise.all([migrateUp(pool), migrateUp(pool), migrateUp(pool)]);
    const total = results.flat();
    expect(total.sort()).toEqual(loadMigrations().map((m) => m.version));
  }, 60_000);

  it("fails closed when an applied migration was modified afterwards", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mig-"));
    try {
      writeFileSync(path.join(dir, "0001_t.up.sql"), "CREATE TABLE t_probe (id int);");
      writeFileSync(path.join(dir, "0001_t.down.sql"), "DROP TABLE t_probe;");
      await migrateUp(pool, dir);
      writeFileSync(path.join(dir, "0001_t.up.sql"), "CREATE TABLE t_probe (id int, extra int);");
      await expect(migrateUp(pool, dir)).rejects.toThrow(/checksum mismatch/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rolls back a failing migration completely (no partial schema, no bookkeeping row)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mig-"));
    try {
      writeFileSync(path.join(dir, "0001_bad.up.sql"), "CREATE TABLE half_done (id int); SELECT * FROM no_such_table;");
      writeFileSync(path.join(dir, "0001_bad.down.sql"), "DROP TABLE half_done;");
      await expect(migrateUp(pool, dir)).rejects.toThrow();
      expect(await tableNames(pool)).toEqual(["schema_migrations"]);
      expect((await pool.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
