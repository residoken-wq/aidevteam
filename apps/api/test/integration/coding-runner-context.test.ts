import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCodingRunContext } from "../../src/runs/coding-runner";
import { RunQueue } from "../../src/runs/run-queue.service";

/** D-6 (D6-1): the coding runner reads task, contract and slugs for a claimed run. Fake data only. */
let pool: Pool;

const contract: TaskContract = {
  version: 1,
  objective: "Mục tiêu giả",
  acceptanceCriteria: [{ id: "AC-1", text: "Tiêu chí giả" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 4 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });
});

afterAll(async () => {
  await pool?.end();
});

describe("loadCodingRunContext", () => {
  it("returns org/project slugs, task fields and the approved contract hash for a run", async () => {
    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-coding', 'Proj Coding') RETURNING id", [orgId])
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-coding', 'Worker Coding', 'mock', '/srv/workers/test-coding', true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        `INSERT INTO tasks (org_id, project_id, number, title, description, contract)
         VALUES ($1, $2, 42, 'Task giả', 'Mô tả giả', $3) RETURNING id`,
        [orgId, projectId, JSON.stringify(contract)],
      )
    ).rows[0]!.id;
    const runId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      )
    ).rows[0]!.id;

    const before = await loadCodingRunContext(pool, runId);
    expect(before).toEqual({
      orgId,
      orgSlug: "org-test-a",
      projectSlug: "proj-coding",
      taskNumber: 42,
      title: "Task giả",
      description: "Mô tả giả",
      contract,
      contractApprovedSha256: null,
      providerAccountId: null,
      agentModel: null,
    });

    const userId = (await pool.query<{ id: string }>("SELECT id FROM users ORDER BY created_at LIMIT 1")).rows[0]!.id;
    const sha = canonicalContractSha256(contract);
    await pool.query(
      "UPDATE tasks SET contract_approved_at = now(), contract_approved_by = $2, contract_approved_sha256 = $3 WHERE id = $1",
      [taskId, userId, sha],
    );
    expect((await loadCodingRunContext(pool, runId))?.contractApprovedSha256).toBe(sha);
    expect(await loadCodingRunContext(pool, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("reads recorded model and providerAccountId from agent_config_versions (including NULL), falls back for legacy runs, and uses new values for subsequent runs", async () => {
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE status = 'QUEUED'");
    const orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-coding-ver', 'Proj Coding Ver') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-coding-ver', 'Worker Coding Ver', 'mock', '/srv/workers/test-coding-ver', true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const acct1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider, license_status) VALUES ($1, 'pa-ctx-1', 'PA Ctx 1', 'anthropic', 'approved') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const acct2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO provider_accounts (org_id, slug, name, provider, license_status) VALUES ($1, 'pa-ctx-2', 'PA Ctx 2', 'anthropic', 'approved') RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name, model, provider_account_id) VALUES ($1, 'agent-ctx-ver', 'Agent Ctx Ver', 'claude-model-v1', $2) RETURNING id",
        [orgId, acct1],
      )
    ).rows[0]!.id;

    const queue = new RunQueue(pool);

    // Run 1: claimed at v1 (claude-model-v1, acct1)
    const task1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract, agent_id) VALUES ($1, $2, 101, 'Task v1', $3, $4) RETURNING id",
        [orgId, projectId, JSON.stringify(contract), agentId],
      )
    ).rows[0]!.id;
    const run1 = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, task1, workerId],
      )
    ).rows[0]!.id;
    expect((await queue.claim())?.id).toBe(run1);

    // Update agent to v2 (NULL, NULL) after run1 is claimed
    await pool.query("UPDATE agents SET model = NULL, provider_account_id = NULL, updated_at = now() WHERE id = $1", [agentId]);

    const ctx1 = await loadCodingRunContext(pool, run1);
    expect(ctx1?.providerAccountId).toBe(acct1);
    expect(ctx1?.agentModel).toBe("claude-model-v1");

    // Run 2: claimed at v2 (NULL, NULL)
    const task2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract, agent_id) VALUES ($1, $2, 102, 'Task v2', $3, $4) RETURNING id",
        [orgId, projectId, JSON.stringify(contract), agentId],
      )
    ).rows[0]!.id;
    const run2 = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, task2, workerId],
      )
    ).rows[0]!.id;
    expect((await queue.claim())?.id).toBe(run2);

    // Update agent to v3 (claude-model-v3, acct2) after run2 is claimed
    await pool.query("UPDATE agents SET model = 'claude-model-v3', provider_account_id = $2, updated_at = now() WHERE id = $1", [
      agentId,
      acct2,
    ]);

    // Run 2 must still return NULL/NULL (NOT acct2 / claude-model-v3)
    const ctx2 = await loadCodingRunContext(pool, run2);
    expect(ctx2?.providerAccountId).toBeNull();
    expect(ctx2?.agentModel).toBeNull();

    // Run 3 (legacy run without agent_config_version_id): reads live agent row (v3)
    const task3 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract, agent_id) VALUES ($1, $2, 103, 'Task legacy', $3, $4) RETURNING id",
        [orgId, projectId, JSON.stringify(contract), agentId],
      )
    ).rows[0]!.id;
    const legacyRun = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, task3, workerId],
      )
    ).rows[0]!.id;
    expect((await queue.claim())?.id).toBe(legacyRun);
    await pool.query("UPDATE agent_runs SET agent_config_version_id = NULL WHERE id = $1", [legacyRun]);
    const ctxLegacy = await loadCodingRunContext(pool, legacyRun);
    expect(ctxLegacy?.providerAccountId).toBe(acct2);
    expect(ctxLegacy?.agentModel).toBe("claude-model-v3");

    // Run 4 (new queued run claimed at v3): reads v3
    const task4 = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, contract, agent_id) VALUES ($1, $2, 104, 'Task v3', $3, $4) RETURNING id",
        [orgId, projectId, JSON.stringify(contract), agentId],
      )
    ).rows[0]!.id;
    const run4 = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, task4, workerId],
      )
    ).rows[0]!.id;
    expect((await queue.claim())?.id).toBe(run4);
    const ctx4 = await loadCodingRunContext(pool, run4);
    expect(ctx4?.providerAccountId).toBe(acct2);
    expect(ctx4?.agentModel).toBe("claude-model-v3");
  });
});
