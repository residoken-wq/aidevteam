import { createHash, randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { AppConfig } from "../../src/config";
import { SESSION_COOKIE } from "../../src/cookies";
import { appendRunEvents } from "../../src/runs/run-agent.service";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

/**
 * SDK-2a (ADR-013 §2.5, §2.6): tool approvals and run events of sdk_agent runs. Fake data, fake tokens only.
 * Actors: maintainer/viewer/project_member of org A, org_admin of org B.
 */
const ORIGIN = "https://cc.example.com";
const WORKER_TOKEN_A = "wkr_FAKE_sdk2a_worker_token_org_a_0001";
const WORKER_TOKEN_B = "wkr_FAKE_sdk2a_worker_token_org_b_0002";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const MAINTAINER_A = 900000301;
const VIEWER_A = 900000302;
const MEMBER_A = 900000303;
const ADMIN_B = 900000304;

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let app: INestApplication;
let disabledApp: INestApplication;
let orgA = "";
let orgB = "";
let projectA = "";
let projectB = "";
let sdkWorkerA = "";
let sdkWorkerB = "";
let remoteWorkerA = "";
let instanceA = "";
let instanceB = "";
let taskNumber = 2000;
const cookies: Record<number, string> = {};

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return testConfig({
    workerApi: { enabled: true, tokenSha256: [sha(WORKER_TOKEN_A)], legacyTokenOrg: "org-test-a", leaseMs: 120_000, heartbeatMs: 40_000 },
    sdkAgent: { enabled: true, modelAllowlist: ["claude-opus-5-5"], maxTokensCeiling: 32_000, upstreamUrl: "http://127.0.0.1:9", maxBodyBytes: 256 * 1024 },
    ...overrides,
  });
}

const api = () => request(app.getHttpServer());
const asUser = (id: number) => `${SESSION_COOKIE}=${cookies[id]}`;
// Fake GitHub-style token assembled at runtime so secret scanners do not flag the fixture (PACE rule 5).
const FAKE_GH_TOKEN = ["ghp", "A1b2C3d4".repeat(4) + "E5f6"].join("_");
const worker = (token = WORKER_TOKEN_A) => ({ Authorization: `Bearer ${token}` });

async function sessionFor(githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}

interface Held {
  runId: string;
  claimToken: string;
  instanceId: string;
}

/** A RUNNING run leased by `instanceId` (the claim path itself is covered by SDK-1 tests). */
async function runningRun(orgId: string, projectId: string, workerId: string, instanceId: string): Promise<Held> {
  taskNumber += 1;
  const taskId = (
    await pool.query<{ id: string }>("INSERT INTO tasks (org_id, project_id, number, title) VALUES ($1, $2, $3, $4) RETURNING id", [
      orgId,
      projectId,
      taskNumber,
      `Task giả ${taskNumber}`,
    ])
  ).rows[0]!.id;
  const runId = (
    await pool.query<{ id: string }>("INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id", [
      orgId,
      taskId,
      workerId,
    ])
  ).rows[0]!.id;
  const claimToken = (
    await pool.query<{ claim_token: string }>(
      `UPDATE agent_runs SET status = 'RUNNING', claim_token = gen_random_uuid(), lease_owner = $2,
              lease_expires_at = now() + interval '2 minutes', started_at = now()
        WHERE id = $1 RETURNING claim_token`,
      [runId, instanceId],
    )
  ).rows[0]!.claim_token;
  return { runId, claimToken, instanceId };
}

const runA = () => runningRun(orgA, projectA, sdkWorkerA, instanceA);

function requestApproval(h: Held, extra: Record<string, unknown> = {}, token = WORKER_TOKEN_A) {
  return api()
    .post(`/worker-api/v1/runs/${h.runId}/tool-approvals`)
    .set(worker(token))
    .send({ instanceId: h.instanceId, claimToken: h.claimToken, tool: "Bash", inputSummary: "git status", ...extra });
}

function poll(h: Held, approvalId: string, wait = 0, token = WORKER_TOKEN_A) {
  return api()
    .get(`/worker-api/v1/runs/${h.runId}/tool-approvals/${approvalId}?wait=${wait}`)
    .set(worker(token))
    .set("X-Worker-Instance-Id", h.instanceId)
    .set("X-Claim-Token", h.claimToken);
}

