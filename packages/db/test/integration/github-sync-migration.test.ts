import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const VALID_SHA40 = "a".repeat(40);
const VALID_SHA40_2 = "b".repeat(40);
const VALID_SHA64 = "c".repeat(64);
const VALID_SHA64_2 = "d".repeat(64);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration github_sync (P5-03)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "github_sync");
  if (!target) throw new Error("github_sync migration not found");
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

  it("backfills existing deliveries (received->pending, ignored->skipped), supports up->down->up, and sets defaults for new rows", async () => {
    // Apply migrations up to github_sync then roll back 1 step so 0024 is present
    await migrateUp(pool, migDir);
    await migrateDown(pool, 1, migDir);

    // Insert pre-existing deliveries
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'pull_request', 'received', '{"action":"opened"}')`,
      ["11111111-1111-1111-1111-111111111111", VALID_SHA64],
    );
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'star', 'ignored', NULL)`,
      ["22222222-2222-2222-2222-222222222222", VALID_SHA64_2],
    );

    // Apply github_sync
    const applied = await migrateUp(pool, migDir);
    expect(applied).toEqual([targetVersion]);

    const existing = await pool.query<{ delivery_id: string; process_state: string; process_attempts: number }>(
      "SELECT delivery_id, process_state, process_attempts FROM github_webhook_deliveries ORDER BY delivery_id",
    );
    expect(existing.rows).toEqual([
      { delivery_id: "11111111-1111-1111-1111-111111111111", process_state: "pending", process_attempts: 0 },
      { delivery_id: "22222222-2222-2222-2222-222222222222", process_state: "skipped", process_attempts: 0 },
    ]);

    // Verify new inserts without explicit process_state default properly
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'issues', 'received', '{"action":"opened"}')`,
      ["33333333-3333-3333-3333-333333333333", "e".repeat(64)],
    );
    await pool.query(
      `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, payload)
       VALUES ($1, $2, 'fork', 'ignored', NULL)`,
      ["44444444-4444-4444-4444-444444444444", "f".repeat(64)],
    );

    const newRows = await pool.query<{ delivery_id: string; process_state: string }>(
      "SELECT delivery_id, process_state FROM github_webhook_deliveries WHERE delivery_id IN ($1, $2) ORDER BY delivery_id",
      ["33333333-3333-3333-3333-333333333333", "44444444-4444-4444-4444-444444444444"],
    );
    expect(newRows.rows).toEqual([
      { delivery_id: "33333333-3333-3333-3333-333333333333", process_state: "pending" },
      { delivery_id: "44444444-4444-4444-4444-444444444444", process_state: "skipped" },
    ]);

    // Verify partial index exists
    const idx = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'github_webhook_deliveries' AND indexname = 'github_webhook_deliveries_pending_idx'`,
    );
    expect(idx.rows).toHaveLength(1);
    expect(idx.rows[0]!.indexdef).toContain("WHERE (process_state = 'pending'::text)");

    // Down migration
    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    for (const tbl of [
      "github_repositories",
      "project_repositories",
      "github_pull_requests",
      "github_issues",
      "github_check_runs",
      "github_commit_statuses",
    ]) {
      const exists = await pool.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = $1) AS exists",
        [tbl],
      );
      expect(exists.rows[0]!.exists).toBe(false);
    }

    // Re-up migration
    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces CHECK constraints on 40-char SHA, state, status, process_state, process_attempts, and last_error length", async () => {
    await migrateUp(pool, migDir);

    // Seed a repo for FK tests
    await pool.query(
      "INSERT INTO github_repositories (id, full_name) VALUES (1001, 'example-org/example-repo')",
    );

    // Invalid process_state
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, process_state)
         VALUES ($1, $2, 'ping', 'received', 'bogus')`,
        ["11111111-1111-1111-1111-111111111111", VALID_SHA64],
      ),
    ).rejects.toThrow();

    // Negative process_attempts
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, process_attempts)
         VALUES ($1, $2, 'ping', 'received', -1)`,
        ["11111111-1111-1111-1111-111111111111", VALID_SHA64],
      ),
    ).rejects.toThrow();

    // Over 500 chars last_error
    await expect(
      pool.query(
        `INSERT INTO github_webhook_deliveries (delivery_id, body_sha256, event, status, last_error)
         VALUES ($1, $2, 'ping', 'received', $3)`,
        ["11111111-1111-1111-1111-111111111111", VALID_SHA64, "x".repeat(501)],
      ),
    ).rejects.toThrow();

    // Invalid 40-hex SHAs on PR, check_run, commit_status
    for (const badSha of ["a".repeat(39), "a".repeat(41), "A".repeat(40), "g".repeat(40)]) {
      await expect(
        pool.query(
          `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
           VALUES (1001, 1, 10, 'PR', 'open', 'feat', $1, 'main', $2, now())`,
          [badSha, VALID_SHA40_2],
        ),
      ).rejects.toThrow();

      await expect(
        pool.query(
          `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
           VALUES (1001, 1, 10, 'PR', 'open', 'feat', $1, 'main', $2, now())`,
          [VALID_SHA40, badSha],
        ),
      ).rejects.toThrow();

      await expect(
        pool.query(
          `INSERT INTO github_check_runs (id, repo_id, head_sha, name, status)
           VALUES (2001, 1001, $1, 'ci', 'queued')`,
          [badSha],
        ),
      ).rejects.toThrow();

      await expect(
        pool.query(
          `INSERT INTO github_commit_statuses (id, repo_id, sha, context, state, gh_updated_at)
           VALUES (3001, 1001, $1, 'ci/test', 'success', now())`,
          [badSha],
        ),
      ).rejects.toThrow();
    }

    // Invalid state on PR, issue, commit_status, and status on check_run
    await expect(
      pool.query(
        `INSERT INTO github_pull_requests (repo_id, number, gh_id, title, state, head_ref, head_sha, base_ref, base_sha, gh_updated_at)
         VALUES (1001, 1, 10, 'PR', 'merged', 'feat', $1, 'main', $2, now())`,
        [VALID_SHA40, VALID_SHA40_2],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO github_issues (repo_id, number, gh_id, title, state, gh_updated_at)
         VALUES (1001, 1, 10, 'Issue', 'pending', now())`,
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO github_check_runs (id, repo_id, head_sha, name, status)
         VALUES (2002, 1001, $1, 'ci', 'failed')`,
        [VALID_SHA40],
      ),
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO github_commit_statuses (id, repo_id, sha, context, state, gh_updated_at)
         VALUES (3002, 1001, $1, 'ci/test', 'cancelled', now())`,
        [VALID_SHA40],
      ),
    ).rejects.toThrow();
  });
});
