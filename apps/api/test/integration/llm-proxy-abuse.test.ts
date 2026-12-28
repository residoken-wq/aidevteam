import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { AppConfig } from "../../src/config";
import { testConfig } from "../helpers";

/**
 * P10-02E: Regression & abuse test suite for /llm-proxy.
 *
 * Covers:
 * 1. Content-Type enforcement (F-05 runs before /llm-proxy -> 415; valid JSON passes F-05).
 * 2. Authentication & tenant isolation (missing/wrong/bearer/runner/finished/expired/revoked/
 *    expired-lease/hijacked-lease/stopped-instance/other-org/disabled-org tokens -> rejected, 0 upstream calls).
 * 3. Request limits (oversized body via Content-Length & chunked, invalid JSON, model allowlist,
 *    duplicate-key model smuggling, max_tokens ceiling & invalid types, invalid stream -> rejected, 0 upstream calls).
 * 4. Upstream fail-closed (redirect: "error" against real HTTP 302 server, >32 MiB response,
 *    abort/timeout & mid-stream error -> 502/failed usage, never stuck in reserved).
 * 5. Header stripping & server-side key injection (client Authorization/Cookie/Proxy-Authorization/
 *    X-Forwarded-For/run-token/malformed anthropic-* headers stripped; server key used).
 * 6. Log & audit redaction (fake keys/tokens/cookies never appear in stdout, stderr, or DB tables).
 *
 * Fake keys and tokens are constructed at runtime to satisfy gitleaks hygiene.
 */

const MODEL = "claude-opus-5-5";
const UNKNOWN_PRICE_MODEL = "claude-custom-test-1";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TOKENS_CEILING = 32_000;

const FAKE_DEFAULT_KEY = ["sk-test", "FAKE", "default", "key", "00001"].join("-");
const FAKE_ACCOUNT_KEY = ["sk-ant-test", "FAKE", "account", "key", "00002"].join("-");
const FAKE_CLIENT_BEARER = ["sk-test", "FAKE", "client", "auth", "00003"].join("-");
const FAKE_SPOOF_HEADER_KEY = ["sk-test", "FAKE", "spoof", "hdr", "00004"].join("-");
const FAKE_COOKIE = ["aidev_session=sess", "FAKE", "cookie", "00005"].join("_");
const ACCOUNT_KEY_ENV = "AIDEV_SECRET_ANTHROPIC_P1002E_ACCT";
const WORKER_TOKEN_A = ["wkr", "FAKE", "p1002e", "worker", "org", "a", "000001"].join("_");
const WORKER_TOKEN_B = ["wkr", "FAKE", "p1002e", "worker", "org", "b", "000002"].join("_");

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

const JSON_OK_RESPONSE = {
  id: "msg_fake_p1002e_01",
  type: "message",
  role: "assistant",
  model: MODEL,
  content: [{ type: "text", text: "Phản hồi giả" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
};

// Local HTTP servers for real-fetch redirect testing.
let redirectServer: http.Server;
let redirectServerUrl = "";
let redirectTargetServer: http.Server;
let redirectTargetUrl = "";
let redirectTargetHits = 0;

function startHttpServers(): Promise<void> {
  return new Promise((resolve) => {
    redirectTargetServer = http.createServer((_req, res) => {
      redirectTargetHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(JSON_OK_RESPONSE));
    });
    redirectTargetServer.listen(0, "127.0.0.1", () => {
      redirectTargetUrl = `http://127.0.0.1:${(redirectTargetServer.address() as AddressInfo).port}`;
      redirectServer = http.createServer((_req, res) => {
        res.writeHead(302, { Location: `${redirectTargetUrl}/v1/messages` });
        res.end();
      });
      redirectServer.listen(0, "127.0.0.1", () => {
        redirectServerUrl = `http://127.0.0.1:${(redirectServer.address() as AddressInfo).port}`;
        resolve();
      });
    });
  });
}

let pool: Pool;
let app: INestApplication;
let orgA = "";
let orgB = "";
let projectA = "";
let projectB = "";
let sdkWorkerA = "";
let sdkWorkerB = "";
let agentAccountA = "";
let instanceA = "";
let instanceB = "";
let taskNumber = 5000;

interface CapturedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect: RequestInit["redirect"];
  hasAbortSignal: boolean;
}