function decide(user: number, runId: string, approvalId: string, decision: "allow" | "deny", note?: string) {
  return api()
    .post(`/runs/${runId}/tool-approvals/${approvalId}/decision`)
    .set("Origin", ORIGIN)
    .set("Cookie", asUser(user))
    .send(note === undefined ? { decision } : { decision, note });
}

function postEvents(h: Held, events: unknown[], token = WORKER_TOKEN_A) {
  return api().post(`/worker-api/v1/runs/${h.runId}/events`).set(worker(token)).send({ instanceId: h.instanceId, claimToken: h.claimToken, events });
}

async function auditCount(action: string, where = "", params: unknown[] = []): Promise<number> {
  const r = await pool.query(`SELECT 1 FROM audit_events WHERE action = $1 ${where}`, [action, ...params]);
  return r.rowCount ?? 0;
}

function sse(user: number, runId: string, after = 0): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    api()
      .get(`/runs/${runId}/events/stream?after=${after}`)
      .set("Cookie", asUser(user))
      .buffer(true)
      .parse((res, cb) => {
        let data = "";
        res.on("data", (c: Buffer) => (data += c.toString("utf8")));
        res.on("end", () => cb(null, data));
      })
      .end((err, res) => (err && !res ? reject(err) : resolve({ status: res.status, text: String(res.body ?? res.text ?? "") })));
  });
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
  orgA = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgB = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  const mkProject = async (org: string, slug: string) =>
    (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'Proj Alpha') RETURNING id", [org, slug])).rows[0]!.id;
  projectA = await mkProject(orgA, "proj-sdk2a-a");
  projectB = await mkProject(orgB, "proj-sdk2a-b");
  const mkWorker = async (org: string, slug: string, type: string) =>
    (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, 'Worker giả', $3, $4, true) RETURNING id",
        [org, slug, type, `/srv/workers/${slug}`],
      )
    ).rows[0]!.id;
  sdkWorkerA = await mkWorker(orgA, "w-sdk2a-a", "sdk_agent");
  sdkWorkerB = await mkWorker(orgB, "w-sdk2a-b", "sdk_agent");
  remoteWorkerA = await mkWorker(orgA, "w-remote2a-a", "remote_coding");
  await pool.query(
    `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
     VALUES ($1, 'runner-beta', $2, 1, 900000399, now() + interval '30 days')`,
    [orgB, sha(WORKER_TOKEN_B)],
  );

  for (const id of [MAINTAINER_A, VIEWER_A, MEMBER_A, ADMIN_B]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, `test-user-${id}`]);
  }
  await grantRole(pool, MAINTAINER_A, "org-test-a", "maintainer");
  await grantRole(pool, VIEWER_A, "org-test-a", "viewer");
  await grantRole(pool, MEMBER_A, "org-test-a", "project_member");
  await grantRole(pool, ADMIN_B, "org-test-b", "org_admin");
  await pool.query(
    `INSERT INTO project_assignments (org_id, project_id, user_id, access)
     SELECT $1, $2, id, 'write' FROM users WHERE github_user_id = $3`,
    [orgA, projectA, MEMBER_A],
  );
  for (const id of [MAINTAINER_A, VIEWER_A, MEMBER_A, ADMIN_B]) cookies[id] = await sessionFor(id);

  app = await createApp({ config: config(), pool, githubClient: noGithub });
  await app.init();
  disabledApp = await createApp({
    config: config({ sdkAgent: { enabled: false, modelAllowlist: [], maxTokensCeiling: null, upstreamUrl: "http://127.0.0.1:9", maxBodyBytes: 1024 } }),
    pool,
    githubClient: noGithub,
  });
  await disabledApp.init();

  instanceA = (await api().post("/worker-api/v1/instances").set(worker()).send({ label: "sdk2a-runner-a" }).expect(201)).body.instanceId;
  instanceB = (await api().post("/worker-api/v1/instances").set(worker(WORKER_TOKEN_B)).send({ label: "sdk2a-runner-b" }).expect(201)).body
    .instanceId;
});

