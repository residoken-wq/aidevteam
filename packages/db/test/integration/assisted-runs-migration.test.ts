import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/migrate";
import { cleanupMigrationsDir, migrationsDirUpTo, resetSchema, testPool } from "./helpers";

const ALL_RUN_STATUSES = ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"] as const;
type RunStatus = (typeof ALL_RUN_STATUSES)[number];

interface AgentRunRow {
  id: string;
  org_id: string;
  task_id: string;
  worker_id: string | null;
  status: RunStatus;
  execution_mode?: string;
  assisted_tool?: string | null;
  assisted_pr_url?: string | null;
  [key: string]: unknown;
}

interface ColumnMeta {
  column_name: string;
  is_nullable: string;
  data_type: string;
  column_default: string | null;
}

interface MigrationRow {
  version: string;
  name: string;
  checksum: string;
  applied_at: Date;
}

/** QA-MIG-063: dedicated migration test for 0063_assisted_runs (up, backfill defaults, constraints, guarded down). Fake data only. */
describe("Migration 0063_assisted_runs (QA-MIG-063)", { timeout: 120_000 }, () => {
  const pool: Pool = testPool();
  const prevTarget = loadMigrations().find((m) => m.version === "0062");
  const target = loadMigrations().find((m) => m.name === "assisted_runs");
  if (!prevTarget) throw new Error("0062 migration not found");
  if (!target || target.version !== "0063") throw new Error("0063_assisted_runs migration not found");

  let migDir0062: string | undefined;
  let migDir0063: string | undefined;

  beforeEach(async () => {
    migDir0062 = migDir0062 ?? migrationsDirUpTo(prevTarget.version);
    migDir0063 = migDir0063 ?? migrationsDirUpTo(target.version);
    await resetSchema(pool);
  });

  afterAll(async () => {
    cleanupMigrationsDir(migDir0062);
    cleanupMigrationsDir(migDir0063);
    await pool.end();
  });

  async function seedBaseFixture(): Promise<{
    orgId: string;
    projectId: string;
    workerId: string;
    userId: string;
    instanceId: string;
  }> {
    const orgId = (
      await pool.query<{ id: string }>(
        "INSERT INTO orgs (slug, name) VALUES ('org-assisted-mig', 'Org Assisted Mig') RETURNING id",
      )
    ).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-assisted-mig', 'Proj Assisted Mig') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'w-assisted-mig', 'Worker Assisted Mig', 'mock', '/srv/workers/assisted-mig') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const userId = (
      await pool.query<{ id: string }>(
        "INSERT INTO users (github_user_id, github_login) VALUES (900000201, 'test-user-01') RETURNING id",
      )
    ).rows[0]!.id;
    const instanceId = (
      await pool.query<{ id: string }>(
        "INSERT INTO worker_instances (label, org_id) VALUES ('local:assisted-mig-1', $1) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    return { orgId, projectId, workerId, userId, instanceId };
  }

  async function createTask(orgId: string, projectId: string, num: number): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id",
        [orgId, projectId, num, `Task Assisted Mig ${num}`],
      )
    ).rows[0]!.id;
  }

  async function getAgentRunsSchema(): Promise<{ columns: ColumnMeta[]; constraints: string[] }> {
    const colsRes = await pool.query<ColumnMeta>(
      `SELECT column_name, is_nullable, data_type, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agent_runs'
        ORDER BY ordinal_position`,
    );
    const conRes = await pool.query<{ conname: string }>(
      `SELECT conname
         FROM pg_constraint
        WHERE conrelid = 'agent_runs'::regclass
        ORDER BY conname`,
    );
    return {
      columns: colsRes.rows,
      constraints: conRes.rows.map((r) => r.conname),
    };
  }

  it("preserves pre-0063 agent_runs across all statuses and dependent rows, accepts 0.15.0 inserts, and guards down migration", async () => {
    // 1. Migrate up to 0062 only.
    const preVersions = loadMigrations(migDir0062).map((m) => m.version);
    expect(await migrateUp(pool, migDir0062)).toEqual(preVersions);

    const { orgId, projectId, workerId, userId, instanceId } = await seedBaseFixture();

    // Insert one agent_run in every schema-allowed status (distinct tasks to respect agent_runs_one_active_per_task_uniq).
    const runIdsByStatus = new Map<RunStatus, string>();
    for (let i = 0; i < ALL_RUN_STATUSES.length; i++) {
      const targetStatus = ALL_RUN_STATUSES[i]!;
      const taskId = await createTask(orgId, projectId, i + 1);
      const runId = (
        await pool.query<{ id: string }>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, created_by_user_id, idempotency_key)
           VALUES ($1, $2, $3, 'QUEUED', $4, $5, $6)
           RETURNING id`,
          [orgId, taskId, workerId, i + 1, userId, `idem-mig-0063-${i + 1}`],
        )
      ).rows[0]!.id;

      if (targetStatus === "RUNNING") {
        await pool.query(
          `UPDATE agent_runs
              SET status = 'RUNNING',
                  started_at = now(),
                  lease_owner = $2,
                  claim_token = gen_random_uuid(),
                  lease_expires_at = now() + interval '5 minutes',
                  awaiting_approval_since = now()
            WHERE id = $1`,
          [runId, instanceId],
        );
      } else if (targetStatus === "CANCELLED") {
        await pool.query(
          `UPDATE agent_runs
              SET status = 'CANCELLED',
                  finished_at = now(),
                  log = 'cancelled before start'
            WHERE id = $1`,
          [runId],
        );
      } else if (targetStatus === "SUCCEEDED" || targetStatus === "FAILED" || targetStatus === "INTERRUPTED") {
        await pool.query(
          `UPDATE agent_runs
              SET status = 'RUNNING',
                  started_at = now()
            WHERE id = $1`,
          [runId],
        );
        await pool.query(
          `UPDATE agent_runs
              SET status = $2,
                  finished_at = now(),
                  output_summary = $3,
                  log = $4,
                  error_code = $5
            WHERE id = $1`,
          [
            runId,
            targetStatus,
            targetStatus === "SUCCEEDED" ? "done summary" : null,
            `log for ${targetStatus}`,
            targetStatus === "SUCCEEDED" ? null : `err_${targetStatus.toLowerCase()}`,
          ],
        );
      }
      runIdsByStatus.set(targetStatus, runId);
    }

    // Dependent rows referencing agent_runs: run_events, run_patch_proposals, run_tool_approvals.
    const runningRunId = runIdsByStatus.get("RUNNING")!;
    const succeededRunId = runIdsByStatus.get("SUCCEEDED")!;
    await pool.query(
      `INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted)
       VALUES ($1, $2, 1, 'turn', '{"turn":1}'::jsonb),
              ($3, $2, 1, 'finished', '{"ok":true}'::jsonb)`,
      [runningRunId, orgId, succeededRunId],
    );
    await pool.query(
      `INSERT INTO run_patch_proposals (org_id, run_id, summary, patch, touched_paths, notes)
       VALUES ($1, $2, 'Sample patch', 'diff --git a/a b/a', ARRAY['a.ts'], ARRAY['note 1'])`,
      [orgId, succeededRunId],
    );
    await pool.query(
      `INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary)
       VALUES ($1, $2, 'Bash', 'git status')`,
      [runningRunId, orgId],
    );

    // Snapshot all rows before applying 0063.
    const preRunsRes = await pool.query<AgentRunRow>("SELECT * FROM agent_runs ORDER BY id");
    const preColumnNames = preRunsRes.fields.map((f) => f.name);
    const preRuns = preRunsRes.rows;
    expect(preRuns).toHaveLength(ALL_RUN_STATUSES.length);
    expect(new Set(preRuns.map((r) => r.status))).toEqual(new Set(ALL_RUN_STATUSES));

    const preEvents = (await pool.query("SELECT * FROM run_events ORDER BY run_id, seq")).rows;
    const preProposals = (await pool.query("SELECT * FROM run_patch_proposals ORDER BY id")).rows;
    const preApprovals = (await pool.query("SELECT * FROM run_tool_approvals ORDER BY id")).rows;

    // Apply 0063.
    expect(await migrateUp(pool, migDir0063)).toEqual([target.version]);

    const postRunsRes = await pool.query<AgentRunRow>("SELECT * FROM agent_runs ORDER BY id");
    expect(postRunsRes.rows).toHaveLength(preRuns.length);
    for (let i = 0; i < preRuns.length; i++) {
      const preRow = preRuns[i]!;
      const postRow = postRunsRes.rows[i]!;
      for (const col of preColumnNames) {
        expect(postRow[col]).toEqual(preRow[col]);
      }
      expect(postRow.execution_mode).toBe("worker");
      expect(postRow.assisted_tool).toBeNull();
      expect(postRow.assisted_pr_url).toBeNull();
    }

    expect((await pool.query("SELECT * FROM run_events ORDER BY run_id, seq")).rows).toEqual(preEvents);
    expect((await pool.query("SELECT * FROM run_patch_proposals ORDER BY id")).rows).toEqual(preProposals);
    expect((await pool.query("SELECT * FROM run_tool_approvals ORDER BY id")).rows).toEqual(preApprovals);

    // 2. After 0063, an INSERT written the 0.15.0 way (worker_id set, no execution_mode) succeeds and gets 'worker'.
    const legacyTaskId = await createTask(orgId, projectId, 100);
    const legacyInsert = (
      await pool.query<AgentRunRow>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
         VALUES ($1, $2, $3, 'QUEUED')
         RETURNING id, worker_id, execution_mode, assisted_tool, assisted_pr_url`,
        [orgId, legacyTaskId, workerId],
      )
    ).rows[0]!;
    expect(legacyInsert.worker_id).toBe(workerId);
    expect(legacyInsert.execution_mode).toBe("worker");
    expect(legacyInsert.assisted_tool).toBeNull();
    expect(legacyInsert.assisted_pr_url).toBeNull();

    // 4. Down is refused while an assisted run exists and leaves schema, rows and migrations table unchanged.
    const assistedTaskId = await createTask(orgId, projectId, 101);
    const assistedRunId = (
      await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool, assisted_pr_url)
         VALUES ($1, $2, NULL, 'assisted', 'claude_code', 'https://github.com/example-org/example-repo/pull/42')
         RETURNING id`,
        [orgId, assistedTaskId],
      )
    ).rows[0]!.id;

    const schemaBeforeFailedDown = await getAgentRunsSchema();
    const runsBeforeFailedDown = (await pool.query<AgentRunRow>("SELECT * FROM agent_runs ORDER BY id")).rows;
    const migrationsBeforeFailedDown = (
      await pool.query<MigrationRow>("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version")
    ).rows;

    await expect(migrateDown(pool, 1, migDir0063)).rejects.toThrow(/Cannot rollback 0063_assisted_runs/);

    expect(await getAgentRunsSchema()).toEqual(schemaBeforeFailedDown);
    expect((await pool.query<AgentRunRow>("SELECT * FROM agent_runs ORDER BY id")).rows).toEqual(runsBeforeFailedDown);
    expect(
      (await pool.query<MigrationRow>("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version")).rows,
    ).toEqual(migrationsBeforeFailedDown);

    // After deleting the assisted run, down succeeds, old rows are intact, worker_id is NOT NULL again.
    await pool.query("DELETE FROM agent_runs WHERE id = $1", [assistedRunId]);
    expect(await migrateDown(pool, 1, migDir0063)).toEqual([target.version]);

    const schemaAfterDown = await getAgentRunsSchema();
    expect(schemaAfterDown.columns.map((c) => c.column_name)).toEqual(preColumnNames);
    const workerIdColAfterDown = schemaAfterDown.columns.find((c) => c.column_name === "worker_id");
    expect(workerIdColAfterDown?.is_nullable).toBe("NO");
    expect(schemaAfterDown.constraints).not.toContain("agent_runs_execution_mode_check");
    expect(schemaAfterDown.constraints).not.toContain("agent_runs_execution_mode_values_check");
    expect(schemaAfterDown.constraints).not.toContain("agent_runs_assisted_tool_check");
    expect(schemaAfterDown.constraints).not.toContain("agent_runs_assisted_pr_url_check");

    const migrationsAfterDown = (
      await pool.query<{ version: string }>("SELECT version FROM schema_migrations ORDER BY version")
    ).rows.map((r) => r.version);
    expect(migrationsAfterDown).not.toContain(target.version);
    expect(migrationsAfterDown[migrationsAfterDown.length - 1]).toBe(prevTarget.version);

    // Old pre-0063 rows (and the 0.15.0-style row) are intact.
    const preRunIds = new Set(preRuns.map((r) => r.id));
    const postDownRunsRes = await pool.query<AgentRunRow>("SELECT * FROM agent_runs ORDER BY id");
    expect(postDownRunsRes.fields.map((f) => f.name)).toEqual(preColumnNames);
    expect(postDownRunsRes.rows).toHaveLength(preRuns.length + 1);
    const postDownOriginalRuns = postDownRunsRes.rows.filter((r) => preRunIds.has(r.id));
    expect(postDownOriginalRuns).toEqual(preRuns);
    expect((await pool.query("SELECT * FROM run_events ORDER BY run_id, seq")).rows).toEqual(preEvents);
    expect((await pool.query("SELECT * FROM run_patch_proposals ORDER BY id")).rows).toEqual(preProposals);
    expect((await pool.query("SELECT * FROM run_tool_approvals ORDER BY id")).rows).toEqual(preApprovals);

    // worker_id NOT NULL is enforced again.
    const nullWorkerTaskId = await createTask(orgId, projectId, 102);
    await expect(
      pool.query("INSERT INTO agent_runs (org_id, task_id, worker_id) VALUES ($1, $2, NULL)", [
        orgId,
        nullWorkerTaskId,
      ]),
    ).rejects.toMatchObject({ code: "23502" });

    // Then up works again.
    expect(await migrateUp(pool, migDir0063)).toEqual([target.version]);
    const schemaAfterReUp = await getAgentRunsSchema();
    expect(schemaAfterReUp.columns.find((c) => c.column_name === "worker_id")?.is_nullable).toBe("YES");
    expect(schemaAfterReUp.constraints).toContain("agent_runs_execution_mode_check");

    await pool.query(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool)
       VALUES ($1, $2, NULL, 'assisted', 'codex')`,
      [orgId, nullWorkerTaskId],
    );
  });

  it("enforces all 0063 execution_mode, assisted_tool, and assisted_pr_url constraints", async () => {
    expect(await migrateUp(pool, migDir0063)).toEqual(loadMigrations(migDir0063).map((m) => m.version));

    const { orgId, projectId, workerId } = await seedBaseFixture();
    const taskId = await createTask(orgId, projectId, 1);

    // Worker run without worker_id -> agent_runs_execution_mode_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode) VALUES ($1, $2, NULL, 'worker')",
        [orgId, taskId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Worker run with assisted_tool -> agent_runs_execution_mode_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool) VALUES ($1, $2, $3, 'worker', 'claude_code')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Worker run with assisted_pr_url -> agent_runs_execution_mode_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_pr_url) VALUES ($1, $2, $3, 'worker', 'https://github.com/example-org/example-repo/pull/1')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Assisted run with worker_id -> agent_runs_execution_mode_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool) VALUES ($1, $2, $3, 'assisted', 'claude_code')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Assisted run without tool -> agent_runs_execution_mode_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool) VALUES ($1, $2, NULL, 'assisted', NULL)",
        [orgId, taskId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Unknown mode -> rejected (PostgreSQL evaluates agent_runs_execution_mode_check before
    // agent_runs_execution_mode_values_check alphabetically, and the former already requires 'worker' | 'assisted').
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode) VALUES ($1, $2, $3, 'manual')",
        [orgId, taskId, workerId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_execution_mode_check" });

    // Unknown tool -> agent_runs_assisted_tool_check
    await expect(
      pool.query(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool) VALUES ($1, $2, NULL, 'assisted', 'cursor')",
        [orgId, taskId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_assisted_tool_check" });

    // Bad PR URLs -> agent_runs_assisted_pr_url_check
    const badPrUrls = [
      "http://github.com/example-org/example-repo/pull/1", // http
      "https://gitlab.com/example-org/example-repo/pull/1", // other host
      "https://github.com/example-org/example-repo/pull/1/files", // trailing path
      "https://github.com/example-org/example-repo/pull/1/", // trailing slash
      "https://github.com/example-org/example-repo/pull/1?w=1", // query
      "https://github.com/example-org/example-repo/pull/0", // /pull/0
    ];
    for (const url of badPrUrls) {
      await expect(
        pool.query(
          "INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool, assisted_pr_url) VALUES ($1, $2, NULL, 'assisted', 'claude_code', $3)",
          [orgId, taskId, url],
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "agent_runs_assisted_pr_url_check" });
    }

    // Valid assisted runs for each allowed tool and valid PR URL succeed.
    const tools = ["claude_code", "codex", "agy"] as const;
    for (let i = 0; i < tools.length; i++) {
      const tId = await createTask(orgId, projectId, i + 10);
      const prUrl = i === 0 ? null : `https://github.com/example-org/example-repo/pull/${i + 1}`;
      const row = (
        await pool.query<AgentRunRow>(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, execution_mode, assisted_tool, assisted_pr_url)
           VALUES ($1, $2, NULL, 'assisted', $3, $4)
           RETURNING execution_mode, assisted_tool, assisted_pr_url`,
          [orgId, tId, tools[i], prUrl],
        )
      ).rows[0]!;
      expect(row.execution_mode).toBe("assisted");
      expect(row.assisted_tool).toBe(tools[i]);
      expect(row.assisted_pr_url).toBe(prUrl);
    }
  });
});
