import { createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

/** D-6 slice D6-4a: worker API for the runner VPS. Fake data and fake tokens only. */
const TOKEN = "wkr_FAKE_worker_token_for_tests_only_0001";
const OTHER_TOKEN = "wkr_FAKE_worker_token_for_tests_only_0002";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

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

let pool: Pool;
let app: INestApplication;
let disabledApp: INestApplication;
let orgId = "";
let projectId = "";
let workerId = "";
let userId = "";

const api = () => request(app.getHttpServer());
const auth = { Authorization: `Bearer ${TOKEN}` };

async function queueRun(num: number, approved: boolean, onWorker: string = workerId): Promise<string> {
  const taskId = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, description, contract) VALUES ($1, $2, $3, $4, 'Mô tả giả', $5) RETURNING id`,
      [orgId, projectId, num, `Task giả ${num}`, JSON.stringify(contract)],
    )
  ).rows[0]!.id;
  if (approved) {
    await pool.query(
      "UPDATE tasks SET contract_approved_at = now(), contract_approved_by = $2, contract_approved_sha256 = $3 WHERE id = $1",
      [taskId, userId, canonicalContractSha256(contract)],
    );
  }
  return (
    await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgId, taskId, onWorker],
    )
  ).rows[0]!.id;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });
  orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  projectId = (
    await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-remote', 'Proj Remote') RETURNING id", [orgId])
  ).rows[0]!.id;
  workerId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-remote', 'Worker Remote', 'remote_coding', '/srv/workers/test-remote', true) RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;
  userId = (await pool.query<{ id: string }>("SELECT id FROM users ORDER BY created_at LIMIT 1")).rows[0]!.id;

  app = await createApp({
    config: testConfig({
      workerApi: { enabled: true, tokenSha256: [sha(TOKEN)], legacyTokenOrg: "org-test-a", leaseMs: 120_000, heartbeatMs: 40_000 },
    }),
    pool,
    githubClient: noGithub,
  });
  await app.init();
  disabledApp = await createApp({ config: testConfig(), pool, githubClient: noGithub });
  await disabledApp.init();
});

afterAll(async () => {
  await app?.close();
  await disabledApp?.close();
  await pool?.end();
});

describe("worker API (D6-4a)", () => {
  it("is invisible when disabled and rejects missing or wrong tokens", async () => {
    await request(disabledApp.getHttpServer())
      .post("/worker-api/v1/instances")
      .set(auth)
      .send({ label: "runner-1" })
      .expect(404);
    await api().post("/worker-api/v1/instances").send({ label: "runner-1" }).expect(401);
    await api().post("/worker-api/v1/instances").set({ Authorization: `Bearer ${OTHER_TOKEN}` }).send({ label: "runner-1" }).expect(401);
    await api().post("/worker-api/v1/instances").set({ Authorization: "Basic abc" }).send({ label: "runner-1" }).expect(401);
    await api().post("/worker-api/v1/instances").set(auth).send({ label: "bad label!" }).expect(422);
  });

  it("registers, claims an approved run with its contract, renews the lease and completes it", async () => {
    const reg = await api().post("/worker-api/v1/instances").set(auth).send({ label: "runner-1", maxConcurrency: 1 }).expect(201);
    const instanceId = reg.body.instanceId as string;
    expect(reg.body).toEqual({ instanceId, leaseMs: 120_000, heartbeatMs: 40_000 });
    const label = await pool.query<{ label: string }>("SELECT label FROM worker_instances WHERE id = $1", [instanceId]);
    expect(label.rows[0]!.label).toBe("remote:runner-1");

    expect((await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body).toEqual({ run: null });

    const runId = await queueRun(101, true);
    const claimed = (await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body.run;
    expect(claimed).toMatchObject({
      runId,
      attempt: 1,
      orgSlug: "org-test-a",
      projectSlug: "proj-remote",
      taskNumber: 101,
      title: "Task giả 101",
      description: "Mô tả giả",
      contract,
    });
    expect(claimed.claimToken).toMatch(/^[0-9a-f-]{36}$/);

    // Concurrency 1: nothing else is handed out while the run is held.
    await queueRun(102, true);
    expect((await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body).toEqual({ run: null });

    const hb = await api()
      .post(`/worker-api/v1/instances/${instanceId}/heartbeat`)
      .set(auth)
      .send({ runs: [{ runId, claimToken: claimed.claimToken }] })
      .expect(200);
    expect(hb.body).toEqual({ renewed: [runId], lost: [] });

    // Wrong instance or wrong claim token cannot finish the run.
    const other = (await api().post("/worker-api/v1/instances").set(auth).send({ label: "runner-2" }).expect(201)).body.instanceId;
    const body = { claimToken: claimed.claimToken, status: "SUCCEEDED", summary: "draft PR #1 token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" };
    expect((await api().post(`/worker-api/v1/runs/${runId}/complete`).set(auth).send({ ...body, instanceId: other }).expect(200)).body).toEqual({
      applied: false,
    });
    expect(
      (
        await api()
          .post(`/worker-api/v1/runs/${runId}/complete`)
          .set(auth)
          .send({ ...body, instanceId, claimToken: "00000000-0000-4000-8000-000000000000" })
          .expect(200)
      ).body,
    ).toEqual({ applied: false });

    expect((await api().post(`/worker-api/v1/runs/${runId}/complete`).set(auth).send({ ...body, instanceId }).expect(200)).body).toEqual({
      applied: true,
    });
    const run = await pool.query<{ status: string; output_summary: string }>("SELECT status, output_summary FROM agent_runs WHERE id = $1", [runId]);
    expect(run.rows[0]!.status).toBe("SUCCEEDED");
    expect(run.rows[0]!.output_summary).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");

    // Stopped instances get 410 on heartbeat and no more runs.
    await api().post(`/worker-api/v1/instances/${instanceId}/stop`).set(auth).expect(204);
    await api().post(`/worker-api/v1/instances/${instanceId}/heartbeat`).set(auth).send({}).expect(410);
    expect((await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body).toEqual({ run: null });
    await api().post(`/worker-api/v1/instances/${other}/stop`).set(auth).expect(204);
  });

  it("hands out no contract when the task contract is not approved", async () => {
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE status = 'QUEUED'");
    const instanceId = (await api().post("/worker-api/v1/instances").set(auth).send({ label: "runner-3" }).expect(201)).body.instanceId;
    const runId = await queueRun(103, false);
    const claimed = (await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body.run;
    expect(claimed.runId).toBe(runId);
    expect(claimed.contract).toBeNull();
    await api().post(`/worker-api/v1/instances/not-a-uuid/claim`).set(auth).expect(422);
  });

  it("routes runs by worker type: the API only hands out remote_coding runs, the mock loop only mock runs (D6-6a)", async () => {
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE status = 'QUEUED'");
    const mockWorkerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-mock-route', 'Worker Mock', 'mock', '/srv/workers/test-mock-route', true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    // The mock run is queued first, so a type-blind claim (the bug D6-6a fixes) would hand it out first.
    const mockRunId = await queueRun(901, true, mockWorkerId);
    const remoteRunId = await queueRun(902, true);

    const instanceId = (await api().post("/worker-api/v1/instances").set(auth).send({ label: "runner-route", maxConcurrency: 4 }).expect(201)).body
      .instanceId;
    const first = (await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body.run;
    expect(first.runId).toBe(remoteRunId);
    expect((await api().post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body).toEqual({ run: null });
    const stillQueued = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [mockRunId]);
    expect(stillQueued.rows[0]!.status).toBe("QUEUED");

    // The in-process mock loop and worker-main (default type "mock") never take a remote_coding run.
    const remoteRun2 = await queueRun(903, true);
    const queue = app.get(RunQueue);
    const mockClaim = await queue.claim();
    expect(mockClaim?.id).toBe(mockRunId);
    expect(await queue.claim()).toBeNull();
    const remote2 = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [remoteRun2]);
    expect(remote2.rows[0]!.status).toBe("QUEUED");
    await api().post(`/worker-api/v1/instances/${instanceId}/stop`).set(auth).expect(204);
  });
});