afterAll(async () => {
  await app?.close();
  await disabledApp?.close();
  await pool?.end();
});

describe("Worker API tool approvals (SDK-2a)", () => {
  it("is invisible when SDK_AGENT_ENABLED is off", async () => {
    const h = await runA();
    await request(disabledApp.getHttpServer())
      .post(`/worker-api/v1/runs/${h.runId}/tool-approvals`)
      .set(worker())
      .send({ instanceId: h.instanceId, claimToken: h.claimToken, tool: "Bash", inputSummary: "ls" })
      .expect(404);
    await request(disabledApp.getHttpServer()).post(`/worker-api/v1/runs/${h.runId}/events`).set(worker()).send({}).expect(404);
  });

  it("create → long-poll → allow: the poll answers as soon as a maintainer decides; marker set then cleared", async () => {
    const h = await runA();
    const created = await requestApproval(h, {
      inputSummary: `curl -H 'Authorization: Bearer ${FAKE_GH_TOKEN}' https://example.com && echo test.user@example.com`,
      reason: "Cần kiểm tra trạng thái (giả)",
    }).expect(201);
    expect(created.body.status).toBe("pending");
    const approvalId = created.body.id as string;
    expect(Date.parse(created.body.expiresAt) - Date.now()).toBeGreaterThan(29 * 60 * 1000);

    const stored = await pool.query<{ input_summary: string }>("SELECT input_summary FROM run_tool_approvals WHERE id = $1", [approvalId]);
    expect(stored.rows[0]!.input_summary).not.toContain(FAKE_GH_TOKEN);
    expect(stored.rows[0]!.input_summary).not.toContain("test.user@example.com");
    expect(stored.rows[0]!.input_summary).toContain("Lý do:");
    const marked = await pool.query<{ awaiting_approval_since: Date | null; status: string }>(
      "SELECT awaiting_approval_since, status FROM agent_runs WHERE id = $1",
      [h.runId],
    );
    expect(marked.rows[0]!.awaiting_approval_since).not.toBeNull();
    expect(marked.rows[0]!.status).toBe("RUNNING");

    const pending = await poll(h, approvalId, 0).expect(200);
    expect(pending.body).toMatchObject({ id: approvalId, status: "pending", decidedAt: null });

    const started = Date.now();
    const waiting = poll(h, approvalId, 10);
    const waitingDone = waiting.then((r) => r);
    await new Promise((r) => setTimeout(r, 400));
    const decided = await decide(MAINTAINER_A, h.runId, approvalId, "allow", "ok, chỉ đọc").expect(200);
    expect(decided.body).toMatchObject({ id: approvalId, status: "allowed", decidedByGithubUserId: MAINTAINER_A });
    const res = await waitingDone;
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("allowed");
    expect(Date.now() - started).toBeLessThan(8000);

    const cleared = await pool.query<{ awaiting_approval_since: Date | null }>("SELECT awaiting_approval_since FROM agent_runs WHERE id = $1", [h.runId]);
    expect(cleared.rows[0]!.awaiting_approval_since).toBeNull();
    expect(await auditCount("run_tool_approval.decided", "AND target_id = $2 AND actor_github_user_id = $3", [approvalId, MAINTAINER_A])).toBe(1);
    expect(await auditCount("run_tool_approval.requested", "AND target_id = $2", [approvalId])).toBe(1);

    // Decided twice → 409, and the first decision stays.
    await decide(MAINTAINER_A, h.runId, approvalId, "deny").expect(409);
    const after = await pool.query<{ status: string }>("SELECT status FROM run_tool_approvals WHERE id = $1", [approvalId]);
    expect(after.rows[0]!.status).toBe("allowed");
  });

  it("deny is recorded with the decider; a pending older than 30 minutes expires on poll", async () => {
    const h = await runA();
    const id1 = (await requestApproval(h).expect(201)).body.id as string;
    await decide(MAINTAINER_A, h.runId, id1, "deny").expect(200);
    expect((await poll(h, id1).expect(200)).body.status).toBe("denied");

    const id2 = (await requestApproval(h).expect(201)).body.id as string;
    await pool.query("UPDATE run_tool_approvals SET requested_at = now() - interval '31 minutes' WHERE id = $1", [id2]);
    const res = await poll(h, id2, 0).expect(200);
    expect(res.body).toMatchObject({ status: "expired", note: "timeout" });
    await decide(MAINTAINER_A, h.runId, id2, "allow").expect(409);
    expect(await auditCount("run_tool_approval.expired", "AND target_id = $2", [id2])).toBe(1);
    const run = await pool.query<{ awaiting_approval_since: Date | null }>("SELECT awaiting_approval_since FROM agent_runs WHERE id = $1", [h.runId]);
    expect(run.rows[0]!.awaiting_approval_since).toBeNull();
  });

  it("the reaper loop expires stale approvals nobody polls", async () => {
    const h = await runA();
    const id = (await requestApproval(h).expect(201)).body.id as string;
    await pool.query("UPDATE run_tool_approvals SET requested_at = now() - interval '45 minutes' WHERE id = $1", [id]);
    await new RunQueue(pool).reapExpiredRuns();
    const r = await pool.query<{ status: string; note: string }>("SELECT status, note FROM run_tool_approvals WHERE id = $1", [id]);
    expect(r.rows[0]).toEqual({ status: "expired", note: "timeout" });
  });

  it("cancel / finish / lease loss expire pending approvals (note says why); the runner still reads the result", async () => {
    const h = await runA();
    const id = (await requestApproval(h).expect(201)).body.id as string;
    await api().post(`/runs/${h.runId}/cancel`).set("Origin", ORIGIN).set("Cookie", asUser(MAINTAINER_A)).expect(200);
    expect((await poll(h, id).expect(200)).body).toMatchObject({ status: "expired", note: "run_cancelled" });
    await requestApproval(h).expect(409);

    const h2 = await runA();
    const id2 = (await requestApproval(h2).expect(201)).body.id as string;
    await api()
      .post(`/worker-api/v1/runs/${h2.runId}/complete`)
      .set(worker())
      .send({ instanceId: instanceA, claimToken: h2.claimToken, status: "SUCCEEDED", summary: "xong (giả)" })
      .expect(200);
    expect((await poll(h2, id2).expect(200)).body).toMatchObject({ status: "expired", note: "run_finished" });

    const h3 = await runA();
    const id3 = (await requestApproval(h3).expect(201)).body.id as string;
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [h3.runId]);
    await new RunQueue(pool).reapExpiredRuns();
    const r3 = await pool.query<{ status: string; note: string }>("SELECT status, note FROM run_tool_approvals WHERE id = $1", [id3]);
    expect(r3.rows[0]).toEqual({ status: "expired", note: "run_interrupted" });
  });

  it("rejects non-sdk_agent runs, runs not held by the caller and too many pending approvals", async () => {
    const remote = await runningRun(orgA, projectA, remoteWorkerA, instanceA);
    const res = await requestApproval(remote).expect(409);
    expect(res.body.message).toBe("run_not_sdk_agent");
    // RUN-PROGRESS-1: a remote_coding run takes milestones only, never agent events.
    await postEvents(remote, [{ seq: 1, kind: "turn", payload: { turn: 1 } }]).expect(422);

    const h = await runA();
    const wrongClaim = await requestApproval({ ...h, claimToken: "00000000-0000-4000-8000-000000000000" }).expect(409);
    expect(wrongClaim.body.message).toBe("run_not_held");

    for (let i = 0; i < 5; i++) await requestApproval(h).expect(201);
    const sixth = await requestApproval(h).expect(409);
    expect(sixth.body.message).toBe("too_many_pending_approvals");
  });

  it("cross-org: another org's credential or instance → 404 + worker_api.cross_org_denied", async () => {
    const h = await runA();
    const id = (await requestApproval(h).expect(201)).body.id as string;
    const before = await auditCount("worker_api.cross_org_denied");
    // Org B credential on an org A run.
    await requestApproval({ ...h, instanceId: instanceB }, {}, WORKER_TOKEN_B).expect(404);
    await poll({ ...h, instanceId: instanceB }, id, 0, WORKER_TOKEN_B).expect(404);
    await postEvents({ ...h, instanceId: instanceB }, [{ seq: 1, kind: "turn", payload: {} }], WORKER_TOKEN_B).expect(404);
    // Org A credential with org B's instance.
    await requestApproval({ ...h, instanceId: instanceB }).expect(404);
    expect(await auditCount("worker_api.cross_org_denied")).toBe(before + 4);
    const n = await pool.query("SELECT 1 FROM run_tool_approvals WHERE run_id = $1", [h.runId]);
    expect(n.rowCount).toBe(1);
  });
});

