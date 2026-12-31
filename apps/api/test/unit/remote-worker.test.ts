import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type CodingPatchProposal, type TaskContract } from "@aidevteam/contracts";
import { runTestCommands, type SandboxExec } from "@aidevteam/worker-runtime";
import { describe, expect, it, vi } from "vitest";
import { loadRemoteWorkerConfig, readWorkerToken, sdkProxyBaseUrl } from "../../src/remote-worker-config";
import { createRemoteCodingRunner, RemoteRunQueue } from "../../src/runs/remote/remote-worker";
import { createConfiguredSdkRunner, loadSdkQuery } from "../../src/runs/remote/sdk-loader";
import { WorkerProcess } from "../../src/runs/worker-process";
import { parseControlCenterUrl, WorkerApiClient, WorkerApiError } from "../../src/runs/remote/worker-api-client";

/** D-6 slice D6-4c: Worker API client, remote queue and remote worker config. Fake values only. */
const TOKEN = "wkr_FAKE_worker_token_for_tests_only_0001";
const INSTANCE = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";
const CLAIM = "33333333-3333-4333-8333-333333333333";

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>, calls: Call[] = []): typeof fetch {
  return (async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
}

describe("WorkerApiClient (D6-4c)", () => {
  it("accepts https or loopback http only, without credentials, query or fragment", () => {
    expect(parseControlCenterUrl("https://cc.example.com/").href).toBe("https://cc.example.com/");
    expect(parseControlCenterUrl("http://127.0.0.1:3001").href).toBe("http://127.0.0.1:3001/");
    for (const bad of ["http://cc.example.com", "ftp://cc.example.com", "https://u:p@cc.example.com", "https://cc.example.com/?a=1", "x"]) {
      expect(() => parseControlCenterUrl(bad)).toThrow();
    }
    expect(() => new WorkerApiClient({ baseUrl: "https://cc.example.com", token: "short" })).toThrow(/invalid format/);
  });

  it("sends the bearer token, never follows redirects, and validates responses", async () => {
    const calls: Call[] = [];
    const client = new WorkerApiClient({
      baseUrl: "https://cc.example.com/base",
      token: TOKEN,
      fetchFn: fakeFetch(
        [
          { status: 201, body: { instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 } },
          { status: 200, body: { run: null } },
          { status: 200, body: { unexpected: true } },
        ],
        calls,
      ),
    });
    expect(await client.register("runner-1", 1)).toEqual({ instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 });
    expect(calls[0]!.url).toBe("https://cc.example.com/base/worker-api/v1/instances");
    expect(calls[0]!.init.redirect).toBe("error");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(await client.claim(INSTANCE)).toBeNull();
    await expect(client.claim(INSTANCE)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("maps errors to short codes without the token", async () => {
    const client = new WorkerApiClient({
      baseUrl: "https://cc.example.com",
      token: TOKEN,
      fetchFn: fakeFetch([
        { status: 409, body: { statusCode: 409, message: "run_not_held" } },
        { status: 500, body: { message: `boom ${TOKEN}` } },
      ]),
    });
    const held = { runId: RUN, instanceId: INSTANCE, claimToken: CLAIM };
    const first = await client.repoToken(held, "fetch").catch((e: unknown) => e);
    expect(first).toBeInstanceOf(WorkerApiError);
    expect(first).toMatchObject({ status: 409, code: "run_not_held", message: "worker_api_409_run_not_held" });
    const second = (await client.repoToken(held, "fetch").catch((e: unknown) => e)) as WorkerApiError;
    expect(second.code).toBe("http_error");
    expect(second.message).not.toContain(TOKEN);
    await expect(client.claim("../admin")).rejects.toMatchObject({ code: "invalid_id" });

    const offline = new WorkerApiClient({
      baseUrl: "https://cc.example.com",
      token: TOKEN,
      fetchFn: (async () => {
        throw new Error(`connect failed ${TOKEN}`);
      }) as typeof fetch,
    });
    const err = (await offline.claim(INSTANCE).catch((e: unknown) => e)) as WorkerApiError;
    expect(err.code).toBe("network_error");
    expect(err.message).not.toContain(TOKEN);
  });

  it("SDK-2b: supports sdk_agent claim, tool-approval create/long-poll, and run events", async () => {
    const calls: Call[] = [];
    const approvalId = "44444444-4444-4444-8444-444444444444";
    const client = new WorkerApiClient({
      baseUrl: "https://cc.example.com/api",
      token: TOKEN,
      fetchFn: fakeFetch(
        [
          { status: 200, body: { run: null } },
          { status: 201, body: { id: approvalId, status: "pending", expiresAt: "2026-12-25T03:00:00.000Z" } },
          { status: 200, body: { id: approvalId, status: "allowed", decidedAt: "2026-12-25T02:35:00.000Z", note: null } },
          { status: 200, body: { accepted: 1, duplicates: 0, truncated: 0 } },
        ],
        calls,
      ),
    });

    const held = { runId: RUN, instanceId: INSTANCE, claimToken: CLAIM };
    expect(await client.claim(INSTANCE, "sdk_agent")).toBeNull();
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ workerType: "sdk_agent" });

    const created = await client.createToolApproval(held, { tool: "Bash", inputSummary: "git status" });
    expect(created.id).toBe(approvalId);
    expect(calls[1]!.url).toBe(`https://cc.example.com/api/worker-api/v1/runs/${RUN}/tool-approvals`);

    const polled = await client.waitToolApproval(held, approvalId, 25);
    expect(polled.status).toBe("allowed");
    expect(calls[2]!.url).toBe(`https://cc.example.com/api/worker-api/v1/runs/${RUN}/tool-approvals/${approvalId}?wait=25`);
    expect(calls[2]!.init.method).toBe("GET");
    expect(calls[2]!.init.headers).toMatchObject({
      "X-Worker-Instance-Id": INSTANCE,
      "X-Claim-Token": CLAIM,
    });

    const evRes = await client.appendRunEvents(held, [{ seq: 1, kind: "turn", payload: { turn: 0, maxTurns: 40 } }]);
    expect(evRes.accepted).toBe(1);
    expect(calls[3]!.url).toBe(`https://cc.example.com/api/worker-api/v1/runs/${RUN}/events`);
  });
});

describe("RemoteRunQueue (D6-4c)", () => {
  const claimed = {
    runId: RUN,
    claimToken: CLAIM,
    attempt: 1,
    leaseExpiresAt: null,
    orgSlug: "acme",
    projectSlug: "shop",
    taskNumber: 7,
    title: "Task giả",
    description: null,
    contract: null,
  };

  it("keeps the claim payload in memory, completes with the instance id and treats 410 as lost runs", async () => {
    const completed: unknown[] = [];
    let heartbeatStatus = 200;
    const client = {
      register: async () => ({ instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 }),
      stop: async () => undefined,
      claim: async () => claimed,
      heartbeat: async () => {
        if (heartbeatStatus === 410) throw new WorkerApiError(410, "instance_stopped");
        return { renewed: [RUN], lost: [] };
      },
      complete: async (_runId: string, body: unknown) => {
        completed.push(body);
        return true;
      },
      repoToken: async () => {
        throw new Error("not used");
      },
      proposePatch: async () => {
        throw new Error("not used");
      },
      pullRequest: async () => {
        throw new Error("not used");
      },
    };
    const queue = new RemoteRunQueue(client);
    expect(await queue.registerInstance("runner", 1)).toBe(INSTANCE);
    const job = await queue.claim(INSTANCE);
    expect(job).toMatchObject({ id: RUN, claimToken: CLAIM, attempt: 1, taskNumber: 7 });
    // No approved contract in the payload: the runner will fail closed (no approved hash).
    expect(queue.context(RUN)).toMatchObject({ orgSlug: "acme", projectSlug: "shop", contract: null, contractApprovedSha256: null });
    expect(queue.held(RUN)).toEqual({ runId: RUN, instanceId: INSTANCE, claimToken: CLAIM });

    expect(await queue.heartbeat(INSTANCE, [{ runId: RUN, claimToken: CLAIM }])).toEqual({ renewed: [RUN], lost: [] });
    heartbeatStatus = 410;
    expect(await queue.heartbeat(INSTANCE, [{ runId: RUN, claimToken: CLAIM }])).toEqual({ renewed: [], lost: [RUN] });
    expect(await queue.reapExpiredRuns()).toEqual([]);

    expect(await queue.complete(RUN, CLAIM, { status: "SUCCEEDED", summary: "ok", log: "", errorCode: null })).toEqual({
      applied: true,
      status: "SUCCEEDED",
    });
    expect(completed).toEqual([{ instanceId: INSTANCE, claimToken: CLAIM, status: "SUCCEEDED", summary: "ok", log: "", errorCode: null }]);
    expect(queue.context(RUN)).toBeNull();
    expect(() => queue.held(RUN)).toThrow("run_not_held");
  });

  it("SDK-2b: never claims sdk_agent runs when sdkAgentEnabled is false, and claims them when true", async () => {
    const claimCalls: Array<string | undefined> = [];
    const client = {
      register: async () => ({ instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 }),
      stop: async () => undefined,
      claim: async (_instanceId: string, workerType?: string) => {
        claimCalls.push(workerType);
        if (workerType === "sdk_agent") {
          return { ...claimed, runToken: "t".repeat(43) };
        }
        return null;
      },
      heartbeat: async () => ({ renewed: [RUN], lost: [] }),
      complete: async () => true,
      repoToken: async () => {
        throw new Error("not used");
      },
      proposePatch: async () => {
        throw new Error("not used");
      },
      pullRequest: async () => {
        throw new Error("not used");
      },
    };

    const disabledQueue = new RemoteRunQueue(client, { instanceId: INSTANCE });
    expect(await disabledQueue.claim(INSTANCE)).toBeNull();
    expect(claimCalls).toEqual([undefined]);

    claimCalls.length = 0;
    const enabledQueue = new RemoteRunQueue(client, { instanceId: INSTANCE, sdkAgentEnabled: true });
    const job = await enabledQueue.claim(INSTANCE);
    expect(job?.id).toBe(RUN);
    expect(claimCalls).toContain("sdk_agent");
    expect(enabledQueue.workerType(RUN)).toBe("sdk_agent");
    expect(enabledQueue.sdkContext(RUN)?.runToken).toBe("t".repeat(43));
  });

  it("MO-10: records redacted worktree cleanup path and before/after bytes in the completed run log", async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-cleanup-")));
    try {
      const origin = path.join(tmp, "origin");
      const repoRoot = path.join(tmp, "repos");
      const worktreeRoot = path.join(tmp, "worktrees");
      fs.mkdirSync(path.join(origin, "src"), { recursive: true });
      fs.writeFileSync(path.join(origin, "src", "a.ts"), "export const a = 1;\n");
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
      git(origin, "init", "-q", "-b", "main");
      git(origin, "config", "core.autocrlf", "false");
      git(origin, "add", ".");
      git(origin, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");

      const contract: TaskContract = {
        version: 1,
        objective: "Set a to 2",
        acceptanceCriteria: [{ id: "AC-1", text: "a equals 2" }],
        allowedPaths: ["src/**"],
        forbiddenPaths: [],
        testCommands: [],
        outOfScope: [],
        notes: null,
      };
      const patch = ["--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-export const a = 1;", "+export const a = 2;", ""].join("\n");
      const completed: Array<{ log: string; status: string }> = [];
      const client = {
        register: async () => ({ instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 }),
        stop: async () => undefined,
        claim: async () => ({
          ...claimed,
          contract,
        }),
        heartbeat: async () => ({ renewed: [RUN], lost: [] }),
        complete: async (_runId: string, body: { log: string; status: string }) => {
          completed.push(body);
          return true;
        },
        repoToken: async () => ({
          token: ["gh", "s_"].join("") + "x".repeat(24),
          fullName: "example-org/example-repo",
          defaultBranch: "main",
        }),
        proposePatch: async () => ({
          summary: "set a to 2",
          patch,
          touchedPaths: ["src/a.ts"],
          notes: [],
        }),
        pullRequest: async () => {
          throw new Error("not used");
        },
        appendRunEvents: async () => ({ accepted: 1, duplicates: 0, truncated: 0 }),
      };

      const queue = new RemoteRunQueue(client);
      await queue.registerInstance("runner", 1);
      await queue.claim(INSTANCE);
      const runner = createRemoteCodingRunner(queue, client, {
        repoRoot,
        worktreeRoot,
        publish: false,
        testRemoteUrl: pathToFileURL(origin).href,
      });

      const out = await runner.run({ runId: RUN, attempt: 1 });
      expect(out.status).toBe("SUCCESS");
      const expectedWorktree = path.join(worktreeRoot, RUN);
      expect(fs.existsSync(expectedWorktree)).toBe(false);

      const fakeSecret = ["gh", "p_"].join("") + "y".repeat(24);
      await queue.complete(RUN, CLAIM, {
        status: "SUCCEEDED",
        summary: out.summary,
        log: `result token=${fakeSecret}`,
        errorCode: null,
      });
      expect(completed).toHaveLength(1);
      expect(completed[0]!.log).not.toContain(fakeSecret);
      expect(completed[0]!.log).toContain("[REDACTED]");
      expect(completed[0]!.log).toContain(`worktree_cleanup path=${expectedWorktree}`);
      expect(completed[0]!.log).toMatch(/bytes_before=[1-9][0-9]* bytes_after=0 removed=true/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("remote worker config (D6-4c)", () => {
  const env = {
    CONTROL_CENTER_URL: "https://cc.example.com",
    WORKER_API_TOKEN_FILE: "/run/secrets/fake-worker-token",
    CODING_RUNNER_REPO_ROOT: "/srv/runner/repos",
    CODING_RUNNER_WORKTREE_ROOT: "/srv/runner/worktrees",
  };

  it("needs no database, GitHub App or Anthropic settings and defaults to no publishing", () => {
    expect(loadRemoteWorkerConfig(env)).toEqual({
      controlCenterUrl: "https://cc.example.com",
      tokenFile: "/run/secrets/fake-worker-token",
      workerLabel: "runner",
      concurrency: 1,
      runnerTimeoutMs: 900_000,
      repoRoot: "/srv/runner/repos",
      worktreeRoot: "/srv/runner/worktrees",
      publishEnabled: false,
      testSandbox: null,
      sdkAgent: {
        enabled: false,
        model: null,
        maxTurns: 40,
        maxBudgetUsd: null,
        sdkPath: null,
        sandbox: null,
      },
    });
    expect(loadRemoteWorkerConfig({ ...env, WORKER_REMOTE_PUBLISH_ENABLED: "true" }).publishEnabled).toBe(true);
  });

  it("SDK-2b/2c: parses SDK_AGENT_* config (disabled by default), requires digest image + safe network when enabled, and computes proxy base URL", () => {
    expect(loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "TRUE" }).sdkAgent.enabled).toBe(false);
    const sdkImage = `ghcr.io/example-org/aidevteam-runner@sha256:${"c".repeat(64)}`;
    const enabled = loadRemoteWorkerConfig({
      ...env,
      SDK_AGENT_ENABLED: "true",
      SDK_AGENT_IMAGE: sdkImage,
      SDK_AGENT_NETWORK: "sdk_agent_egress",
      SDK_AGENT_MODEL: "claude-sonnet-4-5-20250929",
      SDK_AGENT_MAX_TURNS: "25",
      SDK_AGENT_MAX_BUDGET_USD: "3.5",
    });
    expect(enabled.sdkAgent).toEqual({
      enabled: true,
      model: "claude-sonnet-4-5-20250929",
      maxTurns: 25,
      maxBudgetUsd: 3.5,
      sdkPath: null,
      sandbox: {
        image: sdkImage,
        network: "sdk_agent_egress",
        relay: null,
        timeoutMs: 600_000,
        memory: "2g",
        cpus: "2",
        pidsLimit: 256,
        usernsUidBase: null,
        claudeExecutablePath: "/usr/local/bin/claude",
      },
    });
    // SDK-2d: defaults to network=none and fails closed if SDK_AGENT_RELAY_SOCKET_DIR is missing
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "true", SDK_AGENT_IMAGE: sdkImage })).toThrow(
      /UDS relay/,
    );
    const relayEnabled = loadRemoteWorkerConfig({
      ...env,
      SDK_AGENT_ENABLED: "true",
      SDK_AGENT_IMAGE: sdkImage,
      SDK_AGENT_RELAY_SOCKET_DIR: "/run/user/1001/sdk-relay",
      SDK_AGENT_RELAY_PORT: "18080",
    });
    expect(relayEnabled.sdkAgent.sandbox).toMatchObject({
      image: sdkImage,
      network: "none",
      relay: { socketDir: "/run/user/1001/sdk-relay", port: 18080 },
    });
    // Allows SDK_AGENT_RELAY_SOCKET_DIR when SDK_AGENT_ENABLED=false (set by add-org-runner.sh)
    expect(
      loadRemoteWorkerConfig({
        ...env,
        SDK_AGENT_ENABLED: "false",
        SDK_AGENT_RELAY_SOCKET_DIR: "/run/user/1001/sdk-relay",
      }).sdkAgent.enabled,
    ).toBe(false);
    expect(() =>
      loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "true", SDK_AGENT_RELAY_SOCKET_DIR: "rel/dir" }),
    ).toThrow(/SDK_AGENT_RELAY_SOCKET_DIR/);
    expect(() =>
      loadRemoteWorkerConfig({
        ...env,
        SDK_AGENT_ENABLED: "true",
        SDK_AGENT_IMAGE: sdkImage,
        SDK_AGENT_RELAY_SOCKET_DIR: `/${"a".repeat(90)}`,
      }),
    ).toThrow(/sun_path/);
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "true" })).toThrow(/digest/);
    expect(() =>
      loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "true", SDK_AGENT_IMAGE: "ghcr.io/example-org/aidevteam-runner:latest" }),
    ).toThrow(/digest/);
    for (const badNet of ["none", "host", "bridge", "default"]) {
      expect(() =>
        loadRemoteWorkerConfig({ ...env, SDK_AGENT_ENABLED: "true", SDK_AGENT_IMAGE: sdkImage, SDK_AGENT_NETWORK: badNet }),
      ).toThrow(/network/);
    }
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_USERNS_UID_BASE: "100000" })).toThrow(/SDK_AGENT_USERNS_UID_BASE/);
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_MODEL: "Bad Model!" })).toThrow(/SDK_AGENT_MODEL/);
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_MAX_TURNS: "0" })).toThrow(/SDK_AGENT_MAX_TURNS/);
    expect(() => loadRemoteWorkerConfig({ ...env, SDK_AGENT_MAX_BUDGET_USD: "-1" })).toThrow(/SDK_AGENT_MAX_BUDGET_USD/);
    expect(sdkProxyBaseUrl("https://cc.example.com/api")).toBe("https://cc.example.com/api/llm-proxy");
    expect(sdkProxyBaseUrl("http://127.0.0.1:3001")).toBe("http://127.0.0.1:3001/llm-proxy");
  });

  it("SDK-2c: boots normally when SDK_AGENT_ENABLED=false even if @anthropic-ai/claude-agent-sdk is absent, and dynamically imports when enabled", async () => {
    const missingErr = Object.assign(new Error("Cannot find package '@anthropic-ai/claude-agent-sdk'"), {
      code: "ERR_MODULE_NOT_FOUND",
    });
    let importCalls = 0;
    const absentImporter = async () => {
      importCalls += 1;
      throw missingErr;
    };

    const disabledCfg = loadRemoteWorkerConfig(env);
    const dummyClient = new WorkerApiClient({ baseUrl: "https://cc.example.com", token: TOKEN });
    const disabledQueue = new RemoteRunQueue(dummyClient, { instanceId: INSTANCE, sdkAgentEnabled: disabledCfg.sdkAgent.enabled });
    expect(
      await createConfiguredSdkRunner({
        config: disabledCfg,
        queue: disabledQueue,
        client: dummyClient,
        importer: absentImporter,
      }),
    ).toBeNull();
    expect(importCalls).toBe(0);

    const sdkImage = `ghcr.io/example-org/aidevteam-runner@sha256:${"d".repeat(64)}`;
    const enabledCfg = loadRemoteWorkerConfig({
      ...env,
      SDK_AGENT_ENABLED: "true",
      SDK_AGENT_IMAGE: sdkImage,
      SDK_AGENT_RELAY_SOCKET_DIR: "/run/user/1001/sdk-relay",
      SDK_AGENT_SDK_PATH: "/opt/aidevteam-runner/sdk/sdk.mjs",
    });
    const enabledQueue = new RemoteRunQueue(dummyClient, { instanceId: INSTANCE, sdkAgentEnabled: true });
    const runner = await createConfiguredSdkRunner({
      config: enabledCfg,
      queue: enabledQueue,
      client: dummyClient,
      importer: async (spec) => {
        expect(spec).toMatch(/^file:\/\/.*sdk\.mjs$/);
        return {
          query: () => {
            throw new Error("stub");
          },
        };
      },
    });
    expect(runner).not.toBeNull();
    await expect(loadSdkQuery({ importer: absentImporter })).rejects.toThrow(/Cannot find package/);
  });

  it("rejects plain http, relative or nested paths and short timeouts", () => {
    expect(() => loadRemoteWorkerConfig({ ...env, CONTROL_CENTER_URL: "http://cc.example.com" })).toThrow(/CONTROL_CENTER_URL/);
    expect(() => loadRemoteWorkerConfig({ ...env, WORKER_API_TOKEN_FILE: "token.txt" })).toThrow(/WORKER_API_TOKEN_FILE/);
    expect(() => loadRemoteWorkerConfig({ ...env, CODING_RUNNER_WORKTREE_ROOT: "/srv/runner/repos/wt" })).toThrow(/non-nested/);
    expect(() => loadRemoteWorkerConfig({ ...env, RUNNER_TIMEOUT_MS: "1000" })).toThrow(/RUNNER_TIMEOUT_MS/);
    expect(() => loadRemoteWorkerConfig({ ...env, WORKER_LABEL: "bad label" })).toThrow(/WORKER_LABEL/);
    expect(() => loadRemoteWorkerConfig({})).toThrow(/CONTROL_CENTER_URL/);
  });

  it("D6-5: the test sandbox needs a digest-pinned image, a safe network and room in the runner timeout", () => {
    const image = `ghcr.io/example-org/runner@sha256:${"b".repeat(64)}`;
    const on = { ...env, CODING_TEST_SANDBOX_ENABLED: "true", CODING_TEST_IMAGE: image, RUNNER_TIMEOUT_MS: "900000" };
    expect(loadRemoteWorkerConfig(on).testSandbox).toEqual({
      image,
      network: "none",
      timeoutMs: 600_000,
      memory: "2g",
      cpus: "2",
      pidsLimit: 256,
      usernsUidBase: null,
    });
    expect(loadRemoteWorkerConfig({ ...on, CODING_TEST_USERNS_UID_BASE: "100000" }).testSandbox?.usernsUidBase).toBe(
      100_000,
    );
    expect(loadRemoteWorkerConfig({ ...on, CODING_TEST_USERNS_UID_BASE: "" }).testSandbox?.usernsUidBase).toBeNull();
    expect(loadRemoteWorkerConfig({ ...on, CODING_TEST_USERNS_UID_BASE: "4294957293" }).testSandbox?.usernsUidBase).toBe(
      4_294_957_293,
    );
    for (const badBase of ["-1", "abc", "1.5", " 100 ", "0x10", "4294957294", "999999999999999999"]) {
      expect(() => loadRemoteWorkerConfig({ ...on, CODING_TEST_USERNS_UID_BASE: badBase })).toThrow(
        /CODING_TEST_USERNS_UID_BASE/,
      );
    }
    expect(() => loadRemoteWorkerConfig({ ...env, CODING_TEST_USERNS_UID_BASE: "100000" })).toThrow(
      /CODING_TEST_USERNS_UID_BASE/,
    );
    expect(() => loadRemoteWorkerConfig({ ...on, CODING_TEST_IMAGE: "ghcr.io/example-org/runner:latest" })).toThrow(/digest/);
    expect(() => loadRemoteWorkerConfig({ ...on, CODING_TEST_IMAGE: undefined })).toThrow(/digest/);
    expect(() => loadRemoteWorkerConfig({ ...on, CODING_TEST_NETWORK: "host" })).toThrow(/network/);
    expect(() => loadRemoteWorkerConfig({ ...on, RUNNER_TIMEOUT_MS: "600000" })).toThrow(/CODING_TEST_TIMEOUT_MS \+ 300000/);
  });

  it("D6-4d: the runner env template parses with this loader and keeps publishing and tests off", () => {
    const file = path.resolve(__dirname, "../../../../deploy/runner/remote-worker.env.example");
    const fromTemplate = Object.fromEntries(
      fs
        .readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );
    const cfg = loadRemoteWorkerConfig(fromTemplate);
    expect(cfg).toMatchObject({ publishEnabled: false, testSandbox: null, concurrency: 1 });
    expect(cfg.tokenFile).toBe("/etc/aidevteam-runner/worker-token");
  });

  it("reads the token file without echoing its path or contents", () => {
    expect(readWorkerToken("/x", () => `${TOKEN}\n`)).toBe(TOKEN);
    for (const read of [
      () => "not a token!",
      () => {
        throw new Error("ENOENT /run/secrets/fake-worker-token");
      },
    ]) {
      const err = (() => {
        try {
          readWorkerToken("/run/secrets/fake-worker-token", read);
        } catch (e) {
          return e as Error;
        }
        return null;
      })();
      expect(err).not.toBeNull();
      expect(err!.message).not.toContain("/run/secrets");
      expect(err!.message).not.toContain("not a token");
    }
  });
});