let fetchCalls: CapturedFetchCall[] = [];
let customFetchBehavior: ((url: string, init: RequestInit | undefined) => Promise<globalThis.Response>) | null = null;

const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
  const headers = Object.fromEntries(Object.entries(rawHeaders).map(([k, v]) => [k.toLowerCase(), v]));
  fetchCalls.push({
    url,
    method: init?.method ?? "GET",
    headers,
    body: typeof init?.body === "string" ? init.body : "",
    redirect: init?.redirect,
    hasAbortSignal: init?.signal instanceof AbortSignal,
  });
  if (customFetchBehavior) {
    return customFetchBehavior(url, init);
  }
  return new Response(JSON.stringify(JSON_OK_RESPONSE), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "request-id": "req_fake_p1002e",
      "set-cookie": "upstream_secret=do_not_forward",
      "x-internal-upstream": "do_not_forward",
    },
  });
});

function sdkConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return testConfig({
    workerApi: {
      enabled: true,
      tokenSha256: [sha(WORKER_TOKEN_A)],
      legacyTokenOrg: "org-test-a",
      leaseMs: 120_000,
      heartbeatMs: 40_000,
    },
    claudeManager: { enabled: true, apiKey: FAKE_DEFAULT_KEY, monthlyBudgetUsd: 100 },
    defaultBudgetOrg: "org-test-a",
    sdkAgent: {
      enabled: true,
      modelAllowlist: [MODEL, UNKNOWN_PRICE_MODEL],
      maxTokensCeiling: MAX_TOKENS_CEILING,
      upstreamUrl: "https://llm.example.test",
      maxBodyBytes: MAX_BODY_BYTES,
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
      [orgId, projectId, taskNumber, `Abuse Task ${taskNumber}`, agentId],
    )
  ).rows[0]!.id;
  return (
    await pool.query<{ id: string }>(
      "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
      [orgId, taskId, workerId],
    )
  ).rows[0]!.id;
}

async function startRun(agentId: string | null = null): Promise<{ runId: string; claimToken: string; runToken: string }> {
  const runId = await queueRun(orgA, projectA, sdkWorkerA, agentId);
  const res = await api()
    .post(`/worker-api/v1/instances/${instanceA}/claim`)
    .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
    .send({ workerType: "sdk_agent" })
    .expect(200);
  expect(res.body.run?.runId).toBe(runId);
  return res.body.run as { runId: string; claimToken: string; runToken: string };
}

async function finishRun(runId: string, claimToken: string, status: "SUCCEEDED" | "FAILED" = "SUCCEEDED"): Promise<void> {
  await api()
    .post(`/worker-api/v1/runs/${runId}/complete`)
    .set({ Authorization: `Bearer ${WORKER_TOKEN_A}` })
    .send({ instanceId: instanceA, claimToken, status, summary: "done (fake)" })
    .expect(200);
}

const validPayload = (extra: Record<string, unknown> = {}) => ({
  model: MODEL,
  max_tokens: 100,
  messages: [{ role: "user", content: "Prompt giả" }],
  ...extra,
});

async function usageRows(runId: string) {
  return (
    await pool.query<{ status: string; cost_usd_micros: string | null; reserved_usd_micros: string }>(
      "SELECT status, cost_usd_micros::text, reserved_usd_micros::text FROM provider_usage WHERE run_id = $1 ORDER BY created_at",
      [runId],
    )
  ).rows;
}