describe("User decisions and inbox (SDK-2a)", () => {
  it("viewer and project_member may not decide (403 + rbac.denied); org B admin gets 404 and the approval stays pending", async () => {
    const h = await runA();
    const id = (await requestApproval(h).expect(201)).body.id as string;
    const denied = await auditCount("rbac.denied");
    await decide(VIEWER_A, h.runId, id, "allow").expect(403);
    await decide(MEMBER_A, h.runId, id, "allow").expect(403);
    expect(await auditCount("rbac.denied")).toBe(denied + 2);
    await decide(ADMIN_B, h.runId, id, "allow").expect(404);
    const r = await pool.query<{ status: string }>("SELECT status FROM run_tool_approvals WHERE id = $1", [id]);
    expect(r.rows[0]!.status).toBe("pending");
    // Viewer and project member can still read the run's queue.
    const list = await api().get(`/runs/${h.runId}/tool-approvals`).set("Cookie", asUser(VIEWER_A)).expect(200);
    expect(list.body.items.map((a: { id: string }) => a.id)).toContain(id);
    await api().get(`/runs/${h.runId}/tool-approvals`).set("Cookie", asUser(ADMIN_B)).expect(404);
    // Invalid body / unknown approval.
    await api()
      .post(`/runs/${h.runId}/tool-approvals/${id}/decision`)
      .set("Origin", ORIGIN)
      .set("Cookie", asUser(MAINTAINER_A))
      .send({ decision: "maybe" })
      .expect(422);
    await decide(MAINTAINER_A, h.runId, "00000000-0000-4000-8000-000000000000", "allow").expect(404);
  });

  it("inbox lists only pending approvals of the active org", async () => {
    const hA = await runA();
    const idA = (await requestApproval(hA).expect(201)).body.id as string;
    const hB = await runningRun(orgB, projectB, sdkWorkerB, instanceB);
    const idB = (await requestApproval(hB, {}, WORKER_TOKEN_B).expect(201)).body.id as string;

    const inboxA = await api().get("/tool-approvals").set("Cookie", asUser(MAINTAINER_A)).expect(200);
    const idsA = inboxA.body.items.map((a: { id: string }) => a.id);
    expect(idsA).toContain(idA);
    expect(idsA).not.toContain(idB);
    expect(inboxA.body.items.every((a: { status: string }) => a.status === "pending")).toBe(true);
    expect(inboxA.body.items.find((a: { id: string }) => a.id === idA)).toMatchObject({ projectSlug: "proj-sdk2a-a", tool: "Bash" });

    const inboxB = await api().get("/tool-approvals").set("Cookie", asUser(ADMIN_B)).expect(200);
    const idsB = inboxB.body.items.map((a: { id: string }) => a.id);
    expect(idsB).toEqual([idB]);

    await api().get("/tool-approvals").set("Cookie", asUser(VIEWER_A)).expect(403);
    await api().get("/tool-approvals").set("Cookie", asUser(MEMBER_A)).expect(403);
  });
});