describe("RUN-CANCEL-1: cancelling or timing out a remote_coding run", { timeout: 60_000 }, () => {
  const approvedTask: TaskContract = {
    version: 1,
    objective: "Đổi hằng số a thành 2",
    acceptanceCriteria: [{ id: "AC-1", text: "a bằng 2" }],
    allowedPaths: ["src/**"],
    forbiddenPaths: [],
    testCommands: [["pnpm", "test"]],
    outOfScope: [],
    notes: null,
  };
  const PATCH = ["--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-export const a = 1;", "+export const a = 2;", ""].join("\n");
  const proposal: CodingPatchProposal = { summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] };
  const never = (signal?: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new WorkerApiError(0, "aborted")), { once: true });
    });

  type Stage = "propose" | "tests" | "push_token" | "push" | "pull_request" | "none";

  /**
   * Real worker loop, queue, runner and git against a fake Worker API. At `stopIn` the heartbeat reports the run lost
   * (cause "cancel") or the worker's own runner timeout fires (cause "timeout").
   */
  async function stopDuring(
    stopIn: Stage,
    cause: "cancel" | "timeout" = "cancel",
    whileRunning?: (worker: WorkerProcess) => Promise<void>,
    sendMilestone: (signal?: AbortSignal) => Promise<void> = async () => undefined,
  ) {
    // A distinctive delay lets the test fire the runner timeout at an exact stage instead of racing the clock.
    const runnerTimeoutMs = 987_654;
    let fireRunnerTimeout: () => void = () => undefined;
    const realSetTimeout = globalThis.setTimeout;
    const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...args: unknown[]) => {
      if (ms === runnerTimeoutMs) fireRunnerTimeout = fn;
      return (realSetTimeout as (...a: unknown[]) => NodeJS.Timeout)(fn, ms, ...args);
    }) as typeof setTimeout);
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "run-cancel-")));
    const origin = path.join(tmp, "origin");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: origin, encoding: "utf8" }).trim();
    fs.mkdirSync(path.join(origin, "src"), { recursive: true });
    fs.writeFileSync(path.join(origin, "src", "a.ts"), "export const a = 1;\n");
    git("init", "-q", "-b", "main");
    git("config", "core.autocrlf", "false");
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");

    const events: string[] = [];
    const docker: string[] = [];
    const milestones: Array<{ seq: number; milestone: unknown; exitCode?: unknown; settled: boolean }> = [];
    let completed: { status: string; errorCode: string | null } | null = null;
    let payloadHeldByRunner: boolean | null = null;
    let cancelled = false;
    let claims = 0;
    let runSignal: AbortSignal | undefined;
    const stopNow = () => {
      if (cause === "cancel") cancelled = true;
      else fireRunnerTimeout();
    };
    // Marks the stage; the target stage then waits until the runner has been told to stop.
    const enter = async (stage: Stage) => {
      events.push(stage);
      if (stage !== stopIn) return;
      stopNow();
      while (!runSignal?.aborted) await new Promise((r) => setTimeout(r, 5));
      payloadHeldByRunner = queue.context(RUN) !== null;
    };
    const repo = { token: ["gh", "s_"].join("") + "y".repeat(24), fullName: "example-org/shop", defaultBranch: "main" };
    const client = {
      register: async () => ({ instanceId: INSTANCE, leaseMs: 120000, heartbeatMs: 40000 }),
      stop: async () => undefined,
      claim: async () =>
        claims++ > 0
          ? null
          : {
              runId: RUN,
              claimToken: CLAIM,
              attempt: 1,
              leaseExpiresAt: null,
              orgSlug: "acme",
              projectSlug: "shop",
              taskNumber: 7,
              title: "Task",
              description: null,
              contract: approvedTask,
            },
      heartbeat: async () => (cancelled ? { renewed: [], lost: [RUN] } : { renewed: [RUN], lost: [] }),
      complete: async (_id: string, body: { status: string; errorCode: string | null }) => {
        completed = { status: body.status, errorCode: body.errorCode };
        events.push(`complete:${body.status}`);
        return true;
      },
      repoToken: async (_held: unknown, purpose: "fetch" | "push") => {
        if (purpose === "push") await enter("push_token");
        return repo;
      },
      proposePatch: async (_held: unknown, _files: unknown, signal?: AbortSignal) => {
        if (stopIn === "propose") {
          events.push("propose");
          stopNow();
          return never(signal);
        }
        await enter("propose");
        return proposal;
      },
      pullRequest: async () => {
        await enter("pull_request");
        return { prNumber: 7, htmlUrl: "https://github.com/example-org/shop/pull/7" };
      },
      appendRunEvents: async (
        _held: unknown,
        sent: { seq: number; kind: string; payload: Record<string, unknown> }[],
        signal?: AbortSignal,
      ) => {
        for (const e of sent) {
          expect(e.kind).toBe("turn");
          milestones.push({ seq: e.seq, ...(e.payload as { milestone: string }), settled: cancelled || completed !== null });
        }
        await sendMilestone(signal);
        return { accepted: sent.length, duplicates: 0, truncated: 0 };
      },
    };
    const queue = new RemoteRunQueue(client, { instanceId: INSTANCE });
    // The docker CLI stand-in: `run` lasts until the stage is over, and an abort runs the kill hook like spawnExec does.
    const exec: SandboxExec = async (argv, options) => {
      docker.push(argv.slice(1).join(" ").replace(/^run .*/, "run"));
      if (argv[1] === "run") {
        await enter("tests");
        if (options.signal?.aborted) await options.onTimeout();
      }
      return { exitCode: 0, timedOut: false, output: "" };
    };
    const coding = createRemoteCodingRunner(queue, client, {
      repoRoot: path.join(tmp, "repos"),
      worktreeRoot: path.join(tmp, "worktrees"),
      publish: true,
      testRemoteUrl: pathToFileURL(origin).href,
      push: async (o) => {
        expect(o.signal).toBeUndefined();
        await enter("push");
      },
      runTests: async (input) => {
        expect(input.signal).toBe(runSignal);
        return runTestCommands({
          config: { image: `ghcr.io/example-org/runner@sha256:${"a".repeat(64)}`, network: "none", timeoutMs: 60_000, memory: "2g", cpus: "2", pidsLimit: 256 },
          runId: input.runId,
          workspacePath: "/srv/w",
          commands: input.commands,
          signal: input.signal,
          exec,
          env: {},
        });
      },
    });
    const worker = new WorkerProcess(
      null,
      { workerLabel: "remote:test", concurrency: 1, heartbeatMs: 20, leaseMs: 120_000, runnerTimeoutMs },
      {
        runQueue: queue,
        runner: {
          run: (input) => {
            runSignal = input.signal;
            return coding.run(input);
          },
        },
      },
    );
    try {
      await worker.start();
      const deadline = Date.now() + 30_000;
      while ((claims === 0 || worker.getActiveJobCount() === 0) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
      await whileRunning?.(worker);
      while (worker.getActiveJobCount() > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
      expect(worker.getActiveJobCount()).toBe(0);
      // The slot is free only once the runner has cleaned up, and nothing about the run stays in memory.
      expect(fs.existsSync(path.join(tmp, "worktrees", RUN))).toBe(false);
      const maps = queue as unknown as Record<"claimed" | "cleanupEvidence" | "recordedErrorCodes", Map<string, unknown>>;
      expect([maps.claimed.size, maps.cleanupEvidence.size, maps.recordedErrorCodes.size]).toEqual([0, 0, 0]);
      await worker.stop(1000);
      return { events, docker, milestones, completed, payloadHeldByRunner, aborted: runSignal?.aborted };
    } finally {
      timers.mockRestore();
      await worker.stop(1000);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  it.each<[Stage, string[]]>([
    ["propose", ["propose"]],
    ["tests", ["propose", "tests"]],
    ["push_token", ["propose", "tests", "push_token"]],
    // A push already running is left to finish (the remote ends in a known state), but no PR is requested.
    ["push", ["propose", "tests", "push_token", "push"]],
    // A PR request already sent is not cut off: Control Center decides it under a row lock.
    ["pull_request", ["propose", "tests", "push_token", "push", "pull_request"]],
  ])("a cancel during %s stops there and never reports a result for the run", async (stage, expected) => {
    const { events, completed, payloadHeldByRunner } = await stopDuring(stage);
    expect(events).toEqual(expected);
    expect(completed).toBeNull();
    // The heartbeat already reported the run lost, but the payload stays until the runner is done with it.
    if (stage !== "propose") expect(payloadHeldByRunner).toBe(true);
  });

  it.each<[Stage, string[]]>([
    ["propose", ["propose"]],
    ["tests", ["propose", "tests"]],
    ["push_token", ["propose", "tests", "push_token"]],
    ["push", ["propose", "tests", "push_token", "push"]],
  ])("a runner timeout during %s stops the runner there, and the run still ends FAILED/timeout", async (stage, expected) => {
    const { events, completed, docker } = await stopDuring(stage, "timeout");
    expect(events.filter((e) => !e.startsWith("complete"))).toEqual(expected);
    expect(events.filter((e) => e.startsWith("complete"))).toEqual(["complete:FAILED"]);
    expect(completed).toEqual({ status: "FAILED", errorCode: "timeout" });
    const container = "aidevteam-test-222222222222-1";
    if (stage === "tests") expect(docker).toEqual(["run", `kill ${container}`, `rm --force ${container}`]);
  });

  it("shutdown drains a run that was not cancelled: the signal stays quiet and the run completes", async () => {
    const { events, aborted } = await stopDuring("none", "cancel", (worker) => worker.stop(30_000));
    expect(aborted).toBe(false);
    expect(events).toEqual(["propose", "tests", "push_token", "push", "pull_request", "complete:SUCCEEDED"]);
  });

  const MILESTONES = [
    { seq: 1, milestone: "repo_prepared", settled: false },
    { seq: 2, milestone: "agent_started", settled: false },
    { seq: 3, milestone: "patch_ready", settled: false },
    { seq: 4, milestone: "tests_started", settled: false },
    { seq: 5, milestone: "tests_finished", exitCode: 0, settled: false },
    { seq: 6, milestone: "push_done", settled: false },
  ];

  it("RUN-PROGRESS-1: a completed run sends every milestone in order before the result", async () => {
    const { milestones } = await stopDuring("none");
    expect(milestones).toEqual(MILESTONES);
  });

  it.each(["cancel", "timeout"] as const)("RUN-PROGRESS-1: sends no milestone once a %s stopped the run", async (cause) => {
    const { milestones } = await stopDuring("push", cause);
    expect(milestones).toEqual(MILESTONES.slice(0, 5));
  });

  it.each<[string, () => Promise<void>, number]>([
    ["fails", () => Promise.reject(new WorkerApiError(500, "http_error")), 6],
    // The first request never ends: the others wait behind it, the run does not.
    ["hangs", () => new Promise<void>(() => undefined), 1],
  ])("RUN-PROGRESS-1: an events endpoint that %s neither fails nor delays the run", async (_label, send, sentCount) => {
    const { events, completed, milestones } = await stopDuring("none", "cancel", undefined, send);
    expect(events.at(-1)).toBe("complete:SUCCEEDED");
    expect(completed).toEqual({ status: "SUCCEEDED", errorCode: null });
    expect(milestones).toHaveLength(sentCount);
  });

  it("aborts in-flight Worker API calls that take the run signal", async () => {
    const controller = new AbortController();
    const client = new WorkerApiClient({
      baseUrl: "https://cc.example.com",
      token: TOKEN,
      fetchFn: ((_url: URL | string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        })) as typeof fetch,
    });
    const held = { runId: RUN, instanceId: INSTANCE, claimToken: CLAIM };
    const calls: Promise<unknown>[] = [
      client.proposePatch(held, [], controller.signal),
      client.repoToken(held, "push", controller.signal),
      client.appendRunEvents(held, [], controller.signal),
    ];
    controller.abort();
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: "aborted" });
  });
});