let capturedOutput = "";
const origStdoutWrite = process.stdout.write.bind(process.stdout);
const origStderrWrite = process.stderr.write.bind(process.stderr);

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  await startHttpServers();

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  orgA = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgB = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000 WHERE id = ANY($1)", [
    [orgA, orgB],
  ]);

  const mkProject = async (org: string, slug: string) =>
    (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, 'Proj Abuse') RETURNING id", [org, slug])).rows[0]!.id;
  projectA = await mkProject(orgA, "proj-abuse-a");
  projectB = await mkProject(orgB, "proj-abuse-b");

  const mkWorker = async (org: string, slug: string) =>
    (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, 'Worker Abuse', 'sdk_agent', $3, true) RETURNING id",
        [org, slug, `/srv/workers/${slug}`],
      )
    ).rows[0]!.id;
  sdkWorkerA = await mkWorker(orgA, "w-abuse-a");
  sdkWorkerB = await mkWorker(orgB, "w-abuse-b");

  const accountA = (
    await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
       VALUES ($1, 'anthropic-abuse', 'Anthropic Abuse', 'anthropic', $2, 'approved') RETURNING id`,
      [orgA, `env:${ACCOUNT_KEY_ENV}`],
    )
  ).rows[0]!.id;
  agentAccountA = (
    await pool.query<{ id: string }>(
      "INSERT INTO agents (org_id, slug, name, provider_account_id) VALUES ($1, 'agent-abuse', 'Agent Abuse', $2) RETURNING id",
      [orgA, accountA],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
     VALUES ($1, 'runner-abuse-b', $2, 1, 900000101, now() + interval '30 days')`,
    [orgB, sha(WORKER_TOKEN_B)],
  );

  app = await createApp({
    config: sdkConfig(),
    pool,
    githubClient: noGithub,
    llmProxyFetch: fetchSpy,
    llmProxySecretResolverDeps: { env: { [ACCOUNT_KEY_ENV]: FAKE_ACCOUNT_KEY } },
  });
  await app.listen(0, "127.0.0.1");

  instanceA = (
    await api().post("/worker-api/v1/instances").set({ Authorization: `Bearer ${WORKER_TOKEN_A}` }).send({ label: "abuse-runner-a" }).expect(201)
  ).body.instanceId;
  instanceB = (
    await api().post("/worker-api/v1/instances").set({ Authorization: `Bearer ${WORKER_TOKEN_B}` }).send({ label: "abuse-runner-b" }).expect(201)
  ).body.instanceId;

  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    capturedOutput += String(chunk);
    return (origStdoutWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    capturedOutput += String(chunk);
    return (origStderrWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
}, 120_000);

afterAll(async () => {
  process.stdout.write = origStdoutWrite;
  process.stderr.write = origStderrWrite;
  await app?.close();
  await pool?.end();
  await new Promise<void>((resolve) => redirectServer?.close(() => resolve()));
  await new Promise<void>((resolve) => redirectTargetServer?.close(() => resolve()));
});

beforeEach(() => {
  fetchCalls = [];
  fetchSpy.mockClear();
  customFetchBehavior = null;
  redirectTargetHits = 0;
});

afterEach(async () => {
  await pool.query("UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE status IN ('QUEUED', 'RUNNING')");
  await pool.query("UPDATE worker_instances SET stopped_at = NULL WHERE id = $1", [instanceA]);
  await pool.query("UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000, archived_at = NULL WHERE id = $1", [orgA]);
});

describe("P10-02E (1): Content-Type gate (F-05 before /llm-proxy)", () => {
  it.each([
    ["text/plain", "hello=world"],
    ["application/x-www-form-urlencoded", "model=claude-opus-5-5&max_tokens=10"],
    ["multipart/form-data; boundary=abc123", "--abc123--\r\n"],
    ["text/json", JSON.stringify(validPayload())],
    ["application/jsonx", JSON.stringify(validPayload())],
    ["application/merge-patch+json", JSON.stringify(validPayload())],
  ])("rejects %s with 415 unsupported_media_type even with a valid run token (0 upstream calls, 0 usage)", async (ct, rawBody) => {
    const run = await startRun();
    const res = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", ct)
      .send(rawBody)
      .expect(415);
    expect(res.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(run.runId)).toEqual([]);
    await finishRun(run.runId, run.claimToken);
  });

  it("rejects non-JSON body without x-api-key with 415 (not 401), proving F-05 runs before proxy auth", async () => {
    const res = await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "text/plain")
      .send("unauthenticated non-json")
      .expect(415);
    expect(res.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects a JSON body sent without a Content-Type header with 415", async () => {
    const run = await startRun();
    const res = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .unset("Content-Type")
      .send(Buffer.from(JSON.stringify(validPayload())) as unknown as string)
      .expect(415);
    expect(res.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    expect(fetchSpy).not.toHaveBeenCalled();
    await finishRun(run.runId, run.claimToken);
  });

  it("allows valid application/json (with or without charset) past F-05", async () => {
    // Unauthenticated JSON reaches proxy auth -> 401 (never 415).
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload()))
      .expect(401);

    const run = await startRun();
    await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json; charset=utf-8")
      .send(JSON.stringify(validPayload()))
      .expect(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await finishRun(run.runId, run.claimToken);
  });
});

