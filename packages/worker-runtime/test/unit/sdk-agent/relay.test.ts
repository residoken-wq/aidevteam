import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveUpstreamProxyRequestUrl,
  startSdkAgentRelayForwarder,
  validateUpstreamProxyBaseUrl,
} from "../../../src/sdk-agent";

const RUN_ID = "3f2a9c1e-0000-4000-8000-000000000001";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function httpOverSocket(
  socketPath: string,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

describe("sdk-agent UDS relay forwarder (SDK-2d)", () => {
  it("validates upstream proxyBaseUrl strictly and only allows POST /llm-proxy/v1/messages[?beta=true]", () => {
    expect(validateUpstreamProxyBaseUrl("https://cc.example.com/api/llm-proxy").href).toBe(
      "https://cc.example.com/api/llm-proxy",
    );
    expect(validateUpstreamProxyBaseUrl("http://127.0.0.1:3001/llm-proxy").href).toBe(
      "http://127.0.0.1:3001/llm-proxy",
    );
    expect(() => validateUpstreamProxyBaseUrl("http://cc.example.com/llm-proxy")).toThrow(/https/);
    expect(() => validateUpstreamProxyBaseUrl("https://cc.example.com/api")).toThrow(/\/llm-proxy/);
    expect(() => validateUpstreamProxyBaseUrl("https://u:p@cc.example.com/llm-proxy")).toThrow(/credentials/);

    expect(
      resolveUpstreamProxyRequestUrl("https://cc.example.com/api/llm-proxy", "POST", "/llm-proxy/v1/messages"),
    ).toEqual({
      ok: true,
      upstreamUrl: "https://cc.example.com/api/llm-proxy/v1/messages",
    });
    expect(
      resolveUpstreamProxyRequestUrl(
        "https://cc.example.com/api/llm-proxy/",
        "POST",
        "/llm-proxy/v1/messages?beta=true",
      ),
    ).toEqual({
      ok: true,
      upstreamUrl: "https://cc.example.com/api/llm-proxy/v1/messages?beta=true",
    });

    // Rejects any other method, path, query, or target URL
    for (const bad of [
      ["GET", "/llm-proxy/v1/messages"],
      ["HEAD", "/api/hello"],
      ["POST", "/llm-proxy/v1/messages/count_tokens"],
      ["POST", "/v1/messages/count_tokens"],
      ["POST", "https://api.anthropic.com/v1/messages"],
      ["POST", "//evil.example/llm-proxy/v1/messages"],
      ["POST", "/llm-proxy/../admin"],
      ["POST", "/worker-api/v1/runs"],
    ] as const) {
      expect(resolveUpstreamProxyRequestUrl("https://cc.example.com/llm-proxy", bad[0], bad[1])).toMatchObject({
        ok: false,
        status: 404,
      });
    }
    for (const badQuery of ["", "beta=false", "beta=true&x=1", "url=https://evil.example"]) {
      expect(
        resolveUpstreamProxyRequestUrl(
          "https://cc.example.com/llm-proxy",
          "POST",
          `/llm-proxy/v1/messages?${badQuery}`,
        ),
      ).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("forwards allowlisted POST /llm-proxy/v1/messages?beta=true to configured proxyBaseUrl, refuses other targets, and cleans up on close", async () => {
    const fetchCalls: Array<{ url: string; method: string; headers: Record<string, string>; body: string; redirect?: string }> = [];
    const baseDir = process.platform === "win32" ? "/run/user/1001/sdk-relay" : fs.mkdtempSync(path.join(os.tmpdir(), "sdk-r-"));
    if (process.platform !== "win32") tempDirs.push(baseDir);

    const forwarder = await startSdkAgentRelayForwarder({
      runId: RUN_ID,
      socketDir: baseDir,
      proxyBaseUrl: "https://cc.example.com/api/llm-proxy",
      fetchImpl: (async (url, init) => {
        fetchCalls.push({
          url: String(url),
          method: init?.method ?? "GET",
          headers: (init?.headers as Record<string, string>) ?? {},
          body: init?.body ? Buffer.from(init.body as Uint8Array).toString("utf8") : "",
          redirect: init?.redirect,
        });
        return new Response('{"id":"msg_1","type":"message"}', {
          status: 200,
          headers: { "content-type": "application/json", "request-id": "req_123" },
        });
      }) as typeof fetch,
    });

    try {
      const okRes = await httpOverSocket(forwarder.listenTarget, {
        method: "POST",
        path: "/llm-proxy/v1/messages?beta=true",
        headers: {
          "content-type": "application/json",
          "x-api-key": "r".repeat(43),
          "anthropic-version": "2023-06-01",
          "x-evil-header": "drop-me",
        },
        body: '{"model":"claude-sonnet-4-5-20250929"}',
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers["request-id"]).toBe("req_123");
      expect(JSON.parse(okRes.body)).toEqual({ id: "msg_1", type: "message" });
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]).toMatchObject({
        url: "https://cc.example.com/api/llm-proxy/v1/messages?beta=true",
        method: "POST",
        redirect: "error",
        body: '{"model":"claude-sonnet-4-5-20250929"}',
      });
      expect(fetchCalls[0]!.headers["x-evil-header"]).toBeUndefined();
      expect(fetchCalls[0]!.headers["x-api-key"]).toBe("r".repeat(43));

      // Disallowed path and query never trigger upstream fetch
      const countRes = await httpOverSocket(forwarder.listenTarget, {
        method: "POST",
        path: "/llm-proxy/v1/messages/count_tokens",
        body: "{}",
      });
      expect(countRes.status).toBe(404);

      const queryRes = await httpOverSocket(forwarder.listenTarget, {
        method: "POST",
        path: "/llm-proxy/v1/messages?redirect=http://169.254.169.254",
        body: "{}",
      });
      expect(queryRes.status).toBe(400);

      const metaRes = await httpOverSocket(forwarder.listenTarget, {
        method: "GET",
        path: "/latest/meta-data/",
      });
      expect(metaRes.status).toBe(404);
      expect(fetchCalls).toHaveLength(1);

      if (process.platform !== "win32") {
        expect(fs.statSync(baseDir).mode & 0o777).toBe(0o700);
        expect(fs.statSync(forwarder.hostSocketPath).mode & 0o777).toBe(0o666);
      }
    } finally {
      await forwarder.close();
      await forwarder.close(); // idempotent
    }

    if (process.platform !== "win32") {
      expect(fs.existsSync(forwarder.hostSocketPath)).toBe(false);
      expect(fs.existsSync(forwarder.hostSocketDir)).toBe(false);
    }
  });

  it("refuses socket paths exceeding Linux sun_path 107-byte limit", async () => {
    const longDir = `/${"a".repeat(95)}`;
    await expect(
      startSdkAgentRelayForwarder({
        runId: RUN_ID,
        socketDir: longDir,
        proxyBaseUrl: "https://cc.example.com/llm-proxy",
      }),
    ).rejects.toThrow(/sun_path/);
  });

  it("relays end-to-end from in-container loopback server over UDS to configured proxyBaseUrl and blocks other paths", async () => {
    const entrypointUrl = pathToFileURL(
      path.resolve(__dirname, "../../../../../deploy/runner/sdk-relay-entrypoint.mjs"),
    ).href;
    const { createContainerRelayServer, mapRelayTarget, parseRelayPort } = (await import(
      entrypointUrl
    )) as {
      createContainerRelayServer: (socketPath?: string) => http.Server;
      mapRelayTarget: (
        method: string | undefined,
        rawUrl: string | undefined,
      ) => { ok: boolean; status?: number; udsPath?: string };
      parseRelayPort: (baseUrl: string | undefined) => number;
    };
    expect(parseRelayPort("http://127.0.0.1:18080")).toBe(18080);
    expect(() => parseRelayPort("https://cc.example.com")).toThrow(/127\.0\.0\.1/);
    expect(mapRelayTarget("POST", "/v1/messages?beta=true")).toEqual({
      ok: true,
      udsPath: "/llm-proxy/v1/messages?beta=true",
    });
    expect(mapRelayTarget("POST", "/v1/messages/count_tokens")).toMatchObject({ ok: false, status: 404 });

    const baseDir = process.platform === "win32" ? "/run/user/1001/sdk-relay" : fs.mkdtempSync(path.join(os.tmpdir(), "sdk-e2e-"));
    if (process.platform !== "win32") tempDirs.push(baseDir);

    const upstreamCalls: string[] = [];
    const forwarder = await startSdkAgentRelayForwarder({
      runId: RUN_ID,
      socketDir: baseDir,
      proxyBaseUrl: "https://cc.example.com/api/llm-proxy",
      fetchImpl: (async (url) => {
        upstreamCalls.push(String(url));
        return new Response('{"id":"msg_e2e","type":"message"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    const containerServer = createContainerRelayServer(forwarder.listenTarget);
    await new Promise<void>((resolve) => containerServer.listen(0, "127.0.0.1", resolve));
    const addr = containerServer.address() as { port: number };

    try {
      const okRes = await fetch(`http://127.0.0.1:${addr.port}/v1/messages?beta=true`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": "r".repeat(43) },
        body: '{"model":"claude-sonnet-4-5-20250929"}',
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ id: "msg_e2e", type: "message" });

      const blockedRes = await fetch(`http://127.0.0.1:${addr.port}/v1/messages/count_tokens`, {
        method: "POST",
        body: "{}",
      });
      expect(blockedRes.status).toBe(404);
      expect(upstreamCalls).toEqual(["https://cc.example.com/api/llm-proxy/v1/messages?beta=true"]);
    } finally {
      await new Promise<void>((resolve) => containerServer.close(() => resolve()));
      await forwarder.close();
    }
  });
});
