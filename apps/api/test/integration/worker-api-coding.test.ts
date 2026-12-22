import { createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type CodingPatchInput, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { GithubAppPermissions } from "../../src/github/client/installation-token";
import { runBranchName } from "../../src/runs/coding-runner";
import type { WorkerRunDeps } from "../../src/runs/worker-run.service";
import { testConfig } from "../helpers";

/** D-6 slice D6-4b: run-scoped repo tokens, Claude proposals and draft PRs for remote workers. Fake data only. */
const TOKEN = "wkr_FAKE_worker_token_for_tests_only_0001";
const FAKE_GH_TOKEN = "fake-installation-token-for-tests-0001";
const INSTALLATION_ID = 424242;
const REPO_ID = 990001;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const HEAD_SHA = "a".repeat(40);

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
  forbiddenPaths: ["src/secret/**"],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

const tokenCalls: Array<{ permissions: GithubAppPermissions; installationId?: number; repos?: readonly number[] }> = [];
const proposeCalls: Array<{ orgId: string; input: CodingPatchInput }> = [];
const prCalls: Array<{ owner: string; repo: string; payload: { title: string; head: string; base: string; body: string; draft: true } }> = [];
let githubHeadSha = HEAD_SHA;

const deps: WorkerRunDeps = {
  installationId: INSTALLATION_ID,
  tokens: {
    getToken: async (permissions, installationId, repos) => {
      tokenCalls.push({ permissions: permissions!, installationId, repos });
      return FAKE_GH_TOKEN;
    },
  },
  github: {
    createPullRequest: async (_token, owner, repo, payload) => {
      prCalls.push({ owner, repo, payload });
      return { number: 7, html_url: "https://github.com/example-org/remote-repo/pull/7" };
    },
    getPullRequest: async () => ({ head: { sha: githubHeadSha } }) as never,
  },
  proposer: {
    proposePatch: async (orgId, input) => {
      proposeCalls.push({ orgId, input });
      return {
        summary: "Sửa giả",
        patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\n",
        touchedPaths: ["src/a.ts"],
        notes: [],
      };
    },
  },
};

let pool: Pool;
let app: INestApplication;
let noPublishApp: INestApplication;
let mockOnlyApp: INestApplication;
let orgId = "";
let projectId = "";
let workerId = "";
let userId = "";
let taskNumber = 200;

const auth = { Authorization: `Bearer ${TOKEN}` };
const workerApi = (coding: { enabled: boolean; publishEnabled: boolean }) => ({
  enabled: true,
  tokenSha256: [sha(TOKEN)],
  legacyTokenOrg: "org-test-a",
  // Each test leaves a RUNNING run behind; the global runner cap (default 3) is covered in runner-credentials.test.ts.
  globalMaxConcurrency: 10,
  leaseMs: 120_000,
  heartbeatMs: 40_000,
  coding: { ...coding, appId: 1, installationId: INSTALLATION_ID, privateKeyFile: null },
});

interface Held {
  runId: string;
  instanceId: string;
  claimToken: string;
  title: string;
  taskNumber: number;
}

/** Queues a run for a new task, registers an instance and claims it through the API. */
async function claimRun(target: INestApplication, approved = true): Promise<Held> {
  await pool.query("UPDATE agent_runs SET status = 'CANCELLED' WHERE status = 'QUEUED'");
  const num = ++taskNumber;
  const title = `Task giả ${num}`;
  const taskId = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, description, contract) VALUES ($1, $2, $3, $4, 'Mô tả giả', $5) RETURNING id`,
      [orgId, projectId, num, title, JSON.stringify(contract)],
    )
  ).rows[0]!.id;
  if (approved) {
    await pool.query(
      "UPDATE tasks SET contract_approved_at = now(), contract_approved_by = $2, contract_approved_sha256 = $3 WHERE id = $1",
      [taskId, userId, canonicalContractSha256(contract)],
    );
  }
  const runId = (
    await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgId, taskId, workerId],
    )
  ).rows[0]!.id;
  const server = target.getHttpServer();
  const instanceId = (await request(server).post("/worker-api/v1/instances").set(auth).send({ label: `runner-${num}` }).expect(201)).body
    .instanceId as string;
  const run = (await request(server).post(`/worker-api/v1/instances/${instanceId}/claim`).set(auth).expect(200)).body.run;
  expect(run.runId).toBe(runId);
  return { runId, instanceId, claimToken: run.claimToken as string, title, taskNumber: num };
}

const post = (target: INestApplication, held: Held, action: string, body: object) =>
  request(target.getHttpServer())
    .post(`/worker-api/v1/runs/${held.runId}/${action}`)
    .set(auth)
    .send({ instanceId: held.instanceId, claimToken: held.claimToken, ...body });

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
  await pool.query(
    "INSERT INTO github_repositories (id, installation_id, full_name, default_branch) VALUES ($1, $2, 'example-org/remote-repo', 'main')",
    [REPO_ID, INSTALLATION_ID],
  );
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'example-org', 900000001)
     ON CONFLICT (installation_id) DO NOTHING`,
    [orgId, INSTALLATION_ID],
  );
  await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)", [orgId, projectId, REPO_ID]);

  app = await createApp({
    config: testConfig({ workerApi: workerApi({ enabled: true, publishEnabled: true }) }),
    pool,
    githubClient: noGithub,
    workerRunDeps: deps,
  });
  await app.init();
  noPublishApp = await createApp({
    config: testConfig({ workerApi: workerApi({ enabled: true, publishEnabled: false }) }),
    pool,
    githubClient: noGithub,
    workerRunDeps: deps,
  });
  await noPublishApp.init();
  mockOnlyApp = await createApp({
    config: testConfig({ workerApi: workerApi({ enabled: false, publishEnabled: false }) }),
    pool,
    githubClient: noGithub,
  });
  await mockOnlyApp.init();
});