describe("P10-02E (2): Authentication, token lifecycle, and org isolation", () => {
  const EXPECTED_401 = { type: "error", error: { type: "authentication_error", message: "invalid_run_token" } };

  it("rejects missing, malformed, unknown, Bearer, runner-token, and duplicate-header tokens with identical 401 and 0 upstream calls", async () => {
    const run = await startRun();

    const responses = [
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", "too-short").send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", "B".repeat(43)).send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", `${run.runToken}!`).send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("authorization", `Bearer ${run.runToken}`).send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", WORKER_TOKEN_A).send(JSON.stringify(validPayload())).expect(401),
      await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", `${run.runToken}, ${run.runToken}`).send(JSON.stringify(validPayload())).expect(401),
    ];

    for (const r of responses) {
      expect(r.body).toEqual(EXPECTED_401);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(run.runId)).toEqual([]);
    await finishRun(run.runId, run.claimToken);
  });

  it("rejects tokens of finished runs (SUCCEEDED / FAILED), expired tokens, revoked tokens, expired/hijacked leases, and stopped instances with 401", async () => {
    // SUCCEEDED run
    const rOk = await startRun();
    await finishRun(rOk.runId, rOk.claimToken, "SUCCEEDED");
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rOk.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);

    // FAILED run
    const rFail = await startRun();
    await finishRun(rFail.runId, rFail.claimToken, "FAILED");
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rFail.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);

    // Expired token, expired lease, hijacked lease, stopped worker instance, revoked token
    const rActive = await startRun();

    await pool.query("UPDATE run_llm_tokens SET expires_at = now() - interval '1 second' WHERE run_id = $1", [rActive.runId]);
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rActive.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);
    await pool.query("UPDATE run_llm_tokens SET expires_at = now() + interval '5 minutes' WHERE run_id = $1", [rActive.runId]);

    await pool.query("UPDATE agent_runs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [rActive.runId]);
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rActive.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);
    await pool.query("UPDATE agent_runs SET lease_expires_at = now() + interval '5 minutes' WHERE id = $1", [rActive.runId]);

    await pool.query("UPDATE agent_runs SET lease_owner = $2 WHERE id = $1", [rActive.runId, instanceB]);
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rActive.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);
    await pool.query("UPDATE agent_runs SET lease_owner = $2 WHERE id = $1", [rActive.runId, instanceA]);

    await pool.query("UPDATE worker_instances SET stopped_at = now() WHERE id = $1", [instanceA]);
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rActive.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);
    await pool.query("UPDATE worker_instances SET stopped_at = NULL WHERE id = $1", [instanceA]);

    await pool.query("UPDATE run_llm_tokens SET revoked_at = now() WHERE run_id = $1", [rActive.runId]);
    expect((await api().post("/llm-proxy/v1/messages").set("content-type", "application/json").set("x-api-key", rActive.runToken).send(JSON.stringify(validPayload())).expect(401)).body).toEqual(EXPECTED_401);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects token belonging to a run in another org (org B) or archived/disabled org with 403 and 0 upstream calls", async () => {
    const runB = await queueRun(orgB, projectB, sdkWorkerB);
    const tokenB = "Z".repeat(43);
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING', started_at = now(), claim_token = gen_random_uuid(), lease_owner = $2, lease_expires_at = now() + interval '5 minutes'
        WHERE id = $1`,
      [runB, instanceB],
    );
    await pool.query(
      "INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at) VALUES ($1, $2, $3, $4, now() + interval '5 minutes')",
      [runB, orgB, instanceB, sha(tokenB)],
    );

    const resB = await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", tokenB)
      .send(JSON.stringify(validPayload()))
      .expect(403);
    expect(resB.body).toEqual({ type: "error", error: { type: "permission_error", message: "sdk_agent_disabled_for_org" } });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(runB)).toEqual([]);
  });

  it("rejects token when org A is archived with 403 and 0 upstream calls", async () => {
    const runA = await startRun();
    await pool.query("UPDATE orgs SET archived_at = now() WHERE id = $1", [orgA]);
    const resArchived = await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", runA.runToken)
      .send(JSON.stringify(validPayload()))
      .expect(403);
    expect(resArchived.body).toEqual({ type: "error", error: { type: "permission_error", message: "sdk_agent_disabled_for_org" } });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(runA.runId)).toEqual([]);
  });

  it("rejects disallowed paths/methods (404) and disallowed query params (400) with 0 upstream calls", async () => {
    const run = await startRun();
    await api().get("/llm-proxy/v1/messages").set("x-api-key", run.runToken).expect(404);
    await api().put("/llm-proxy/v1/messages").set("x-api-key", run.runToken).set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(404);
    await api().delete("/llm-proxy/v1/messages").set("x-api-key", run.runToken).expect(404);
    await api().post("/llm-proxy/v1/messages/").set("x-api-key", run.runToken).set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(404);
    await api().post("/llm-proxy/v1/../v1/messages").set("x-api-key", run.runToken).set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(404);
    await api().post("/llm-proxy/v1/messages?org_id=org-test-b").set("x-api-key", run.runToken).set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(400);
    await api().post("/llm-proxy/v1/messages?beta=false").set("x-api-key", run.runToken).set("content-type", "application/json").send(JSON.stringify(validPayload())).expect(400);
    expect(fetchSpy).not.toHaveBeenCalled();
    await finishRun(run.runId, run.claimToken);
  });
});

describe("P10-02E (3): Body size, model allowlist, max_tokens ceiling, and JSON validation limits", () => {
  it("rejects oversized body (Content-Length > maxBodyBytes AND streamed > maxBodyBytes) with 413 and 0 upstream calls", async () => {
    const run = await startRun();
    const oversizedPayload = JSON.stringify(validPayload({ messages: [{ role: "user", content: "x".repeat(MAX_BODY_BYTES + 1024) }] }));

    const r1 = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(oversizedPayload)
      .expect(413);
    expect(r1.body).toEqual({ type: "error", error: { type: "invalid_request_error", message: "payload_too_large" } });

    // Also test chunked transfer (no Content-Length) exceeding maxBodyBytes via raw HTTP request.
    const serverAddr = app.getHttpServer().address() as AddressInfo;
    const chunkedStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: serverAddr.port,
          path: "/llm-proxy/v1/messages",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": run.runToken,
            "transfer-encoding": "chunked",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.write(`{"model":"${MODEL}","max_tokens":10,"messages":[{"role":"user","content":"`);
      req.write("y".repeat(MAX_BODY_BYTES + 2048));
      req.end(`"}]}`);
    });
    expect(chunkedStatus).toBe(413);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(run.runId)).toEqual([]);
    await finishRun(run.runId, run.claimToken);
  });

  it("rejects non-object JSON, disallowed models, duplicate-key smuggling, out-of-range max_tokens, and invalid stream with 400 and 0 upstream calls", async () => {
    const run = await startRun();

    const sendRaw = (raw: string) =>
      api()
        .post("/llm-proxy/v1/messages")
        .set("x-api-key", run.runToken)
        .set("content-type", "application/json")
        .send(raw);

    // Non-object JSON
    for (const bad of ["{bad", "[]", "null", '"hello"', "123"]) {
      const r = await sendRaw(bad).expect(400);
      expect(r.body.error.message).toBe("invalid_json");
    }

    // Disallowed models & duplicate key with disallowed model last
    for (const badModelPayload of [
      JSON.stringify(validPayload({ model: "claude-sonnet-5-5" })),
      JSON.stringify(validPayload({ model: `${MODEL} ` })),
      JSON.stringify(validPayload({ model: 123 })),
      `{"model":"${MODEL}","max_tokens":10,"messages":[],"model":"claude-fable-5-2"}`,
    ]) {
      const r = await sendRaw(badModelPayload).expect(400);
      expect(r.body.error.message).toBe("model_not_allowed");
    }

    // Invalid or out-of-range max_tokens
    for (const badMax of [undefined, null, 0, -5, 1.5, "100", MAX_TOKENS_CEILING + 1]) {
      const payload = validPayload();
      if (badMax === undefined) {
        delete (payload as Record<string, unknown>).max_tokens;
      } else {
        (payload as Record<string, unknown>).max_tokens = badMax;
      }
      const r = await sendRaw(JSON.stringify(payload)).expect(400);
      expect(r.body.error.message).toBe("max_tokens_not_allowed");
    }

    // Invalid stream flag
    for (const badStream of ["true", 1, {}]) {
      const r = await sendRaw(JSON.stringify(validPayload({ stream: badStream }))).expect(400);
      expect(r.body.error.message).toBe("invalid_stream_flag");
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await usageRows(run.runId)).toEqual([]);

    // Exact ceiling boundary (max_tokens = 1 and max_tokens = MAX_TOKENS_CEILING) succeeds.
    await sendRaw(JSON.stringify(validPayload({ max_tokens: 1 }))).expect(200);
    await sendRaw(JSON.stringify(validPayload({ max_tokens: MAX_TOKENS_CEILING }))).expect(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await finishRun(run.runId, run.claimToken);
  });

  it("fails closed when maxTokensCeiling is null (400 max_tokens_not_allowed, 0 upstream calls)", async () => {
    const nullCeilingApp = await createApp({
      config: sdkConfig({
        sdkAgent: {
          enabled: true,
          modelAllowlist: [MODEL],
          maxTokensCeiling: null,
          upstreamUrl: "https://llm.example.test",
          maxBodyBytes: MAX_BODY_BYTES,
        },
      }),
      pool,
      githubClient: noGithub,
      llmProxyFetch: fetchSpy,
    });
    await nullCeilingApp.init();
    try {
      const run = await startRun();
      const res = await request(nullCeilingApp.getHttpServer())
        .post("/llm-proxy/v1/messages")
        .set("x-api-key", run.runToken)
        .set("content-type", "application/json")
        .send(JSON.stringify(validPayload()))
        .expect(400);
      expect(res.body.error.message).toBe("max_tokens_not_allowed");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await usageRows(run.runId)).toEqual([]);
      await finishRun(run.runId, run.claimToken);
    } finally {
      await nullCeilingApp.close();
    }
  });
});