describe("Run milestones of remote_coding runs (RUN-PROGRESS-1)", () => {
  const milestone = (seq: number, name = "repo_prepared") => ({ seq, kind: "turn", payload: { milestone: name } });
  const rows = async (runId: string) => (await pool.query("SELECT 1 FROM run_events WHERE run_id = $1", [runId])).rowCount;
  const remoteRun = () => runningRun(orgA, projectA, remoteWorkerA, instanceA);

  it("stores fixed codes only, readable in the run's org and project with run:read", async () => {
    const h = await remoteRun();
    expect((await postEvents(h, [milestone(1), milestone(2, "agent_started")]).expect(200)).body.accepted).toBe(2);
    expect((await postEvents(h, [milestone(2, "patch_ready")]).expect(200)).body).toEqual({ accepted: 0, duplicates: 1, truncated: 0 });
    for (const bad of [
      { seq: 3, kind: "assistant_text", payload: { text: "output" } },
      { seq: 3, kind: "turn", payload: { milestone: "repo_prepared", text: "output" } },
      milestone(3, "free text"),
      milestone(1000),
    ]) {
      await postEvents(h, [bad]).expect(422);
    }
    const list = await api().get(`/runs/${h.runId}/events`).set("Cookie", asUser(VIEWER_A)).expect(200);
    expect(list.body.workerType).toBe("remote_coding");
    expect(list.body.items.map((e: { payload: unknown }) => e.payload)).toEqual([{ milestone: "repo_prepared" }, { milestone: "agent_started" }]);

    await api().get(`/runs/${h.runId}/events`).expect(401);
    await api().get(`/runs/${h.runId}/events`).set("Cookie", asUser(ADMIN_B)).expect(404);
    const stream = await sse(ADMIN_B, h.runId);
    expect(stream.status).toBe(404);
    expect(stream.text).not.toContain("repo_prepared");
    // MEMBER_A is assigned to projectA only.
    await api().get(`/runs/${h.runId}/events`).set("Cookie", asUser(MEMBER_A)).expect(200);
    const other = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-progress-x', 'Proj X') RETURNING id", [orgA])
    ).rows[0]!.id;
    const hidden = await runningRun(orgA, other, remoteWorkerA, instanceA);
    await postEvents(hidden, [milestone(1)]).expect(200);
    await api().get(`/runs/${hidden.runId}/events`).set("Cookie", asUser(MEMBER_A)).expect(404);
  });

  it("works with SDK_AGENT_ENABLED off, which still hides sdk_agent runs", async () => {
    const post = (h: Held) =>
      request(disabledApp.getHttpServer())
        .post(`/worker-api/v1/runs/${h.runId}/events`)
        .set(worker())
        .send({ instanceId: h.instanceId, claimToken: h.claimToken, events: [milestone(1)] });
    await post(await remoteRun()).expect(200);
    const sdk = await runA();
    await post(sdk).expect(404);
    expect(await rows(sdk.runId)).toBe(0);
  });

  it("another org's credential or instance, or a wrong claim token, writes nothing", async () => {
    const h = await remoteRun();
    const denied = await auditCount("worker_api.cross_org_denied");
    await postEvents({ ...h, instanceId: instanceB }, [milestone(1)], WORKER_TOKEN_B).expect(404);
    await postEvents({ ...h, instanceId: instanceB }, [milestone(1)]).expect(404);
    expect(await auditCount("worker_api.cross_org_denied")).toBe(denied + 2);
    await postEvents({ ...h, claimToken: "00000000-0000-4000-8000-000000000000" }, [milestone(1)]).expect(409);
    expect(await rows(h.runId)).toBe(0);
  });

  it.each(["CANCELLED", "FAILED", "SUCCEEDED", "INTERRUPTED"])("writes nothing once the run is %s", async (status) => {
    const h = await remoteRun();
    await pool.query("UPDATE agent_runs SET status = $2, finished_at = now() WHERE id = $1", [h.runId, status]);
    await postEvents(h, [milestone(1)]).expect(409);
    expect(await rows(h.runId)).toBe(0);
  });

  it("a cancel that commits while the milestone is being written wins", async () => {
    const h = await remoteRun();
    const held = { runId: h.runId, orgId: orgA, instanceId: h.instanceId, claimToken: h.claimToken };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [h.runId]);
      // The uncommitted cancel is invisible to the checks before the insert; the insert itself has to wait for it.
      const write = appendRunEvents(pool, held, [{ seq: 1, kind: "turn", payload: { milestone: "repo_prepared" } }]).catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 300));
      await client.query("COMMIT");
      expect(await write).toMatchObject({ status: 409 });
    } finally {
      client.release();
    }
    expect(await rows(h.runId)).toBe(0);
  });
});

