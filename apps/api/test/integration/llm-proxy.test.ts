import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { AppConfig } from "../../src/config";
import { testConfig } from "../helpers";

/**
 * SDK-1 (ADR-013 §2.2): LLM proxy for sdk_agent runs, run tokens and per-request budget.
 * Fake data, fake keys and a local fake Anthropic server only: the real API is never called.
 */
const FAKE_DEFAULT_KEY = "sk-ant-test-fake-0000";
const FAKE_ACCOUNT_KEY = "sk-ant-test-fake-acct-0001";
const FAKE_ACCOUNT_KEY_2 = ["sk", "-ant-test-fake-", "acct-0002"].join("");
const FAKE_ASSIST_KEY = ["sk", "-ant-test-fake-", "assist-0003"].join("");
const ACCOUNT_KEY_ENV = "AIDEV_SECRET_ANTHROPIC_SDK1_TEST_ACCT";
const ACCOUNT_KEY_2_ENV = "AIDEV_SECRET_ANTHROPIC_SDK1_TEST_ACCT_2";
const ACCOUNT_KEY_ASSIST_ENV = "AIDEV_SECRET_ANTHROPIC_SDK1_ASSIST";
const WORKER_TOKEN_A = "wkr_FAKE_sdk1_worker_token_org_a_0001";
const WORKER_TOKEN_B = "wkr_FAKE_sdk1_worker_token_org_b_0002";
const MODEL = "claude-opus-5-5";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