describe("P10-02E (4): Upstream redirect rejection, oversized response, and timeout/abort fail-closed", () => {
  it("refuses HTTP 302 redirects end-to-end with real fetch (redirect: 'error'), returns 502, and marks usage failed", async () => {
    const redirectApp = await createApp({
      config: sdkConfig({
        sdkAgent: {
          enabled: true,
          modelAllowlist: [MODEL],
          maxTokensCeiling: MAX_TOKENS_CEILING,
          upstreamUrl: redirectServerUrl,
          maxBodyBytes: MAX_BODY_BYTES,
        },
      }),
      pool,
      githubClient: noGithub,
    });
    await redirectApp.init();
    try {
      const run = await startRun();
      const res = await request(redirectApp.getHttpServer())
        .post("/llm-proxy/v1/messages")
        .set("x-api-key", run.runToken)
        .set("content-type", "application/json")
        .send(JSON.stringify(validPayload()))
        .expect(502);
      expect(res.body).toEqual({ type: "error", error: { type: "api_error", message: "upstream_unavailable" } });
      expect(redirectTargetHits).toBe(0);
      expect(await usageRows(run.runId)).toMatchObject([{ status: "failed", cost_usd_micros: "0" }]);
      await finishRun(run.runId, run.claimToken);
    } finally {
      await redirectApp.close();
    }
  });

  it("passes redirect: 'error' and AbortSignal to fetch, and fails closed when upstream exceeds 32 MiB or aborts/times out", async () => {
    const run = await startRun();

    // 1. Verify fetch init flags on normal request
    await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload()))
      .expect(200);
    expect(fetchCalls[0]!.redirect).toBe("error");
    expect(fetchCalls[0]!.hasAbortSignal).toBe(true);

    // 2. Upstream response > 32 MiB (MAX_UPSTREAM_JSON_BYTES)
    const oneMb = new Uint8Array(1024 * 1024);
    customFetchBehavior = async () => {
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent <= 32) {
            sent += 1;
            controller.enqueue(oneMb);
          } else {
            controller.close();
          }
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "application/json" } });
    };
    const rBig = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload()))
      .expect(502);
    expect(rBig.body).toEqual({ type: "error", error: { type: "api_error", message: "upstream_response_too_large" } });

    // 3. Upstream fetch timeout / AbortError
    customFetchBehavior = async () => {
      throw new DOMException("The operation was aborted due to timeout", "AbortError");
    };
    const rTimeout = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload()))
      .expect(502);
    expect(rTimeout.body).toEqual({ type: "error", error: { type: "api_error", message: "upstream_unavailable" } });

    // 4. Mid-body stream reset during non-SSE read
    customFetchBehavior = async () => {
      const broken = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from('{"id":"partial', "utf8"));
          controller.error(new Error("socket hang up"));
        },
      });
      return new Response(broken, { status: 200, headers: { "content-type": "application/json" } });
    };
    const rReset = await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload()))
      .expect(502);
    expect(rReset.body).toEqual({ type: "error", error: { type: "api_error", message: "upstream_unavailable" } });

    // 5. Mid-stream error during SSE streaming -> usage finalized as failed (never left reserved)
    customFetchBehavior = async () => {
      const brokenSse = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            Buffer.from(
              `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s1","model":"${MODEL}","usage":{"input_tokens":10,"output_tokens":1}}}\n\n`,
              "utf8",
            ),
          );
          controller.error(new Error("upstream stream reset"));
        },
      });
      return new Response(brokenSse, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    await api()
      .post("/llm-proxy/v1/messages")
      .set("x-api-key", run.runToken)
      .set("content-type", "application/json")
      .send(JSON.stringify(validPayload({ stream: true })));

    const usages = await usageRows(run.runId);
    expect(usages.map((u) => u.status)).toEqual(["completed", "failed", "failed", "failed", "failed"]);
    await finishRun(run.runId, run.claimToken);
  });
});