describe("Run events (SDK-2a)", () => {
  it("appends batches idempotently by seq, rejects non-increasing batches, redacts and truncates at 8 KB", async () => {
    const h = await runA();
    const first = await postEvents(h, [
      { seq: 1, kind: "assistant_text", payload: { text: "Xin chào, liên hệ test.user@example.com", api_key: "sk-ant-FAKEFAKEFAKEFAKE0000" } },
      { seq: 2, kind: "turn", payload: { turn: 1, maxTurns: 20 } },
    ]).expect(200);
    expect(first.body).toEqual({ accepted: 2, duplicates: 0, truncated: 0 });
    const again = await postEvents(h, [
      { seq: 2, kind: "turn", payload: { turn: 99 } },
      { seq: 3, kind: "cost", payload: { totalUsdMicros: 1234 } },
    ]).expect(200);
    expect(again.body).toEqual({ accepted: 1, duplicates: 1, truncated: 0 });
    await postEvents(h, [
      { seq: 5, kind: "turn", payload: {} },
      { seq: 4, kind: "turn", payload: {} },
    ]).expect(422);
    await postEvents(h, [{ seq: 6, kind: "bogus", payload: {} }]).expect(422);

    const big = "Dữ liệu giả ".repeat(2000);
    const trunc = await postEvents(h, [{ seq: 7, kind: "tool_result", payload: { output: big } }]).expect(200);
    expect(trunc.body).toEqual({ accepted: 1, duplicates: 0, truncated: 1 });
    const row = await pool.query<{ truncated: boolean; bytes: number }>(
      "SELECT truncated, octet_length(payload_redacted::text) AS bytes FROM run_events WHERE run_id = $1 AND seq = 7",
      [h.runId],
    );
    expect(row.rows[0]!.truncated).toBe(true);
    expect(row.rows[0]!.bytes).toBeLessThanOrEqual(8 * 1024 + 64);

    const list = await api().get(`/runs/${h.runId}/events?after=0`).set("Cookie", asUser(VIEWER_A)).expect(200);
    expect(list.body.workerType).toBe("sdk_agent");
    expect(list.body.items.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3, 7]);
    expect(list.body.nextAfter).toBe(7);
    const text = JSON.stringify(list.body);
    expect(text).not.toContain("test.user@example.com");
    expect(text).not.toContain("sk-ant-FAKE");
    expect(list.body.items[1].payload).toEqual({ turn: 1, maxTurns: 20 });
    const page = await api().get(`/runs/${h.runId}/events?after=2&limit=1`).set("Cookie", asUser(VIEWER_A)).expect(200);
    expect(page.body.items.map((e: { seq: number }) => e.seq)).toEqual([3]);
    await api().get(`/runs/${h.runId}/events`).set("Cookie", asUser(ADMIN_B)).expect(404);

    // Append-only in the database.
    await expect(pool.query("UPDATE run_events SET truncated = false WHERE run_id = $1", [h.runId])).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM run_events WHERE run_id = $1", [h.runId])).rejects.toThrow(/append-only/);
  });

  it("SSE stream is org-scoped and ends with final=true once the run is finished", async () => {
    const h = await runA();
    await postEvents(h, [
      { seq: 1, kind: "assistant_text", payload: { text: "Bắt đầu (giả)" } },
      { seq: 2, kind: "finished", payload: { status: "SUCCEEDED" } },
    ]).expect(200);
    await api()
      .post(`/worker-api/v1/runs/${h.runId}/complete`)
      .set(worker())
      .send({ instanceId: instanceA, claimToken: h.claimToken, status: "SUCCEEDED", summary: "xong (giả)" })
      .expect(200);

    const res = await sse(MAINTAINER_A, h.runId, 0);
    expect(res.status).toBe(200);
    expect(res.text).toContain("event: run_event");
    expect(res.text).toContain("id: 1\n");
    expect(res.text).toContain("id: 2\n");
    expect(res.text).toContain("event: approvals");
    expect(res.text).toMatch(/event: end\ndata: \{"final":true,"after":2\}/);

    const resumed = await sse(MAINTAINER_A, h.runId, 1);
    expect(resumed.text).not.toContain("id: 1\n");
    expect(resumed.text).toContain("id: 2\n");

    const other = await sse(ADMIN_B, h.runId, 0);
    expect(other.status).toBe(404);
    expect(other.text).not.toContain("run_event");
  });
});
