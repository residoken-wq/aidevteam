import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadCodingRunContext } from "../../src/runs/coding-runner";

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
});