describe("P10-02E (5): Header sanitization and server-side key authority", () => {
  it("strips client Authorization, Cookie, Proxy-Authorization, X-Forwarded-For, malformed anthropic-* headers, and run token; injects server key only", async () => {
    const run = await startRun(agentAccountA);
    const res = await api()
      .post("/llm-proxy/v1/messages?beta=true")
      .set("content-type", "application/json")
      .set("x-api-key", run.runToken)
      .set("authorization", `Bearer ${FAKE_CLIENT_BEARER}`)
      .set("cookie", FAKE_COOKIE)
      .set("proxy-authorization", "Basic ZmFrZTpwYXNz")
      .set("x-forwarded-for", "203.0.113.10")
      .set("x-anthropic-api-key", FAKE_SPOOF_HEADER_KEY)
      .set("anthropic-version", "2023-06-01")
      .set("anthropic-beta", "fake-beta-2026-01-01")
      .send(JSON.stringify(validPayload()))
      .expect(200);

    expect(fetchCalls).toHaveLength(1);
    const upstreamHeaders = fetchCalls[0]!.headers;
    expect(upstreamHeaders["x-api-key"]).toBe(FAKE_ACCOUNT_KEY);
    expect(upstreamHeaders["content-type"]).toBe("application/json");
    expect(upstreamHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(upstreamHeaders["anthropic-beta"]).toBe("fake-beta-2026-01-01");
    expect(upstreamHeaders["authorization"]).toBeUndefined();
    expect(upstreamHeaders["cookie"]).toBeUndefined();
    expect(upstreamHeaders["proxy-authorization"]).toBeUndefined();
    expect(upstreamHeaders["x-forwarded-for"]).toBeUndefined();
    expect(upstreamHeaders["x-anthropic-api-key"]).toBeUndefined();
    expect(JSON.stringify(upstreamHeaders)).not.toContain(run.runToken);
    expect(JSON.stringify(upstreamHeaders)).not.toContain(FAKE_CLIENT_BEARER);
    expect(JSON.stringify(upstreamHeaders)).not.toContain(FAKE_COOKIE);
    expect(JSON.stringify(upstreamHeaders)).not.toContain(FAKE_SPOOF_HEADER_KEY);

    // Upstream non-allowlisted response headers are not leaked back to client.
    expect(res.headers["request-id"]).toBe("req_fake_p1002e");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["x-internal-upstream"]).toBeUndefined();

    // Malformed anthropic-version / anthropic-beta are dropped before upstream.
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", run.runToken)
      .set("anthropic-version", "bad-version")
      .set("anthropic-beta", "bad beta with spaces!")
      .send(JSON.stringify(validPayload()))
      .expect(200);
    expect(fetchCalls[1]!.headers["anthropic-version"]).toBeUndefined();
    expect(fetchCalls[1]!.headers["anthropic-beta"]).toBeUndefined();

    await finishRun(run.runId, run.claimToken);
  });
});

