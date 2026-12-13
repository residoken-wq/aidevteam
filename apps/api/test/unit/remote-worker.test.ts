import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadRemoteWorkerConfig, readWorkerToken } from "../../src/remote-worker-config";
import { RemoteRunQueue } from "../../src/runs/remote/remote-worker";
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
    });
    expect(loadRemoteWorkerConfig({ ...env, WORKER_REMOTE_PUBLISH_ENABLED: "true" }).publishEnabled).toBe(true);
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