afterAll(async () => {
  await app?.close();
  await noPublishApp?.close();
  await mockOnlyApp?.close();
  await pool?.end();
});

beforeEach(() => {
  tokenCalls.length = 0;
  proposeCalls.length = 0;
  prCalls.length = 0;
  githubHeadSha = HEAD_SHA;
});

describe("worker API run services (D6-4b)", () => {
  it("is invisible unless coding is enabled, and needs the held run", async () => {
    const held = await claimRun(mockOnlyApp);
    await post(mockOnlyApp, held, "repo-token", { purpose: "fetch" }).expect(404);
    await post(mockOnlyApp, held, "propose-patch", { files: [{ path: "src/a.ts", content: "x\n" }] }).expect(404);

    const mine = await claimRun(app);
    await request(app.getHttpServer())
      .post(`/worker-api/v1/runs/${mine.runId}/repo-token`)
      .send({ instanceId: mine.instanceId, claimToken: mine.claimToken, purpose: "fetch" })
      .expect(401);
    const wrong = await post(app, { ...mine, claimToken: "00000000-0000-4000-8000-000000000000" }, "repo-token", { purpose: "fetch" }).expect(
      409,
    );
    expect(wrong.body.message).toBe("run_not_held");
    expect(tokenCalls).toEqual([]);
  });

  it("issues a read token scoped to the linked repo, and a push token once per claim only when publishing is on", async () => {
    const held = await claimRun(app);
    const res = await post(app, held, "repo-token", { purpose: "fetch" }).expect(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({ token: FAKE_GH_TOKEN, fullName: "example-org/remote-repo", defaultBranch: "main" });
    expect(tokenCalls).toEqual([{ permissions: { contents: "read", metadata: "read" }, installationId: INSTALLATION_ID, repos: [REPO_ID] }]);

    await post(app, held, "repo-token", { purpose: "push" }).expect(200);
    expect(tokenCalls[1]!.permissions).toEqual({ contents: "write", pull_requests: "write", metadata: "read" });
    expect((await post(app, held, "repo-token", { purpose: "push" }).expect(409)).body.message).toBe("push_token_already_issued");

    const other = await claimRun(noPublishApp);
    expect((await post(noPublishApp, other, "repo-token", { purpose: "push" }).expect(403)).body.message).toBe("publish_disabled");

    const audit = await pool.query<{ metadata: unknown }>(
      "SELECT metadata FROM audit_events WHERE target_type = 'agent_run' AND target_id = $1",
      [held.runId],
    );
    expect(audit.rows.length).toBe(2);
    expect(JSON.stringify(audit.rows)).not.toContain(FAKE_GH_TOKEN);
    expect(JSON.stringify(audit.rows)).not.toContain(held.claimToken);
  });

  it("proposes one patch per claim for contract files only, with the description built server-side", async () => {
    const held = await claimRun(app);
    const outside = await post(app, held, "propose-patch", { files: [{ path: "src/secret/key.ts", content: "x\n" }] }).expect(422);
    expect(outside.body.message).toBe("files_outside_contract");
    await post(app, held, "propose-patch", { files: [{ path: "docs/readme.md", content: "x\n" }] }).expect(422);
    await post(app, held, "propose-patch", {
      files: [
        { path: "src/a.ts", content: "x\n" },
        { path: "src/a.ts", content: "x\n" },
      ],
    }).expect(422);
    expect(proposeCalls).toEqual([]);

    // A body above the default 100 KB JSON limit is accepted on this route only.
    const big = "y".repeat(150_000);
    const ok = await post(app, held, "propose-patch", {
      files: [
        { path: "src/a.ts", content: "x\n" },
        { path: "src/b.ts", content: big },
      ],
    }).expect(200);
    expect(ok.body.proposal.touchedPaths).toEqual(["src/a.ts"]);
    expect(proposeCalls).toHaveLength(1);
    expect(proposeCalls[0]!.orgId).toBe(orgId);
    expect(proposeCalls[0]!.input.taskTitle).toBe(held.title);
    expect(proposeCalls[0]!.input.taskDescription).toContain("Objective: Mục tiêu giả");
    expect(proposeCalls[0]!.input.taskDescription).toContain("- AC-1: Tiêu chí giả");

    const again = await post(app, held, "propose-patch", { files: [{ path: "src/a.ts", content: "x\n" }] }).expect(409);
    expect(again.body.message).toBe("proposal_already_used");

    const unapproved = await claimRun(app, false);
    const res = await post(app, unapproved, "propose-patch", { files: [{ path: "src/a.ts", content: "x\n" }] }).expect(422);
    expect(res.body.message).toBe("contract_not_approved");
  });

  it("opens one draft PR for the run's own branch and reports a head mismatch", async () => {
    const held = await claimRun(app);
    const branch = runBranchName(held.taskNumber, held.title, held.runId);
    const bad = await post(app, held, "pull-request", { branch: "ai/t1-other-000000000000", headSha: HEAD_SHA, summary: "x" }).expect(422);
    expect(bad.body.message).toBe("branch_mismatch");

    const pr = await post(app, held, "pull-request", { branch, headSha: HEAD_SHA, summary: "Tóm tắt giả" }).expect(201);
    expect(pr.body).toEqual({ prNumber: 7, htmlUrl: "https://github.com/example-org/remote-repo/pull/7" });
    expect(prCalls).toHaveLength(1);
    expect(prCalls[0]).toMatchObject({ owner: "example-org", repo: "remote-repo", payload: { head: branch, base: "main", draft: true } });
    expect(prCalls[0]!.payload.title).toContain(`[proj-remote#${held.taskNumber}]`);
    expect(prCalls[0]!.payload.body).toContain(HEAD_SHA);

    const again = await post(app, held, "pull-request", { branch, headSha: HEAD_SHA, summary: "x" }).expect(409);
    expect(again.body.message).toBe("pull_request_already_requested");

    const moved = await claimRun(app);
    githubHeadSha = "b".repeat(40);
    const mismatch = await post(app, moved, "pull-request", {
      branch: runBranchName(moved.taskNumber, moved.title, moved.runId),
      headSha: HEAD_SHA,
      summary: "x",
    }).expect(409);
    expect(mismatch.body.message).toBe("pull_request_head_mismatch");

    const other = await claimRun(noPublishApp);
    await post(noPublishApp, other, "pull-request", {
      branch: runBranchName(other.taskNumber, other.title, other.runId),
      headSha: HEAD_SHA,
      summary: "x",
    }).expect(403);
  });
});