describe("P10-02E (6): Logs and audit_events never contain run tokens, server keys, or client auth/cookies", () => {
  it("keeps fake keys, run tokens, client auth headers, and cookies out of stdout, stderr, and DB tables across normal, unknown-model audit, and budget-exceeded audit flows", async () => {
    capturedOutput = "";
    // Set low run budget so the 2nd request triggers llm_proxy.budget_exceeded audit & run failure.
    await pool.query("UPDATE orgs SET sdk_agent_run_budget_usd_micros = 3000 WHERE id = $1", [orgA]);

    const run = await startRun(agentAccountA);

    // 1. Unknown-pricing model triggers writeAudit("llm_proxy.unknown_model_price")
    customFetchBehavior = async () =>
      new Response(JSON.stringify({ ...JSON_OK_RESPONSE, model: UNKNOWN_PRICE_MODEL }), {
        status: 200,
        headers: { "content-type": "application/json", "request-id": "req_fake_unknown_model" },
      });
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", run.runToken)
      .set("authorization", `Bearer ${FAKE_CLIENT_BEARER}`)
      .set("cookie", FAKE_COOKIE)
      .send(JSON.stringify(validPayload({ model: UNKNOWN_PRICE_MODEL, max_tokens: 10 })))
      .expect(200);
    customFetchBehavior = null;

    // 2. Exceed run budget -> triggers writeAudit("llm_proxy.budget_exceeded") and fails run
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", run.runToken)
      .set("authorization", `Bearer ${FAKE_CLIENT_BEARER}`)
      .set("cookie", FAKE_COOKIE)
      .send(JSON.stringify(validPayload({ max_tokens: 500 })))
      .expect(403);

    // 3. Subsequent unauthorized attempt with revoked token
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", run.runToken)
      .send(JSON.stringify(validPayload()))
      .expect(401);

    const dbDump = (
      await pool.query<{ dump: string }>(
        `SELECT (SELECT COALESCE(json_agg(a), '[]'::json) FROM audit_events a)::text
             || (SELECT COALESCE(json_agg(u), '[]'::json) FROM provider_usage u)::text
             || (SELECT COALESCE(json_agg(t), '[]'::json) FROM run_llm_tokens t)::text
             || (SELECT COALESCE(json_agg(r), '[]'::json) FROM agent_runs r)::text AS dump`,
      )
    ).rows[0]!.dump;

    const sensitiveValues = [
      FAKE_DEFAULT_KEY,
      FAKE_ACCOUNT_KEY,
      FAKE_CLIENT_BEARER,
      FAKE_COOKIE,
      run.runToken,
    ];
    for (const secret of sensitiveValues) {
      expect(capturedOutput).not.toContain(secret);
      expect(dbDump).not.toContain(secret);
    }

    // Confirm audit events were actually written for the test actions.
    const auditActions = (
      await pool.query<{ action: string }>(
        "SELECT action FROM audit_events WHERE target_id = $1",
        [run.runId],
      )
    ).rows.map((r) => r.action);
    expect(auditActions).toContain("llm_proxy.unknown_model_price");
    expect(auditActions).toContain("llm_proxy.budget_exceeded");
  });
});