// ---------- fake Anthropic upstream ----------
interface Received {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
type UpstreamMode = "json" | "stream" | "error500" | "stream-error";
let upstreamMode: UpstreamMode = "json";
let received: Received[] = [];
let upstream: http.Server;
let upstreamUrl = "";

const JSON_RESPONSE = {
  id: "msg_fake_0001",
  type: "message",
  role: "assistant",
  model: MODEL,
  content: [{ type: "text", text: "Phản hồi giả" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 },
};
// claude-opus-5-5: input 4, output 20, cache read 0.2, cache write 5 micro-USD per token.
const JSON_COST = 100 * 4 + 50 * 20 + Math.round(10 * 0.2);

const SSE_EVENTS = [
  `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_fake_0002","type":"message","role":"assistant","content":[],"model":"${MODEL}","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":200,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":1}}}\n\n`,
  `event: ping\ndata: {"type": "ping"}\n\n`,
  `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n`,
  `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Giả"}}\n\n`,
  `event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n`,
  `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":80}}\n\n`,
  `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
];
const SSE_BODY = SSE_EVENTS.join("");
const STREAM_COST = 200 * 4 + 80 * 20;

function startUpstream(): Promise<void> {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      if (upstreamMode === "error500") {
        res.writeHead(500, { "content-type": "application/json", "request-id": "req_fake_500" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "Internal server error" } }));
        return;
      }
      if (upstreamMode === "stream" || upstreamMode === "stream-error") {
        res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_fake_stream" });
        if (upstreamMode === "stream-error") {
          res.write(SSE_EVENTS[0]!);
          res.end(`event: error\ndata: {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}\n\n`);
          return;
        }
        // Split mid-line to exercise the parser's buffering.
        const cut = Math.floor(SSE_BODY.length / 2) + 7;
        res.write(SSE_BODY.slice(0, cut));
        setTimeout(() => res.end(SSE_BODY.slice(cut)), 10);
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_fake_json" });
      res.end(JSON.stringify(JSON_RESPONSE));
    });
  });
  return new Promise((resolve) => {
    upstream.listen(0, "127.0.0.1", () => {
      upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      resolve();
    });
  });
}

// ---------- fixtures ----------
let pool: Pool;
let app: INestApplication;
let noKeyApp: INestApplication;
let disabledApp: INestApplication;
let orgA = "";
let orgB = "";
let projectA = "";
let projectB = "";
let sdkWorkerA = "";
let sdkWorkerB = "";
let remoteWorkerA = "";
let agentAccountA = "";
let accountAId = "";
let accountA2Id = "";
let instanceA = "";
let instanceB = "";
let taskNumber = 1000;

function sdkConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return testConfig({
    workerApi: { enabled: true, tokenSha256: [sha(WORKER_TOKEN_A)], legacyTokenOrg: "org-test-a", leaseMs: 120_000, heartbeatMs: 40_000 },
    claudeManager: { enabled: true, apiKey: FAKE_DEFAULT_KEY, monthlyBudgetUsd: 100 },
    defaultBudgetOrg: "org-test-a",
    sdkAgent: {
      enabled: true,
      modelAllowlist: [MODEL],
      maxTokensCeiling: 32_000,
      upstreamUrl,
      maxBodyBytes: 256 * 1024,
    },
    ...overrides,
  });
}

const api = () => request(app.getHttpServer());

async function queueRun(orgId: string, projectId: string, workerId: string, agentId: string | null = null): Promise<string> {
  taskNumber += 1;
  const taskId = (
    await pool.query<{ id: string }>(
      "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [orgId, projectId, taskNumber, `Task giả ${taskNumber}`, agentId],
    )
  ).rows[0]!.id;
  return (
    await pool.query<{ id: string }>("INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id", [
      orgId,
      taskId,
      workerId,
    ])
  ).rows[0]!.id;
}

async function claimSdk(
  instanceId: string,
  workerToken = WORKER_TOKEN_A,
  target: INestApplication = app,
): Promise<{ runId: string; claimToken: string; runToken: string } | null> {
  const res = await request(target.getHttpServer())
    .post(`/worker-api/v1/instances/${instanceId}/claim`)
    .set({ Authorization: `Bearer ${workerToken}` })
    .send({ workerType: "sdk_agent" })
    .expect(200);
  return res.body.run as { runId: string; claimToken: string; runToken: string } | null;
}

async function startRun(agentId: string | null = null): Promise<{ runId: string; claimToken: string; runToken: string }> {
  const runId = await queueRun(orgA, projectA, sdkWorkerA, agentId);
  const claimed = await claimSdk(instanceA);
  expect(claimed?.runId).toBe(runId);
  return claimed!;
}

async function finishRun(runId: string, claimToken: string): Promise<void> {
  await api()
    .post(`/worker-api/v1/runs/${runId}/complete`)
    .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
    .send({ instanceId: instanceA, claimToken, status: "SUCCEEDED", summary: "xong (giả)" })
    .expect(200);
}

const messageBody = (extra: Record<string, unknown> = {}) => ({
  model: MODEL,
  max_tokens: 1000,
  messages: [{ role: "user", content: "Câu hỏi giả" }],
  ...extra,
});

function proxy(token: string | null, body: unknown = messageBody(), query = "?beta=true", target: INestApplication = app) {
  const r = request(target.getHttpServer())
    .post(`/llm-proxy/v1/messages${query}`)
    .set("content-type", "application/json")
    .set("anthropic-version", "2023-06-01")
    .set("anthropic-beta", "fake-beta-2026-01-01")
    .set("x-stainless-fake", "drop-me");
  if (token !== null) r.set("x-api-key", token);
  return r.send(JSON.stringify(body));
}

async function usageRows(runId: string) {
  return (
    await pool.query<{
      org_id: string;
      status: string;
      purpose: string;
      cost_usd_micros: string | null;
      input_tokens: number | null;
      output_tokens: number | null;
      cache_read_tokens: number | null;
      provider_account_id: string | null;
      request_id: string | null;
    }>(
      `SELECT org_id, status, purpose, cost_usd_micros::text, input_tokens, output_tokens, cache_read_tokens, provider_account_id, request_id
         FROM provider_usage WHERE run_id = $1 ORDER BY created_at`,
      [runId],
    )
  ).rows;
}

// Capture process output so we can prove the run token is never logged.
let captured = "";
const origStdout = process.stdout.write.bind(process.stdout);
const origStderr = process.stderr.write.bind(process.stderr);

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  await startUpstream();
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });
  orgA = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgB = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  // Org A: default org, sdk_agent on, run cap 1 USD. Org B: flag and cap on too, but not the default org (§2.8).
  await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000 WHERE id = ANY($1)", [[orgA, orgB]]);
  const mkProject = async (org: string, slug: string) =>
    (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'Proj SDK') RETURNING id", [org, slug])).rows[0]!.id;
  projectA = await mkProject(orgA, "proj-sdk-a");
  projectB = await mkProject(orgB, "proj-sdk-b");
  const mkWorker = async (org: string, slug: string, type: string) =>
    (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, 'Worker giả', $3, $4, true) RETURNING id",
        [org, slug, type, `/srv/workers/${slug}`],
      )
    ).rows[0]!.id;
  sdkWorkerA = await mkWorker(orgA, "w-sdk-a", "sdk_agent");
  sdkWorkerB = await mkWorker(orgB, "w-sdk-b", "sdk_agent");
  remoteWorkerA = await mkWorker(orgA, "w-remote-a", "remote_coding");
  accountAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
       VALUES ($1, 'anthropic-sdk1', 'Anthropic giả', 'anthropic', $2, 'approved') RETURNING id`,
      [orgA, `env:${ACCOUNT_KEY_ENV}`],
    )
  ).rows[0]!.id;
  accountA2Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
       VALUES ($1, 'anthropic-sdk1-2', 'Anthropic giả 2', 'anthropic', $2, 'approved') RETURNING id`,
      [orgA, `env:${ACCOUNT_KEY_2_ENV}`],
    )
  ).rows[0]!.id;
  agentAccountA = (
    await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, provider_account_id) VALUES ($1, 'agent-sdk1', 'Agent giả', $2) RETURNING id",
      [orgA, accountAId],
    )
  ).rows[0]!.id;
  await pool.query(
    `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
     VALUES ($1, 'runner-b', $2, 1, 900000101, now() + interval '30 days')`,
    [orgB, sha(WORKER_TOKEN_B)],
  );

  app = await createApp({
    config: sdkConfig(),
    pool,
    githubClient: noGithub,
    llmProxySecretResolverDeps: { env: { [ACCOUNT_KEY_ENV]: FAKE_ACCOUNT_KEY, [ACCOUNT_KEY_2_ENV]: FAKE_ACCOUNT_KEY_2 } },
  });
  await app.init();
  noKeyApp = await createApp({
    config: sdkConfig({ claudeManager: { enabled: true, apiKey: null, monthlyBudgetUsd: 100 } }),
    pool,
    githubClient: noGithub,
    llmProxySecretResolverDeps: { env: { [ACCOUNT_KEY_ENV]: FAKE_ACCOUNT_KEY, [ACCOUNT_KEY_ASSIST_ENV]: FAKE_ASSIST_KEY } },
  });
  await noKeyApp.init();
  disabledApp = await createApp({
    config: sdkConfig({ sdkAgent: { enabled: false, modelAllowlist: [], maxTokensCeiling: null, upstreamUrl, maxBodyBytes: 256 * 1024 } }),
    pool,
    githubClient: noGithub,
  });
  await disabledApp.init();

  instanceA = (
    await api().post("/worker-api/v1/instances").set({ Authorization: `Bearer ${WORKER_TOKEN_A}` }).send({ label: "sdk-runner-a" }).expect(201)
  ).body.instanceId;
  instanceB = (
    await api().post("/worker-api/v1/instances").set({ Authorization: `Bearer ${WORKER_TOKEN_B}` }).send({ label: "sdk-runner-b" }).expect(201)
  ).body.instanceId;

  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    captured += String(chunk);
    return (origStdout as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    captured += String(chunk);
    return (origStderr as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
});

afterAll(async () => {
  process.stdout.write = origStdout;
  process.stderr.write = origStderr;
  await app?.close();
  await noKeyApp?.close();
  await disabledApp?.close();
  await pool?.end();
  await new Promise<void>((resolve) => upstream?.close(() => resolve()));
});

beforeEach(() => {
  upstreamMode = "json";
  received = [];
});

afterEach(async () => {
  // Leave no run RUNNING/QUEUED between tests (sdk_agent cap is 1 on the whole runner).
  await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE status IN ('QUEUED', 'RUNNING')");
});

describe("LLM proxy (SDK-1): flags and routing", () => {
  it("is invisible when SDK_AGENT_ENABLED is off (proxy and sdk_agent claim → 404)", async () => {
    await request(disabledApp.getHttpServer()).post("/llm-proxy/v1/messages?beta=true").send(messageBody()).expect(404);
    await request(disabledApp.getHttpServer())
      .post(`/worker-api/v1/instances/${instanceA}/claim`)
      .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
      .send({ workerType: "sdk_agent" })
      .expect(404);
    expect(received).toHaveLength(0);
  });

  it("accepts only POST /llm-proxy/v1/messages with an empty query or beta=true", async () => {
    const run = await startRun();
    await api().get("/llm-proxy/v1/messages").set("x-api-key", run.runToken).expect(404);
    await api().post("/llm-proxy/v1/messages/count_tokens").set("x-api-key", run.runToken).send(messageBody()).expect(404);
    await api().head("/llm-proxy/api/hello").expect(404);
    await api().post("/llm-proxy/v1/models").set("x-api-key", run.runToken).send({}).expect(404);
    await api().post("/LLM-PROXY/v1/messages").set("x-api-key", run.runToken).send(messageBody()).expect(404);
    await proxy(run.runToken, messageBody(), "?beta=false").expect(400);
    await proxy(run.runToken, messageBody(), "?beta=true&x=1").expect(400);
    await proxy(run.runToken, messageBody(), "?beta=TRUE").expect(400);
    await proxy(run.runToken, messageBody(), "?beta=true&beta=true").expect(400);
    expect(received).toHaveLength(0);
    await proxy(run.runToken, messageBody(), "").expect(200);
    await proxy(run.runToken, messageBody(), "?beta=true").expect(200);
    expect(received.map((r) => r.url)).toEqual(["/v1/messages", "/v1/messages?beta=true"]);
    await finishRun(run.runId, run.claimToken);
  });

  it("rejects bodies above the size limit with 413 and bad JSON with 400", async () => {
    const run = await startRun();
    await proxy(run.runToken, messageBody({ messages: [{ role: "user", content: "x".repeat(300 * 1024) }] })).expect(413);
    await api()
      .post("/llm-proxy/v1/messages?beta=true")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send("{not json")
      .expect(400);
    expect(received).toHaveLength(0);
    await finishRun(run.runId, run.claimToken);
  });
});

describe("LLM proxy (SDK-1): run token lifecycle", () => {
  it("returns a run token only for sdk_agent claims and stores only its SHA-256", async () => {
    // remote_coding claim response is unchanged: no runToken field.
    const remoteRun = await queueRun(orgA, projectA, remoteWorkerA);
    const remote = await api()
      .post(`/worker-api/v1/instances/${instanceA}/claim`)
      .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
      .expect(200);
    expect(remote.body.run.runId).toBe(remoteRun);
    expect(Object.keys(remote.body.run).sort()).toEqual(
      ["attempt", "claimToken", "contract", "description", "leaseExpiresAt", "orgSlug", "projectSlug", "runId", "taskNumber", "title"].sort(),
    );
    expect((await pool.query("SELECT 1 FROM run_llm_tokens WHERE run_id = $1", [remoteRun])).rowCount).toBe(0);
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [remoteRun]);

    const run = await startRun();
    expect(run.runToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await pool.query<{ token_sha256: string; worker_instance_id: string; org_id: string }>(
      "SELECT token_sha256, worker_instance_id, org_id FROM run_llm_tokens WHERE run_id = $1",
      [run.runId],
    );
    expect(rows.rows).toEqual([{ token_sha256: sha(run.runToken), worker_instance_id: instanceA, org_id: orgA }]);
    // The plaintext is nowhere in the database.
    const dump = await pool.query<{ t: string }>(
      `SELECT (SELECT COALESCE(json_agg(a), '[]'::json) FROM audit_events a)::text
           || (SELECT COALESCE(json_agg(r), '[]'::json) FROM run_llm_tokens r)::text
           || (SELECT COALESCE(json_agg(x), '[]'::json) FROM agent_runs x)::text AS t`,
    );
    expect(dump.rows[0]!.t).not.toContain(run.runToken);
    await finishRun(run.runId, run.claimToken);
  });

  it("allows one sdk_agent run on the whole runner at a time", async () => {
    const run = await startRun();
    await queueRun(orgA, projectA, sdkWorkerA);
    expect(await claimSdk(instanceA)).toBeNull();
    await finishRun(run.runId, run.claimToken);
  });

  it("answers 401 with the same body for missing, malformed, unknown, revoked, expired and finished-run tokens", async () => {
    const run = await startRun();
    const ok = await proxy(run.runToken).expect(200);
    expect(ok.body.usage.output_tokens).toBe(50);

    const bodies: string[] = [];
    const expect401 = async (token: string | null) => {
      const r = await proxy(token).expect(401);
      bodies.push(JSON.stringify(r.body));
    };
    await expect401(null);
    await expect401("short");
    await expect401("A".repeat(43));
    // Authorization: Bearer is not accepted.
    const bearer = await api()
      .post("/llm-proxy/v1/messages?beta=true")
      .set("authorization", `Bearer ${run.runToken}`)
      .send(messageBody())
      .expect(401);
    bodies.push(JSON.stringify(bearer.body));

    // Expired token.
    await pool.query("UPDATE run_llm_tokens SET expires_at = now() - interval '1 second' WHERE run_id = $1", [run.runId]);
    await expect401(run.runToken);
    // Heartbeat extends the token together with the lease.
    await api()
      .post(`/worker-api/v1/instances/${instanceA}/heartbeat`)
      .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
      .send({ runs: [{ runId: run.runId, claimToken: run.claimToken }] })
      .expect(200);
    await proxy(run.runToken).expect(200);
    // Lease expired (not yet reaped).
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [run.runId]);
    await expect401(run.runToken);
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() + interval '2 minutes' WHERE id = $1", [run.runId]);
    // Revoked token.
    await pool.query("UPDATE run_llm_tokens SET revoked_at = now() WHERE run_id = $1", [run.runId]);
    await expect401(run.runToken);
    await pool.query("UPDATE run_llm_tokens SET revoked_at = NULL WHERE run_id = $1", [run.runId]);
    await proxy(run.runToken).expect(200);

    // Finishing the run revokes the token.
    await finishRun(run.runId, run.claimToken);
    const tok = await pool.query<{ revoked_at: Date | null }>("SELECT revoked_at FROM run_llm_tokens WHERE run_id = $1", [run.runId]);
    expect(tok.rows[0]!.revoked_at).not.toBeNull();
    await expect401(run.runToken);

    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]!)).toEqual({ type: "error", error: { type: "authentication_error", message: "invalid_run_token" } });
  });

  it("revokes the token when the run is cancelled or reaped", async () => {
    const cancelled = await startRun();
    await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [cancelled.runId]);
    await proxy(cancelled.runToken).expect(401);
    expect((await pool.query("SELECT 1 FROM run_llm_tokens WHERE run_id = $1 AND revoked_at IS NOT NULL", [cancelled.runId])).rowCount).toBe(1);

    const reaped = await startRun();
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [reaped.runId]);
    await pool.query(
      `UPDATE agent_runs SET status = 'INTERRUPTED', finished_at = now(), error_code = 'lease_expired' WHERE id = $1`,
      [reaped.runId],
    );
    expect((await pool.query("SELECT 1 FROM run_llm_tokens WHERE run_id = $1 AND revoked_at IS NOT NULL", [reaped.runId])).rowCount).toBe(1);
    expect(received).toHaveLength(0);
  });
});

describe("LLM proxy (SDK-1): org isolation and keys", () => {
  it("org B (not the default org) gets no sdk_agent run and its token is refused even with the flag on (§2.8)", async () => {
    const runB = await queueRun(orgB, projectB, sdkWorkerB);
    // Org A's credential never claims org B's run; org B's own claim is refused because B is not the default org.
    expect(await claimSdk(instanceA)).toBeNull();
    expect(await claimSdk(instanceB, WORKER_TOKEN_B)).toBeNull();
    const state = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runB]);
    expect(state.rows[0]!.status).toBe("QUEUED");

    // A token that somehow exists for an org B run is still refused before any key or budget is touched.
    const tokenB = "B".repeat(43);
    await pool.query(
      `UPDATE agent_runs SET status = 'RUNNING', started_at = now(), claim_token = gen_random_uuid(), lease_owner = $2,
              lease_expires_at = now() + interval '2 minutes' WHERE id = $1`,
      [runB, instanceB],
    );
    await pool.query(
      "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now() + interval '2 minutes')",
      [runB, orgB, instanceB, sha(tokenB)],
    );
    const r = await proxy(tokenB).expect(403);
    expect(r.body.error.message).toBe("sdk_agent_disabled_for_org");
    expect(received).toHaveLength(0);
    expect(await usageRows(runB)).toEqual([]);
  });

  it("refuses when the org flag is off or the run cap is unset (fail closed)", async () => {
    try {
      const run = await startRun();
      await pool.query("UPDATE orgs SET sdk_agent_enabled = false WHERE id = $1", [orgA]);
      expect((await proxy(run.runToken).expect(403)).body.error.message).toBe("sdk_agent_disabled_for_org");
      await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = NULL WHERE id = $1", [orgA]);
      expect((await proxy(run.runToken).expect(403)).body.error.message).toBe("sdk_agent_disabled_for_org");
      expect(received).toHaveLength(0);
      await pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = 1000000 WHERE id = $1", [orgA]);
      await finishRun(run.runId, run.claimToken);
      // With the cap unset no run is handed out either.
      await pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = NULL WHERE id = $1", [orgA]);
      await queueRun(orgA, projectA, sdkWorkerA);
      expect(await claimSdk(instanceA)).toBeNull();
    } finally {
      await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000 WHERE id = $1", [orgA]);
    }
  });

  it("uses the agent's provider account key, never forwards the run token or client headers, and never logs the token", async () => {
    captured = "";
    const run = await startRun(agentAccountA);
    const res = await proxy(run.runToken).expect(200);
    expect(res.body).toEqual(JSON_RESPONSE);
    expect(res.headers["request-id"]).toBe("req_fake_json");
    expect(received).toHaveLength(1);
    const got = received[0]!;
    expect(got.headers["x-api-key"]).toBe(FAKE_ACCOUNT_KEY);
    expect(got.headers["anthropic-version"]).toBe("2023-06-01");
    expect(got.headers["anthropic-beta"]).toBe("fake-beta-2026-01-01");
    expect(got.headers["x-stainless-fake"]).toBeUndefined();
    expect(got.headers.authorization).toBeUndefined();
    expect(JSON.stringify(got.headers)).not.toContain(run.runToken);
    expect(got.body).not.toContain(run.runToken);
    expect(JSON.parse(got.body)).toEqual(messageBody());
    const rows = await usageRows(run.runId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.org_id).toBe(orgA);
    expect(rows[0]!.provider_account_id).not.toBeNull();
    await finishRun(run.runId, run.claimToken);
    const audits = await pool.query<{ t: string }>("SELECT COALESCE(json_agg(a), '[]'::json)::text AS t FROM audit_events a");
    expect(audits.rows[0]!.t).not.toContain(run.runToken);
    expect(captured).not.toContain(run.runToken);
  });

  it("default org without an agent account uses the default key; without any key it is refused before upstream", async () => {
    const run = await startRun();
    await proxy(run.runToken).expect(200);
    expect(received[0]!.headers["x-api-key"]).toBe(FAKE_DEFAULT_KEY);
    received = [];
    const refused = await proxy(run.runToken, messageBody(), "?beta=true", noKeyApp).expect(403);
    expect(refused.body.error.message).toBe("provider_key_unavailable");
    expect(received).toHaveLength(0);
    expect(await usageRows(run.runId)).toHaveLength(1);
    await finishRun(run.runId, run.claimToken);
  });
});

describe("LLM proxy (SDK-1): model, max_tokens and budget", () => {
  it("refuses models outside the allowlist and max_tokens above the ceiling with no upstream call and no reservation", async () => {
    const run = await startRun();
    expect((await proxy(run.runToken, messageBody({ model: "claude-fable-5-2" })).expect(400)).body.error.message).toBe("model_not_allowed");
    expect((await proxy(run.runToken, messageBody({ max_tokens: 32_001 })).expect(400)).body.error.message).toBe("max_tokens_not_allowed");
    expect((await proxy(run.runToken, messageBody({ max_tokens: "10" })).expect(400)).body.error.message).toBe("max_tokens_not_allowed");
    // Duplicate keys cannot smuggle another model: the forwarded body is the parsed, validated one.
    await api()
      .post("/llm-proxy/v1/messages?beta=true")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(`{"model":"claude-fable-5-2","max_tokens":10,"messages":[],"model":"${MODEL}"}`)
      .expect(200);
    expect(JSON.parse(received[0]!.body).model).toBe(MODEL);
    expect(received).toHaveLength(1);
    expect(await usageRows(run.runId)).toHaveLength(1);
    await finishRun(run.runId, run.claimToken);
  });

  it("reserves and finalizes usage from the response (non-streaming)", async () => {
    const run = await startRun();
    await proxy(run.runToken).expect(200);
    const rows = await usageRows(run.runId);
    expect(rows).toEqual([
      {
        org_id: orgA,
        status: "completed",
        purpose: "sdk_agent",
        cost_usd_micros: String(JSON_COST),
        input_tokens: 100,
        output_tokens: 50,
        cache_read_tokens: 10,
        provider_account_id: null,
        request_id: "req_fake_json",
      },
    ]);
    await finishRun(run.runId, run.claimToken);
  });

  it("passes SSE through unchanged and finalizes usage from message_start/message_delta", async () => {
    const run = await startRun();
    upstreamMode = "stream";
    const res = await proxy(run.runToken, messageBody({ stream: true })).buffer(true).parse((r, cb) => {
      let data = "";
      r.setEncoding("utf8");
      r.on("data", (c: string) => (data += c));
      r.on("end", () => cb(null, data));
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/event-stream/);
    expect(res.body).toBe(SSE_BODY);
    const rows = await usageRows(run.runId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "completed", cost_usd_micros: String(STREAM_COST), input_tokens: 200, output_tokens: 80 });
    await finishRun(run.runId, run.claimToken);
  });

  it("marks usage failed on upstream errors (HTTP 500 and an error event in the stream)", async () => {
    const run = await startRun();
    upstreamMode = "error500";
    const r = await proxy(run.runToken).expect(500);
    expect(r.body.error.type).toBe("api_error");
    upstreamMode = "stream-error";
    await proxy(run.runToken, messageBody({ stream: true })).expect(200);
    const rows = await usageRows(run.runId);
    expect(rows.map((x) => x.status)).toEqual(["failed", "failed"]);
    // The partial stream is still billed from the usage seen (input 200 + output 1).
    expect(rows[1]!.cost_usd_micros).toBe(String(200 * 4 + 1 * 20));
    await finishRun(run.runId, run.claimToken);
  });

  it("refuses when the org monthly budget is exhausted, without failing the run", async () => {
    const run = await startRun();
    await pool.query(
      "INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros) VALUES ($1, 'anthropic', 1) ON CONFLICT (org_id, provider) DO UPDATE SET monthly_budget_usd_micros = 1",
      [orgA],
    );
    const r = await proxy(run.runToken).expect(403);
    expect(r.body.error.message).toBe("budget_exceeded");
    expect(received).toHaveLength(0);
    await pool.query("DELETE FROM org_budgets WHERE org_id = $1", [orgA]);
    const state = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [run.runId]);
    expect(state.rows[0]!.status).toBe("RUNNING");
    await finishRun(run.runId, run.claimToken);
  });

  it("fails the run with run_budget_exceeded when the run cost cap would be exceeded, and revokes the token", async () => {
    // Reserve per request ≈ 20,000 (1000 max_tokens × 20) + ~130 for the prompt; each request finalizes at JSON_COST (1,402).
    // Cap 22,000: 1st (0 + ~20.1k) and 2nd (1.4k + ~20.1k) pass, the 3rd (2.8k + ~20.1k) is over the cap.
    await pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = 22000 WHERE id = $1", [orgA]);
    try {
      const run = await startRun();
      await proxy(run.runToken).expect(200);
      await proxy(run.runToken).expect(200);
      const r = await proxy(run.runToken).expect(403);
      expect(r.body.error.message).toBe("run_budget_exceeded");
      const state = await pool.query<{ status: string; error_code: string | null }>(
        "SELECT status, error_code FROM agent_runs WHERE id = $1",
        [run.runId],
      );
      expect(state.rows[0]).toEqual({ status: "FAILED", error_code: "run_budget_exceeded" });
      expect((await pool.query("SELECT 1 FROM run_llm_tokens WHERE run_id = $1 AND revoked_at IS NOT NULL", [run.runId])).rowCount).toBe(1);
      await proxy(run.runToken).expect(401);
      expect(received).toHaveLength(2);
      const audit = await pool.query("SELECT 1 FROM audit_events WHERE action = 'llm_proxy.budget_exceeded' AND metadata->>'reason' = 'run_budget_exceeded'");
      expect(audit.rowCount).toBe(1);
    } finally {
      await pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = 1000000 WHERE id = $1", [orgA]);
    }
  });

  describe("P2-05C: recorded provider account version at claim", () => {
    it("keeps using the recorded provider account after agent edit, respects NULL version (no COALESCE), falls back for legacy runs, and uses new account for new runs", async () => {
      // Dedicated agent starting with accountAId
      const mutableAgentId = (
        await pool.query<{ id: string }>(
          "INSERT INTO agents (org_id, slug, name, provider_account_id) VALUES ($1, 'agent-sdk-p205c', 'Agent SDK P2-05C', $2) RETURNING id",
          [orgA, accountAId],
        )
      ).rows[0]!.id;

      // 1. Claim run1 with accountAId, then change agent to accountA2Id
      const run1 = await startRun(mutableAgentId);
      await pool.query("UPDATE agents SET provider_account_id = $2, updated_at = now() WHERE id = $1", [
        mutableAgentId,
        accountA2Id,
      ]);
      await proxy(run1.runToken).expect(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers["x-api-key"]).toBe(FAKE_ACCOUNT_KEY);
      expect((await usageRows(run1.runId))[0]!.provider_account_id).toBe(accountAId);
      await finishRun(run1.runId, run1.claimToken);

      // 2. Claim run2 while agent is at v2 (accountA2Id), then edit agent to NULL
      // Wait: first test NULL version -> agent bound later (COALESCE regression check)
      received = [];
      await pool.query("UPDATE agents SET provider_account_id = NULL, updated_at = now() WHERE id = $1", [mutableAgentId]);
      const runNull = await startRun(mutableAgentId);
      await pool.query("UPDATE agents SET provider_account_id = $2, updated_at = now() WHERE id = $1", [
        mutableAgentId,
        accountA2Id,
      ]);
      await proxy(runNull.runToken).expect(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers["x-api-key"]).toBe(FAKE_DEFAULT_KEY);
      expect((await usageRows(runNull.runId))[0]!.provider_account_id).toBeNull();
      await finishRun(runNull.runId, runNull.claimToken);

      // 3. New run claimed after agent edit to accountA2Id uses FAKE_ACCOUNT_KEY_2
      received = [];
      const runNew = await startRun(mutableAgentId);
      await proxy(runNew.runToken).expect(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers["x-api-key"]).toBe(FAKE_ACCOUNT_KEY_2);
      expect((await usageRows(runNew.runId))[0]!.provider_account_id).toBe(accountA2Id);
      await finishRun(runNew.runId, runNew.claimToken);

      // 4. Legacy run (agent_config_version_id IS NULL) reads live agent row (accountA2Id)
      received = [];
      const legacyRun = await startRun(mutableAgentId);
      await pool.query("UPDATE agent_runs SET agent_config_version_id = NULL WHERE id = $1", [legacyRun.runId]);
      await proxy(legacyRun.runToken).expect(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers["x-api-key"]).toBe(FAKE_ACCOUNT_KEY_2);
      expect((await usageRows(legacyRun.runId))[0]!.provider_account_id).toBe(accountA2Id);
      await finishRun(legacyRun.runId, legacyRun.claimToken);
    });

    it("rejects immediately when the recorded provider account is switched to assisted after claim", async () => {
      const assistAcct = (
        await pool.query<{ id: string }>(
          `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, usage_mode)
           VALUES ($1, 'anthropic-sdk-assist', 'Anthropic Assist', 'anthropic', $2, 'approved', 'api') RETURNING id`,
          [orgA, `env:${ACCOUNT_KEY_ASSIST_ENV}`],
        )
      ).rows[0]!.id;
      const assistAgent = (
        await pool.query<{ id: string }>(
          "INSERT INTO agents (org_id, slug, name, provider_account_id) VALUES ($1, 'agent-sdk-assist', 'Agent Assist', $2) RETURNING id",
          [orgA, assistAcct],
        )
      ).rows[0]!.id;

      const run = await startRun(assistAgent);
      // Point agent to accountAId (api, valid key), and verify recorded assistAcct works while api, then fails once assisted
      await pool.query("UPDATE agents SET provider_account_id = $2, updated_at = now() WHERE id = $1", [
        assistAgent,
        accountAId,
      ]);
      await proxy(run.runToken, messageBody(), "?beta=true", noKeyApp).expect(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.headers["x-api-key"]).toBe(FAKE_ASSIST_KEY);

      received = [];
      await pool.query("UPDATE provider_accounts SET usage_mode = 'assisted' WHERE id = $1", [assistAcct]);

      const refused = await proxy(run.runToken, messageBody(), "?beta=true", noKeyApp).expect(403);
      expect(refused.body.error.message).toBe("provider_key_unavailable");
      expect(received).toHaveLength(0);
      await finishRun(run.runId, run.claimToken);
    });
  });
});
