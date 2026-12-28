import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import type { Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonOnlyContentTypeMiddleware } from "../../src/json-content-type";
import { createLlmProxyMiddleware } from "../../src/llm-proxy/llm-proxy";
import { testConfig } from "../helpers";

/**
 * P10-02E: Unit-level regression & abuse tests for /llm-proxy and F-05 Content-Type gate.
 * Covers real 15-minute upstream timeout timer (fake timers), redirect fail-closed, >32 MiB upstream
 * response rejection, and secret-free internal error logging. Fake values constructed at runtime only.
 */

const MODEL = "claude-opus-5-5";
const ORG_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const CLAIM_TOKEN = "33333333-3333-4333-8333-333333333333";
const USAGE_ID = "44444444-4444-4444-8444-444444444444";
const RUN_TOKEN = "A".repeat(43);
const RUN_TOKEN_SHA = createHash("sha256").update(RUN_TOKEN).digest("hex");
const makeFakeKey = (tag: string) => ["sk-test", "FAKE", tag, "000001"].join("-");

interface MockReq extends EventEmitter {
  method: string;
  path: string;
  originalUrl: string;
  headers: Record<string, string | string[] | undefined>;
  resumed: boolean;
  resume: () => MockReq;
  destroy: () => MockReq;
}

interface MockRes extends EventEmitter {
  statusCode: number;
  headersSent: boolean;
  writableFinished: boolean;
  destroyed: boolean;
  headers: Record<string, string>;
  bodyChunks: Buffer[];
  status: (code: number) => MockRes;
  setHeader: (name: string, value: string) => MockRes;
  json: (payload: unknown) => MockRes;
  end: (chunk?: Buffer | string) => MockRes;
  write: (chunk: Buffer | Uint8Array | string) => boolean;
  flushHeaders: () => void;
  destroy: () => MockRes;
}

function createMockReq(opts: {
  method?: string;
  originalUrl?: string;
  headers?: Record<string, string | string[] | undefined>;
}): MockReq {
  const req = new EventEmitter() as MockReq;
  req.method = opts.method ?? "POST";
  req.originalUrl = opts.originalUrl ?? "/llm-proxy/v1/messages";
  req.path = req.originalUrl.split("?")[0]!;
  req.headers = Object.fromEntries(
    Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  req.resumed = false;
  req.resume = () => {
    req.resumed = true;
    return req;
  };
  req.destroy = () => req;
  return req;
}

function createMockRes(): { res: MockRes; done: Promise<void>; jsonBody: () => unknown } {
  const res = new EventEmitter() as MockRes;
  res.statusCode = 200;
  res.headersSent = false;
  res.writableFinished = false;
  res.destroyed = false;
  res.headers = {};
  res.bodyChunks = [];
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.setHeader = (name: string, value: string) => {
    res.headers[name.toLowerCase()] = value;
    return res;
  };
  res.json = (payload: unknown) => {
    res.headers["content-type"] = "application/json";
    res.bodyChunks.push(Buffer.from(JSON.stringify(payload), "utf8"));
    res.headersSent = true;
    res.writableFinished = true;
    resolveDone();
    return res;
  };
  res.write = (chunk: Buffer | Uint8Array | string) => {
    res.headersSent = true;
    res.bodyChunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    return true;
  };
  res.flushHeaders = () => {
    res.headersSent = true;
  };
  res.end = (chunk?: Buffer | string) => {
    if (chunk !== undefined) {
      res.bodyChunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    }
    res.headersSent = true;
    res.writableFinished = true;
    resolveDone();
    return res;
  };
  res.destroy = () => {
    res.destroyed = true;
    resolveDone();
    return res;
  };

  return {
    res,
    done,
    jsonBody: () => JSON.parse(Buffer.concat(res.bodyChunks).toString("utf8")),
  };
}

function sendJsonBody(req: MockReq, bodyObj: unknown): void {
  const buf = Buffer.from(JSON.stringify(bodyObj), "utf8");
  const emitBody = () => {
    Promise.resolve().then(() => {
      req.emit("data", buf);
      req.emit("end");
    });
  };
  if (req.listenerCount("end") > 0) {
    emitBody();
    return;
  }
  const origOn = req.on.bind(req);
  let sent = false;
  req.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
    const out = origOn(event, listener);
    if (!sent && event === "end") {
      sent = true;
      emitBody();
    }
    return out;
  }) as MockReq["on"];
}

