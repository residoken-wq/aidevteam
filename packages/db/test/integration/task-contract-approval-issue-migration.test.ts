import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const VALID_SHA64 = "a".repeat(64);
const VALID_SHA64_B = "b".repeat(64);

// Full up -> down -> up over 39+ migrations exceeds 30s on local Windows/WSL2 PostgreSQL.
describe("AC-1 Migration task_contract_approval_issue (P5-04)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const target = loadMigrations().find((m) => m.name === "task_contract_approval_issue");
  if (!target) throw new Error("task_contract_approval_issue migration not found");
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

  it("applies up -> down -> up cleanly, finding migration by name", async () => {
    await migrateUp(pool, migDir);

    for (const col of [
      "contract_approved_at",
      "contract_approved_by",
      "contract_approved_sha256",
      "github_issue_repo_id",
      "github_issue_number",
      "github_issue_url",
      "github_issue_created_at",
    ]) {
      const colCheck = await pool.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = $1) AS exists",
        [col],
      );
      expect(colCheck.rows[0]?.exists).toBe(true);
    }

    const rolledBack = await migrateDown(pool, 1, migDir);
    expect(rolledBack[rolledBack.length - 1]).toBe(targetVersion);

    for (const col of [
      "contract_approved_at",
      "contract_approved_by",
      "contract_approved_sha256",
      "github_issue_repo_id",
      "github_issue_number",
      "github_issue_url",
      "github_issue_created_at",
    ]) {
      const colCheck = await pool.query<{ exists: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tasks' AND column_name = $1) AS exists",
        [col],
      );
      expect(colCheck.rows[0]?.exists).toBe(false);
    }

    const trgCheck = await pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'tasks_clear_contract_approval_trg') AS exists",
    );
    expect(trgCheck.rows[0]?.exists).toBe(false);

    const reApplied = await migrateUp(pool, migDir);
    expect(reApplied).toEqual([targetVersion]);
  });

  it("enforces CHECK constraints, UNIQUE(github_issue_repo_id, github_issue_number), and approval-clearing trigger", async () => {
    await migrateUp(pool, migDir);

    const orgId = (
      await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-p504', 'Org P504') RETURNING id")
    ).rows[0]!.id;
    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000101, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-p504', 'Proj P504') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;

    await pool.query(
      "INSERT INTO github_repositories (id, full_name) VALUES (900000901, 'example-org/repo-one')",
    );

    const contract1 = JSON.stringify({
      version: 1,
      objective: "Initial objective",
      acceptanceCriteria: [{ id: "AC-1", text: "Do something" }],
    });
    const contract2 = JSON.stringify({
      version: 1,
      objective: "Modified objective",
      acceptanceCriteria: [{ id: "AC-1", text: "Do something" }],
    });

    // Two tasks with NULL issue columns are allowed despite UNIQUE(github_issue_repo_id, github_issue_number)
    const task1Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract) VALUES ($1, $2, 1, 'Task 1', $3) RETURNING id",
        [orgId, projectId, contract1],
      )
    ).rows[0]!.id;
    const task2Id = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract) VALUES ($1, $2, 2, 'Task 2', $3) RETURNING id",
        [orgId, projectId, contract1],
      )
    ).rows[0]!.id;

    // Group CHECK for approval columns: partial NULLs rejected
    await expect(
      pool.query(
        "UPDATE tasks SET contract_approved_at = now(), contract_approved_by = $1 WHERE id = $2",
        [userId, task1Id],
      ),
    ).rejects.toThrow(/tasks_contract_approval_group_check/);

    await expect(
      pool.query(
        "UPDATE tasks SET contract_approved_at = now(), contract_approved_sha256 = $1 WHERE id = $2",
        [VALID_SHA64, task1Id],
      ),
    ).rejects.toThrow(/tasks_contract_approval_group_check/);

    // Invalid sha256 formats rejected
    for (const badSha of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "z".repeat(64)]) {
      await expect(
        pool.query(
          `UPDATE tasks
              SET contract_approved_at = now(),
                  contract_approved_by = $1,
                  contract_approved_sha256 = $2
            WHERE id = $3`,
          [userId, badSha, task1Id],
        ),
      ).rejects.toThrow(/tasks_contract_approved_sha256_check/);
    }

    // Valid approval succeeds
    await pool.query(
      `UPDATE tasks
          SET contract_approved_at = now(),
              contract_approved_by = $1,
              contract_approved_sha256 = $2
        WHERE id = $3`,
      [userId, VALID_SHA64, task1Id],
    );

    // Updating another column (title, description, status) preserves approval
    await pool.query(
      "UPDATE tasks SET title = 'Task 1 Renamed', description = 'New desc', status = 'TODO' WHERE id = $1",
      [task1Id],
    );
    const afterOtherUpdate = await pool.query<{
      contract_approved_at: Date | null;
      contract_approved_by: string | null;
      contract_approved_sha256: string | null;
    }>(
      "SELECT contract_approved_at, contract_approved_by, contract_approved_sha256 FROM tasks WHERE id = $1",
      [task1Id],
    );
    expect(afterOtherUpdate.rows[0]?.contract_approved_at).not.toBeNull();
    expect(afterOtherUpdate.rows[0]?.contract_approved_by).toBe(userId);
    expect(afterOtherUpdate.rows[0]?.contract_approved_sha256).toBe(VALID_SHA64);

    // Updating contract clears all 3 approval columns via trigger
    await pool.query("UPDATE tasks SET contract = $1 WHERE id = $2", [contract2, task1Id]);
    const afterContractUpdate = await pool.query<{
      contract_approved_at: Date | null;
      contract_approved_by: string | null;
      contract_approved_sha256: string | null;
    }>(
      "SELECT contract_approved_at, contract_approved_by, contract_approved_sha256 FROM tasks WHERE id = $1",
      [task1Id],
    );
    expect(afterContractUpdate.rows[0]).toEqual({
      contract_approved_at: null,
      contract_approved_by: null,
      contract_approved_sha256: null,
    });

    // Re-approve, then set contract to NULL -> trigger clears approval
    await pool.query(
      `UPDATE tasks
          SET contract_approved_at = now(),
              contract_approved_by = $1,
              contract_approved_sha256 = $2
        WHERE id = $3`,
      [userId, VALID_SHA64_B, task1Id],
    );
    await pool.query("UPDATE tasks SET contract = NULL WHERE id = $1", [task1Id]);
    const afterNullContract = await pool.query<{
      contract_approved_at: Date | null;
      contract_approved_by: string | null;
      contract_approved_sha256: string | null;
    }>(
      "SELECT contract_approved_at, contract_approved_by, contract_approved_sha256 FROM tasks WHERE id = $1",
      [task1Id],
    );
    expect(afterNullContract.rows[0]).toEqual({
      contract_approved_at: null,
      contract_approved_by: null,
      contract_approved_sha256: null,
    });

    // Issue group CHECK: partial NULLs rejected
    await expect(
      pool.query(
        "UPDATE tasks SET github_issue_repo_id = 900000901, github_issue_number = 10 WHERE id = $1",
        [task1Id],
      ),
    ).rejects.toThrow(/tasks_github_issue_group_check/);

    // Non-positive issue number rejected
    await expect(
      pool.query(
        `UPDATE tasks
            SET github_issue_repo_id = 900000901,
                github_issue_number = 0,
                github_issue_url = 'https://github.com/example-org/repo-one/issues/0',
                github_issue_created_at = now()
          WHERE id = $1`,
        [task1Id],
      ),
    ).rejects.toThrow(/tasks_github_issue_number_check/);

    // Valid issue assignment succeeds on task1
    await pool.query(
      `UPDATE tasks
          SET github_issue_repo_id = 900000901,
              github_issue_number = 42,
              github_issue_url = 'https://github.com/example-org/repo-one/issues/42',
              github_issue_created_at = now()
        WHERE id = $1`,
      [task1Id],
    );

    // Duplicate (repo_id, issue_number) on task2 rejected by UNIQUE constraint
    await expect(
      pool.query(
        `UPDATE tasks
            SET github_issue_repo_id = 900000901,
                github_issue_number = 42,
                github_issue_url = 'https://github.com/example-org/repo-one/issues/42',
                github_issue_created_at = now()
          WHERE id = $1`,
        [task2Id],
      ),
    ).rejects.toThrow(/tasks_github_issue_repo_number_unique/);
  });
});
