import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";
const WORKER_TOKEN = "wkr_FAKE_worker_token_for_p2_05b_tests_0001";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const sampleContract: TaskContract = {
  version: 1,
  objective: "Implement feature",
  acceptanceCriteria: [{ id: "AC-1", text: "Tests pass" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

describe("P2-05B agent config versions & run claim attribution", { timeout: 60_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let queue: RunQueue;
  const tokens: Record<string, string> = {};
  let orgAId = "";
  let projA1Id = "";
  let projA2Id = "";

  async function sessionFor(githubUserId: number): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
      [githubUserId, createHash("sha256").update(token).digest()],
    );
    return token;
  }

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());
  const write = (method: "post" | "patch", pathStr: string, who: string) =>
    api()[method](pathStr).set("Origin", ORIGIN).set("Cookie", as(who));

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

    for (const id of [900000003, 900000004, 900000005, 900000009]) {
      await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [
        id,
      ]);
      await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
        id,
        `test-user-${id}`,
      ]);
    }
    await grantRole(pool, 900000002, "org-test-a", "viewer");
    await grantRole(pool, 900000003, "org-test-a", "maintainer");
    await grantRole(pool, 900000004, "org-test-b", "maintainer");
    await grantRole(pool, 900000005, "org-test-a", "project_member");

    tokens.viewerA = await sessionFor(900000002);
    tokens.maintA = await sessionFor(900000003);
    tokens.maintB = await sessionFor(900000004);
    tokens.pmA = await sessionFor(900000005);
    tokens.norole = await sessionFor(900000009);

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;

    app = await createApp({
      config: testConfig({
        defaultBudgetOrg: "org-test-a",
        sdkAgent: { enabled: true, upstreamUrl: "http://127.0.0.1:19999", modelAllowlist: ["claude-opus-5-5"], maxTokensCeiling: 4096, maxBodyBytes: 1024 * 1024 },
        workerApi: {
          enabled: true,
          tokenSha256: [sha(WORKER_TOKEN)],
          legacyTokenOrg: "org-test-a",
          leaseMs: 120_000,
          heartbeatMs: 40_000,
          coding: { enabled: true, publishEnabled: false, appId: null, installationId: null, privateKeyFile: null },
        },
      }),
      pool,
      githubClient: noGithub,
      workerRunDeps: {
        tokens: { getToken: async () => "fake-token" },
        github: {
          createPullRequest: async () => {
            throw new Error("not used");
          },
          getPullRequest: async () => {
            throw new Error("not used");
          },
        },
        proposer: {
          proposePatch: async () => {
            throw new Error("not used");
          },
        },
      },
    });
    await app.init();
    queue = app.get(RunQueue);

    // Projects and workers
    await write("post", "/projects", "maintA").send({ slug: "proj-ver-1", name: "Proj Ver 1" }).expect(201);
    await write("post", "/projects", "maintA").send({ slug: "proj-ver-2", name: "Proj Ver 2" }).expect(201);
    projA1Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'proj-ver-1'", [orgAId])
    ).rows[0]!.id;
    projA2Id = (
      await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = 'proj-ver-2'", [orgAId])
    ).rows[0]!.id;

    // Assign pmA ONLY to proj-ver-1
    const pmUserId = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000005")
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'read')",
      [orgAId, projA1Id, pmUserId],
    );

    await write("post", "/workers", "maintA")
      .send({ slug: "mock-ver-w", name: "Mock Ver Worker", type: "mock", workspacePath: "/tmp/mock-ver-w" })
      .expect(201);
    await write("post", "/workers", "maintA")
      .send({ slug: "remote-ver-w", name: "Remote Ver Worker", type: "remote_coding", workspacePath: "/tmp/remote-ver-w" })
      .expect(201);
    await pool.query(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'sdk-ver-w', 'SDK Ver Worker', 'sdk_agent', '/tmp/sdk-ver-w', true)",
      [orgAId],
    );
    await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000 WHERE id = $1", [
      orgAId,
    ]);

    // Provider accounts (with a synthetic secret_ref that must NEVER leak in responses)
    await write("post", "/provider-accounts", "maintA")
      .send({ slug: "pa-ver-a", name: "Provider Ver Alpha", provider: "anthropic" })
      .expect(201);
    await pool.query(
      `UPDATE provider_accounts
          SET license_status = 'approved',
              secret_ref = $1
        WHERE org_id = $2 AND slug = 'pa-ver-a'`,
      [["env", ":", "AIDEV_SECRET_FAKE_SHOULD_NOT_LEAK"].join(""), orgAId],
    );
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it("GET /agents/:id/versions returns paginated newest-first history with providerAccountName, never secret_ref, and enforces RBAC + cross-org 404", async () => {
    await write("post", "/agents", "maintA")
      .send({
        slug: "hist-agent",
        name: "History Agent",
        title: "Engineer",
        model: "claude-opus-5-5",
        providerAccountSlug: "pa-ver-a",
        capabilities: ["backend"],
        maxActiveTasks: 3,
      })
      .expect(201);

    const agentId = (
      await pool.query<{ id: string }>("SELECT id FROM agents WHERE org_id = $1 AND slug = 'hist-agent'", [orgAId])
    ).rows[0]!.id;

    // Non-config updates (enabled, archive/unarchive) do not create new versions
    await write("patch", "/agents/hist-agent", "maintA").send({ enabled: false }).expect(200);
    await write("patch", "/agents/hist-agent", "maintA").send({ enabled: true }).expect(200);

    // Config updates create v2 and v3
    await write("patch", "/agents/hist-agent", "maintA").send({ title: "Lead Engineer", maxActiveTasks: 5 }).expect(200);
    await write("patch", "/agents/hist-agent", "maintA").send({ model: null, description: "Updated desc" }).expect(200);

    // Works by UUID and by slug; viewer and project_member allowed, anon 401, norole 403
    await api().get(`/agents/${agentId}/versions`).expect(401);
    await api().get(`/agents/${agentId}/versions`).set("Cookie", as("norole")).expect(403);

    const byIdRes = await api().get(`/agents/${agentId}/versions`).set("Cookie", as("viewerA")).expect(200);
    const bySlugRes = await api().get("/agents/hist-agent/versions").set("Cookie", as("pmA")).expect(200);
    expect(byIdRes.body).toEqual(bySlugRes.body);

    const items = byIdRes.body.items as Array<Record<string, unknown>>;
    expect(items.map((x) => x.version)).toEqual([3, 2, 1]);
    expect(items[0]).toMatchObject({
      version: 3,
      name: "History Agent",
      title: "Lead Engineer",
      model: null,
      providerAccountSlug: "pa-ver-a",
      providerAccountName: "Provider Ver Alpha",
      description: "Updated desc",
      capabilities: ["backend"],
      maxActiveTasks: 5,
    });
    expect(items[2]).toMatchObject({
      version: 1,
      title: "Engineer",
      model: "claude-opus-5-5",
      providerAccountName: "Provider Ver Alpha",
    });

    // Must never contain secret_ref or orgId
    const serialized = JSON.stringify(byIdRes.body);
    expect(serialized).not.toContain("secret_ref");
    expect(serialized).not.toContain("secretRef");
    expect(serialized).not.toContain("AIDEV_SECRET_FAKE_SHOULD_NOT_LEAK");
    expect(serialized).not.toContain("orgId");
    expect(serialized).not.toContain("org_id");

    // Pagination (limit & offset)
    const page1 = await api().get(`/agents/${agentId}/versions?limit=2&offset=0`).set("Cookie", as("maintA")).expect(200);
    expect(page1.body.items.map((x: { version: number }) => x.version)).toEqual([3, 2]);
    expect(page1.body.limit).toBe(2);
    expect(page1.body.offset).toBe(0);

    const page2 = await api().get(`/agents/${agentId}/versions?limit=2&offset=2`).set("Cookie", as("maintA")).expect(200);
    expect(page2.body.items.map((x: { version: number }) => x.version)).toEqual([1]);

    // Validation rejects org_id / oversized limit
    await api().get(`/agents/${agentId}/versions?limit=101`).set("Cookie", as("maintA")).expect(422);
    await api().get(`/agents/${agentId}/versions?org_id=${orgAId}`).set("Cookie", as("maintA")).expect(422);

    // Cross-org isolation: Org B gets 404 by UUID and by slug
    await api().get(`/agents/${agentId}/versions`).set("Cookie", as("maintB")).expect(404);
    await api().get("/agents/hist-agent/versions").set("Cookie", as("maintB")).expect(404);
    await api().get("/agents/00000000-0000-4000-8000-000000000099/versions").set("Cookie", as("maintA")).expect(404);
    await api().get("/agents/..%2Fbad/versions").set("Cookie", as("maintA")).expect(404);
  });

  it("captures agent version at claim time (not dispatch time), preserves old run version on later edits, and captures new version on retry", async () => {
    await write("post", "/agents", "maintA")
      .send({ slug: "claim-agent", name: "Claim Agent", model: "claude-opus-5-5", providerAccountSlug: "pa-ver-a" })
      .expect(201);

    // Create task in proj-ver-1 assigned to claim-agent
    const tRes = await write("post", "/projects/proj-ver-1/tasks", "maintA")
      .send({ title: "Claim version task", agentSlug: "claim-agent" })
      .expect(201);
    const taskNum = tRes.body.number as number;
    await write("post", `/projects/proj-ver-1/tasks/${taskNum}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);

    // Dispatch run while agent is at v1 -> run is QUEUED, version must still be null!
    const dispatchRes = await write("post", `/projects/proj-ver-1/tasks/${taskNum}/dispatch`, "maintA")
      .send({ workerSlug: "mock-ver-w" })
      .expect(201);
    const run1Id = dispatchRes.body.id as string;
    expect(dispatchRes.body.agentConfigVersion).toBeNull();

    // Update agent to v2 BEFORE worker claims the run
    await write("patch", "/agents/claim-agent", "maintA").send({ model: null, title: "v2 title" }).expect(200);

    // Worker claims run -> transitions to RUNNING -> must record v2 (claim-time version)!
    const claimed1 = await queue.claim();
    expect(claimed1?.id).toBe(run1Id);

    const run1AfterClaim = await api().get(`/runs/${run1Id}`).set("Cookie", as("maintA")).expect(200);
    expect(run1AfterClaim.body.agentConfigVersion).toEqual({ version: 2, model: null });

    // project_member assigned to proj-ver-1 sees agentConfigVersion
    const pmAllowed = await api().get(`/runs/${run1Id}`).set("Cookie", as("pmA")).expect(200);
    expect(pmAllowed.body.agentConfigVersion).toEqual({ version: 2, model: null });

    // Update agent to v3 AFTER claim -> old run keeps v2!
    await write("patch", "/agents/claim-agent", "maintA").send({ model: "claude-opus-5-5" }).expect(200);

    const run1AfterEdit = await api().get(`/runs/${run1Id}`).set("Cookie", as("maintA")).expect(200);
    expect(run1AfterEdit.body.agentConfigVersion).toEqual({ version: 2, model: null });

    // Fail run1 with retryable errorCode 'timeout' -> retry run is QUEUED with null version
    await queue.complete(run1Id, claimed1!.claimToken, {
      status: "FAILED",
      summary: "Timed out",
      errorCode: "timeout",
    });

    const retryRows = await pool.query<{ id: string }>(
      "SELECT id FROM agent_runs WHERE retry_of = $1",
      [run1Id],
    );
    expect(retryRows.rows).toHaveLength(1);
    const retryRunId = retryRows.rows[0]!.id;

    const retryQueued = await api().get(`/runs/${retryRunId}`).set("Cookie", as("maintA")).expect(200);
    expect(retryQueued.body.status).toBe("QUEUED");
    expect(retryQueued.body.agentConfigVersion).toBeNull();

    // Update agent to v4, make retry available immediately, then claim -> records v4
    await write("patch", "/agents/claim-agent", "maintA").send({ name: "Claim Agent v4" }).expect(200);
    await pool.query("UPDATE agent_runs SET available_at = now() - interval '1 second' WHERE id = $1", [retryRunId]);

    const claimed2 = await queue.claim();
    expect(claimed2?.id).toBe(retryRunId);

    const retryClaimed = await api().get(`/runs/${retryRunId}`).set("Cookie", as("maintA")).expect(200);
    expect(retryClaimed.body.agentConfigVersion).toEqual({ version: 4, model: "claude-opus-5-5" });

    // Clean up active run so worker isn't busy
    await queue.complete(retryRunId, claimed2!.claimToken, { status: "SUCCEEDED", summary: "done" });
  });

  it("sets agentConfigVersion to null when task has no agent, enforces project_member isolation, and captures version for remote_coding, sdk_agent, and assisted runs", async () => {
    // 1. Task without agent in proj-ver-2 (unassigned for pmA)
    const noAgentTask = await write("post", "/projects/proj-ver-2/tasks", "maintA")
      .send({ title: "No agent task" })
      .expect(201);
    const noAgentNum = noAgentTask.body.number as number;
    await write("post", `/projects/proj-ver-2/tasks/${noAgentNum}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);

    const noAgentDispatch = await write("post", `/projects/proj-ver-2/tasks/${noAgentNum}/dispatch`, "maintA")
      .send({ workerSlug: "mock-ver-w" })
      .expect(201);
    const noAgentRunId = noAgentDispatch.body.id as string;
    const claimedNoAgent = await queue.claim();
    expect(claimedNoAgent?.id).toBe(noAgentRunId);

    const noAgentRun = await api().get(`/runs/${noAgentRunId}`).set("Cookie", as("maintA")).expect(200);
    expect(noAgentRun.body.agentConfigVersion).toBeNull();
    // Unassigned project_member gets 404
    await api().get(`/runs/${noAgentRunId}`).set("Cookie", as("pmA")).expect(404);
    await queue.complete(noAgentRunId, claimedNoAgent!.claimToken, { status: "SUCCEEDED", summary: "ok" });

    // 2. Assisted run in proj-ver-1 with agent
    await write("post", "/agents", "maintA")
      .send({ slug: "multi-mode-agent", name: "Multi Mode", model: "claude-opus-5-5", providerAccountSlug: "pa-ver-a" })
      .expect(201);
    const adminUserId = (
      await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000003")
    ).rows[0]!.id;

    const assistedTask = await write("post", "/projects/proj-ver-1/tasks", "maintA")
      .send({ title: "Assisted task", agentSlug: "multi-mode-agent" })
      .expect(201);
    const assistedNum = assistedTask.body.number as number;
    await write("post", `/projects/proj-ver-1/tasks/${assistedNum}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);
    const assistedRes = await write("post", `/projects/proj-ver-1/tasks/${assistedNum}/assisted-runs`, "maintA")
      .send({ tool: "claude_code" })
      .expect(201);
    expect(assistedRes.body.status).toBe("RUNNING");
    expect(assistedRes.body.agentConfigVersion).toEqual({ version: 1, model: "claude-opus-5-5" });

    // 3. Remote coding via Worker API claim (after agent updated to v2)
    await write("patch", "/agents/multi-mode-agent", "maintA").send({ title: "v2" }).expect(200);
    const remoteTask = await write("post", "/projects/proj-ver-1/tasks", "maintA")
      .send({ title: "Remote task", agentSlug: "multi-mode-agent" })
      .expect(201);
    const remoteNum = remoteTask.body.number as number;
    await pool.query(
      "UPDATE tasks SET contract = $1 WHERE org_id = $2 AND project_id = $3 AND number = $4",
      [JSON.stringify(sampleContract), orgAId, projA1Id, remoteNum],
    );
    await pool.query(
      "UPDATE tasks SET contract_approved_at = now(), contract_approved_by = $1, contract_approved_sha256 = $2 WHERE org_id = $3 AND project_id = $4 AND number = $5",
      [adminUserId, canonicalContractSha256(sampleContract), orgAId, projA1Id, remoteNum],
    );
    await write("post", `/projects/proj-ver-1/tasks/${remoteNum}/transitions`, "maintA")
      .send({ expectedFrom: "BACKLOG", to: "TODO" })
      .expect(200);
    const remoteDispatch = await write("post", `/projects/proj-ver-1/tasks/${remoteNum}/dispatch`, "maintA")
      .send({ workerSlug: "remote-ver-w" })
      .expect(201);
    const remoteRunId = remoteDispatch.body.id as string;

    const reg = await api()
      .post("/worker-api/v1/instances")
      .set({ Authorization: `Bearer ${WORKER_TOKEN}` })
      .send({ label: "runner-ver-1", maxConcurrency: 2 })
      .expect(201);
    const instanceId = reg.body.instanceId as string;

    const remoteClaim = await api()
      .post(`/worker-api/v1/instances/${instanceId}/claim`)
      .set({ Authorization: `Bearer ${WORKER_TOKEN}` })
      .send({ workerType: "remote_coding" })
      .expect(200);
    expect(remoteClaim.body.run.runId).toBe(remoteRunId);

    const remoteRun = await api().get(`/runs/${remoteRunId}`).set("Cookie", as("maintA")).expect(200);
    expect(remoteRun.body.agentConfigVersion).toEqual({ version: 2, model: "claude-opus-5-5" });

    // 4. sdk_agent via Worker API claim (after agent updated to v3)
    await write("patch", "/agents/multi-mode-agent", "maintA").send({ model: null }).expect(200);
    const sdkTaskId = (
      await pool.query<{ id: string }>(
        `INSERT INTO tasks (org_id, project_id, number, title, contract, contract_approved_at, contract_approved_by, contract_approved_sha256, agent_id)
         SELECT $1, $2, 99, 'SDK task', $3, now(), $4, $5, id
           FROM agents WHERE org_id = $1 AND slug = 'multi-mode-agent'
         RETURNING id`,
        [orgAId, projA1Id, JSON.stringify(sampleContract), adminUserId, canonicalContractSha256(sampleContract)],
      )
    ).rows[0]!.id;
    const sdkWorkerId = (
      await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = 'sdk-ver-w'", [orgAId])
    ).rows[0]!.id;
    const sdkRunId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgAId, sdkTaskId, sdkWorkerId],
      )
    ).rows[0]!.id;

    const sdkClaim = await api()
      .post(`/worker-api/v1/instances/${instanceId}/claim`)
      .set({ Authorization: `Bearer ${WORKER_TOKEN}` })
      .send({ workerType: "sdk_agent" })
      .expect(200);
    expect(sdkClaim.body.run.runId).toBe(sdkRunId);

    const sdkRun = await api().get(`/runs/${sdkRunId}`).set("Cookie", as("maintA")).expect(200);
    expect(sdkRun.body.agentConfigVersion).toEqual({ version: 3, model: null });

    // Also verify projA2Id exists and is untouched
    expect(projA2Id).toBeTruthy();
  });
});