function createMockPool(options: { failOnAuth?: boolean } = {}) {
  const usageUpdates: Array<{ sql: string; params: unknown[] }> = [];
  const auditInserts: Array<{ sql: string; params: unknown[] }> = [];

  const runQuery = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM run_llm_tokens")) {
      if (options.failOnAuth) {
        throw new Error(`db failure exposing secret ${makeFakeKey("authdb")} and token ${RUN_TOKEN}`);
      }
      return {
        rows: [
          {
            token_sha256: RUN_TOKEN_SHA,
            run_id: RUN_ID,
            org_id: ORG_ID,
            claim_token: CLAIM_TOKEN,
            provider_account_id: null,
          },
        ],
      };
    }
    if (sql.includes("FROM orgs WHERE id = $1")) {
      return {
        rows: [
          {
            slug: "org-test-a",
            sdk_agent_enabled: true,
            sdk_agent_run_budget_usd_micros: "1000000",
            timezone: "Asia/Ho_Chi_Minh",
          },
        ],
      };
    }
    if (sql.includes("FROM org_budgets")) {
      return { rows: [] };
    }
    if (sql.includes("FROM provider_usage")) {
      return { rows: [{ spent: "0" }] };
    }
    if (sql.includes("INSERT INTO provider_usage")) {
      return { rows: [{ id: USAGE_ID }] };
    }
    if (sql.includes("UPDATE provider_usage")) {
      usageUpdates.push({ sql, params });
      return { rows: [] };
    }
    if (sql.includes("INSERT INTO audit_events")) {
      auditInserts.push({ sql, params });
      return { rows: [] };
    }
    return { rows: [] };
  };

  const client = {
    query: vi.fn(runQuery),
    release: vi.fn(),
  };

  const pool = {
    query: vi.fn(runQuery),
    connect: vi.fn(async () => client),
  } as unknown as Pool;

  return { pool, usageUpdates, auditInserts };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("P10-02E unit: F-05 jsonOnlyContentTypeMiddleware on /llm-proxy/v1/messages", () => {
  it.each([
    ["text/plain", { "content-type": "text/plain", "content-length": "10" }],
    ["application/x-www-form-urlencoded", { "content-type": "application/x-www-form-urlencoded", "content-length": "10" }],
    ["multipart/form-data", { "content-type": "multipart/form-data; boundary=xyz", "content-length": "25" }],
    ["missing content-type with body", { "content-length": "10" }],
    ["chunked transfer-encoding without json", { "content-type": "text/plain", "transfer-encoding": "chunked" }],
    ["array content-type header", { "content-type": ["application/json", "text/plain"], "content-length": "10" }],
  ])("rejects %s with 415 before calling next()", (_label, headers) => {
    const req = createMockReq({ method: "POST", originalUrl: "/llm-proxy/v1/messages", headers });
    const { res, jsonBody } = createMockRes();
    const next = vi.fn();

    jsonOnlyContentTypeMiddleware(req as unknown as Request, res as unknown as Response, next);

    expect(next).not.toHaveBeenCalled();
    expect(req.resumed).toBe(true);
    expect(res.statusCode).toBe(415);
    expect(jsonBody()).toEqual({ statusCode: 415, message: "unsupported_media_type" });
  });

  it.each([
    ["application/json", { "content-type": "application/json", "content-length": "2" }],
    ["application/json; charset=utf-8", { "content-type": "application/json; charset=utf-8", "content-length": "2" }],
    ["Application/JSON", { "content-type": "Application/JSON", "content-length": "2" }],
    ["bodyless non-json (content-length: 0)", { "content-type": "text/plain", "content-length": "0" }],
  ])("passes %s through to next()", (_label, headers) => {
    const req = createMockReq({ method: "POST", originalUrl: "/llm-proxy/v1/messages", headers });
    const { res } = createMockRes();
    const next = vi.fn();

    jsonOnlyContentTypeMiddleware(req as unknown as Request, res as unknown as Response, next);

    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("P10-02E unit: /llm-proxy upstream fail-closed, timeout, and secret-free error logs", () => {
  const makeSdkConfig = () =>
    testConfig({
      claudeManager: { enabled: true, apiKey: makeFakeKey("cfg"), monthlyBudgetUsd: 100 },
      defaultBudgetOrg: "org-test-a",
      sdkAgent: {
        enabled: true,
        modelAllowlist: [MODEL],
        maxTokensCeiling: 32_000,
        upstreamUrl: "https://api.anthropic.com",
        maxBodyBytes: 256 * 1024,
      },
    });

  it("aborts hanging upstream at UPSTREAM_TIMEOUT_MS (15m), marks usage failed, and returns 502", async () => {
    vi.useFakeTimers();
    const { pool, usageUpdates } = createMockPool();
    let capturedSignal: AbortSignal | undefined;

    const fetchImpl: typeof fetch = (_input, init) => {
      capturedSignal = init?.signal as AbortSignal | undefined;
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted", "AbortError"));
        });
      });
    };

    const middleware = createLlmProxyMiddleware({
      pool,
      config: makeSdkConfig(),
      runQueue: { complete: vi.fn() },
      fetchImpl,
    });

    const req = createMockReq({
      method: "POST",
      originalUrl: "/llm-proxy/v1/messages",
      headers: { "content-type": "application/json", "x-api-key": RUN_TOKEN },
    });
    const { res, done, jsonBody } = createMockRes();

    middleware(req as unknown as Request, res as unknown as Response, vi.fn());
    sendJsonBody(req, { model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] });

    // Let async auth + budget reservation + fetch setup run up to the hanging fetch.
    await vi.advanceTimersByTimeAsync(0);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    // Advance to the exact 15-minute upstream timeout ceiling.
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await done;

    expect(capturedSignal?.aborted).toBe(true);
    expect(res.statusCode).toBe(502);
    expect(jsonBody()).toEqual({ type: "error", error: { type: "api_error", message: "upstream_unavailable" } });
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.sql).toContain("status = 'failed'");
  });

  it("sets redirect: 'error' on upstream fetch and fails closed on redirect error", async () => {
    const { pool, usageUpdates } = createMockPool();
    let capturedRedirect: RequestInit["redirect"];
    const fetchSpy = vi.fn<typeof fetch>(async (_input, init) => {
      capturedRedirect = init?.redirect;
      throw new TypeError("unexpected redirect");
    });

    const middleware = createLlmProxyMiddleware({
      pool,
      config: makeSdkConfig(),
      runQueue: { complete: vi.fn() },
      fetchImpl: fetchSpy,
    });

    const req = createMockReq({
      method: "POST",
      originalUrl: "/llm-proxy/v1/messages",
      headers: { "content-type": "application/json", "x-api-key": RUN_TOKEN },
    });
    const { res, done, jsonBody } = createMockRes();

    middleware(req as unknown as Request, res as unknown as Response, vi.fn());
    sendJsonBody(req, { model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
    await done;

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(capturedRedirect).toBe("error");
    expect(res.statusCode).toBe(502);
    expect(jsonBody()).toEqual({ type: "error", error: { type: "api_error", message: "upstream_unavailable" } });
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.sql).toContain("status = 'failed'");
  });

  it("fails closed with 502 upstream_response_too_large when upstream JSON exceeds 32 MiB", async () => {
    const { pool, usageUpdates } = createMockPool();
    const chunk = new Uint8Array(1024 * 1024); // 1 MiB
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      let emitted = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (emitted <= 32) {
            emitted += 1;
            controller.enqueue(chunk); // 33 MiB total > 32 MiB
          } else {
            controller.close();
          }
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    });

    const middleware = createLlmProxyMiddleware({
      pool,
      config: makeSdkConfig(),
      runQueue: { complete: vi.fn() },
      fetchImpl: fetchSpy,
    });

    const req = createMockReq({
      method: "POST",
      originalUrl: "/llm-proxy/v1/messages",
      headers: { "content-type": "application/json", "x-api-key": RUN_TOKEN },
    });
    const { res, done, jsonBody } = createMockRes();

    middleware(req as unknown as Request, res as unknown as Response, vi.fn());
    sendJsonBody(req, { model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
    await done;

    expect(res.statusCode).toBe(502);
    expect(jsonBody()).toEqual({ type: "error", error: { type: "api_error", message: "upstream_response_too_large" } });
    expect(usageUpdates).toHaveLength(1);
    expect(usageUpdates[0]!.sql).toContain("status = 'failed'");
  });

  it("never logs error message/secrets on unexpected internal exception", async () => {
    const { pool } = createMockPool({ failOnAuth: true });
    const logged: string[] = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((msg: unknown) => {
      logged.push(String(msg));
    });

    const middleware = createLlmProxyMiddleware({
      pool,
      config: makeSdkConfig(),
      runQueue: { complete: vi.fn() },
      fetchImpl: vi.fn<typeof fetch>(),
    });

    const req = createMockReq({
      method: "POST",
      originalUrl: "/llm-proxy/v1/messages",
      headers: { "content-type": "application/json", "x-api-key": RUN_TOKEN },
    });
    const { res, done, jsonBody } = createMockRes();

    middleware(req as unknown as Request, res as unknown as Response, vi.fn());
    await done;

    expect(res.statusCode).toBe(500);
    expect(jsonBody()).toEqual({ type: "error", error: { type: "api_error", message: "internal_error" } });
    expect(logged).toEqual(["llm proxy request failed: Error"]);
    expect(logged.join("\n")).not.toContain(makeFakeKey("authdb"));
    expect(logged.join("\n")).not.toContain(RUN_TOKEN);
  });
});
