import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type CodingPatchInput, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { runBranchName } from "../../src/runs/coding-runner";
import { createRemoteCodingRunner, RemoteRunQueue } from "../../src/runs/remote/remote-worker";
import { WorkerApiClient } from "../../src/runs/remote/worker-api-client";
import { WorkerProcess } from "../../src/runs/worker-process";
import type { WorkerRunDeps } from "../../src/runs/worker-run.service";
import { testConfig } from "../helpers";

/**
 * D-6 slice D6-4c end to end, all local and fake: Control Center API over real HTTP, the remote worker loop,
 * a real git "origin" on disk instead of GitHub, a fake Claude proposer and a fake GitHub PR API.
 */
const TOKEN = "wkr_FAKE_worker_token_for_tests_only_0001";
const FAKE_GH_TOKEN = "fake-installation-token-for-tests-0001";
const INSTALLATION_ID = 424242;
const REPO_ID = 990002;
const PATCH = ["--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-export const a = 1;", "+export const a = 2;", ""].join("\n");

const contract: TaskContract = {
  version: 1,
  objective: "Đổi hằng số a thành 2",
  acceptanceCriteria: [{ id: "AC-1", text: "a bằng 2" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
}

let tmp = "";
let origin = "";
let pool: Pool;
let app: INestApplication;
let baseUrl = "";
let orgId = "";
let projectId = "";
let workerId = "";
let userId = "";
let taskNumber = 300;
const proposeCalls: CodingPatchInput[] = [];
let onPropose: (() => Promise<void>) | null = null;
const prPayloads: Array<{ head: string; base: string; draft: true; title: string }> = [];

const deps: WorkerRunDeps = {
  installationId: INSTALLATION_ID,
  tokens: { getToken: async () => FAKE_GH_TOKEN },
  github: {
    createPullRequest: async (_token, _owner, _repo, payload) => {
      prPayloads.push(payload);
      return { number: 7, html_url: "https://github.com/example-org/remote-repo/pull/7" };
    },
    // The fake GitHub reads the branch head from the local origin, like GitHub would after the push.
    getPullRequest: async () => ({ head: { sha: git(origin, "rev-parse", `refs/heads/${prPayloads.at(-1)!.head}`) } }) as never,
  },
  proposer: {
    proposePatch: async (_orgId, input) => {
      proposeCalls.push(input);
      await onPropose?.();
      return { summary: "Đặt a = 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] };
    },
  },
};

async function queueRun(approved: boolean): Promise<{ runId: string; num: number; title: string }> {
  const num = ++taskNumber;
  const title = `Đổi hằng số ${num}`;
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
  return { runId, num, title };
}

/** Runs the real worker loop against the API until the run leaves QUEUED/RUNNING. */
async function runRemoteWorker(runId: string, heartbeatMs?: number): Promise<{ status: string; output_summary: string | null }> {
  const client = new WorkerApiClient({ baseUrl, token: TOKEN });
  const registered = await client.register("e2e", 1);
  const queue = new RemoteRunQueue(client, { instanceId: registered.instanceId });
  const runner = createRemoteCodingRunner(queue, client, {
    repoRoot: path.join(tmp, "repos"),
    worktreeRoot: path.join(tmp, "worktrees"),
    publish: true,
    testRemoteUrl: pathToFileURL(origin).href,
  });
  const worker = new WorkerProcess(
    null,
    { workerLabel: "remote:e2e", concurrency: 1, heartbeatMs: heartbeatMs ?? registered.heartbeatMs, leaseMs: registered.leaseMs, runnerTimeoutMs: 300_000 },
    { runQueue: queue, runner },
  );
  await worker.start();
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const row = (
        await pool.query<{ status: string; output_summary: string | null }>("SELECT status, output_summary FROM agent_runs WHERE id = $1", [runId])
      ).rows[0]!;
      if (row.status !== "QUEUED" && row.status !== "RUNNING") return row;
      if (Date.now() > deadline) throw new Error(`run still ${row.status}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    await worker.stop(10_000);
  }
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-worker-")));
  origin = path.join(tmp, "origin");
  fs.mkdirSync(path.join(origin, "src"), { recursive: true });
  fs.writeFileSync(path.join(origin, "src", "a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(origin, "README.md"), "# test\n");
  git(origin, "init", "-q", "-b", "main");
  git(origin, "config", "core.autocrlf", "false");
  git(origin, "add", ".");
  git(origin, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });
  orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  projectId = (
    await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-e2e', 'Proj E2E') RETURNING id", [orgId])
  ).rows[0]!.id;
  workerId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-e2e', 'Worker E2E', 'remote_coding', '/srv/workers/test-e2e', true) RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;
  userId = (await pool.query<{ id: string }>("SELECT id FROM users ORDER BY created_at LIMIT 1")).rows[0]!.id;
  await pool.query(
    `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
     VALUES ($1, $2, 'org-test-a', 900000001)`,
    [orgId, INSTALLATION_ID],
  );
  await pool.query(
    "INSERT INTO github_repositories (id, installation_id, full_name, default_branch) VALUES ($1, $2, 'example-org/remote-repo', 'main')",
    [REPO_ID, INSTALLATION_ID],
  );
  await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)", [orgId, projectId, REPO_ID]);

  app = await createApp({
    config: testConfig({
      workerApi: {
        enabled: true,
        tokenSha256: [createHash("sha256").update(TOKEN).digest("hex")],
        legacyTokenOrg: "org-test-a",
        leaseMs: 120_000,
        heartbeatMs: 40_000,
        coding: { enabled: true, publishEnabled: true, appId: 1, installationId: INSTALLATION_ID, privateKeyFile: null },
      },
    }),
    pool,
    githubClient: noGithub,
    workerRunDeps: deps,
  });
  await app.listen(0, "127.0.0.1");
  baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

async function storedEvents(runId: string) {
  return (
    await pool.query<{ kind: string; payload_redacted: Record<string, unknown> }>(
      "SELECT kind, payload_redacted FROM run_events WHERE run_id = $1 ORDER BY seq",
      [runId],
    )
  ).rows;
}

describe("remote worker end to end (D6-4c)", { timeout: 120_000 }, () => {
  it("mirrors, proposes, commits, pushes the run branch and opens a draft PR through the Worker API", async () => {
    const mainBefore = git(origin, "rev-parse", "refs/heads/main");
    const { runId, num, title } = await queueRun(true);
    const row = await runRemoteWorker(runId);

    expect(row.status).toBe("SUCCEEDED");
    const branch = runBranchName(num, title, runId);
    const head = git(origin, "rev-parse", `refs/heads/${branch}`);
    expect(row.output_summary).toContain("draft PR #7");
    expect(row.output_summary).toContain(head);
    expect(git(origin, "show", `${head}:src/a.ts`)).toBe("export const a = 2;");
    expect(git(origin, "rev-parse", `${head}^`)).toBe(mainBefore);
    expect(git(origin, "rev-parse", "refs/heads/main")).toBe(mainBefore);

    expect(proposeCalls).toHaveLength(1);
    expect(proposeCalls[0]!.files.map((f) => f.path)).toEqual(["src/a.ts"]);
    expect(proposeCalls[0]!.taskDescription).toContain("AC-1: a bằng 2");
    expect(prPayloads).toEqual([expect.objectContaining({ head: branch, base: "main", draft: true })]);

    const actions = (
      await pool.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE target_type = 'agent_run' AND target_id = $1 ORDER BY id",
        [runId],
      )
    ).rows.map((r) => r.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "worker_api.fetch_token_issued",
        "worker_api.patch_proposed",
        "worker_api.push_token_issued",
        "worker_api.pull_request_requested",
        "worker_api.pull_request_opened",
      ]),
    );
    // RUN-PROGRESS-1: stored with SDK_AGENT_ENABLED off; the contract has no test commands.
    expect(await storedEvents(runId)).toEqual(
      ["repo_prepared", "agent_started", "patch_ready", "push_done"].map((milestone) => ({ kind: "turn", payload_redacted: { milestone } })),
    );
  });

  it("fails the run without calling Claude when the contract is not approved", async () => {
    proposeCalls.length = 0;
    const { runId } = await queueRun(false);
    const row = await runRemoteWorker(runId);
    expect(row.status).toBe("FAILED");
    expect(row.output_summary).toContain("contract_not_approved");
    expect(proposeCalls).toEqual([]);
  });

  it("RUN-CANCEL-1: a run cancelled during the proposal stays CANCELLED and pushes nothing", async () => {
    const { runId, num, title } = await queueRun(true);
    const prsBefore = prPayloads.length;
    let release: () => void = () => undefined;
    onPropose = async () => {
      // Milestones are sent in the background and dropped after the abort: wait for both before cancelling.
      await vi.waitFor(async () => expect(await storedEvents(runId)).toHaveLength(2), { timeout: 10_000 });
      await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [runId]);
      // The model call outlives the cancel, as a real one would; only the abort lets the worker drain in time.
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    try {
      expect((await runRemoteWorker(runId, 100)).status).toBe("CANCELLED");
      // stop() drained within 10 s, so the runner already cleaned up although the proposal never returned.
      expect(fs.existsSync(path.join(tmp, "worktrees", runId))).toBe(false);
    } finally {
      onPropose = null;
      release();
    }
    const row = (
      await pool.query<{ status: string; output_summary: string | null }>("SELECT status, output_summary FROM agent_runs WHERE id = $1", [runId])
    ).rows[0]!;
    expect(row).toEqual({ status: "CANCELLED", output_summary: null });
    expect((await storedEvents(runId)).map((e) => e.payload_redacted.milestone)).toEqual(["repo_prepared", "agent_started"]);
    expect(prPayloads).toHaveLength(prsBefore);
    expect(() => git(origin, "rev-parse", "--verify", "--quiet", `refs/heads/${runBranchName(num, title, runId)}`)).toThrow();
  });
});
