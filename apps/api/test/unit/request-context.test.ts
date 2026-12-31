import { stripVTControlCharacters } from "node:util";
import { Controller, Get, HttpCode, type INestApplication, Logger, Post, Req } from "@nestjs/common";
import { createPool, type Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { writeAudit } from "../../src/audit";
import { createApp } from "../../src/bootstrap";
import { Public } from "../../src/rbac/decorators";
import { currentRequestId, requestContextMiddleware, runWithRequestContext } from "../../src/request-context";
import { testConfig } from "../helpers";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function captureLogs(): { out: () => string; restore: () => void } {
  let buf = "";
  const write = (chunk: unknown) => {
    buf += stripVTControlCharacters(String(chunk));
    return true;
  };
  const a = vi.spyOn(process.stdout, "write").mockImplementation(write as never);
  const b = vi.spyOn(process.stderr, "write").mockImplementation(write as never);
  return { out: () => buf, restore: () => (a.mockRestore(), b.mockRestore()) };
}

describe("requestContextMiddleware & currentRequestId (unit)", () => {
  let cap: ReturnType<typeof captureLogs> | undefined;

  afterEach(() => {
    cap?.restore();
    cap = undefined;
  });

  it("returns undefined outside a request context", () => {
    expect(currentRequestId()).toBeUndefined();
  });

  it("isolates requestId across two concurrent async requests without mixing", async () => {
    const makeReq = (clientHeader?: string) =>
      ({
        method: "GET",
        headers: clientHeader ? { "x-request-id": clientHeader } : {},
        baseUrl: "",
        route: { path: "/concurrent/:id" },
      }) as unknown as Request;

    const makeRes = () => {
      const headers = new Map<string, string>();
      const listeners = new Map<string, Array<() => void>>();
      return {
        statusCode: 200,
        setHeader(k: string, v: string) {
          headers.set(k.toLowerCase(), v);
        },
        getHeader(k: string) {
          return headers.get(k.toLowerCase());
        },
        on(event: string, cb: () => void) {
          const list = listeners.get(event) ?? [];
          list.push(cb);
          listeners.set(event, list);
        },
        emit(event: string) {
          for (const cb of listeners.get(event) ?? []) cb();
        },
      } as unknown as Response & { getHeader(k: string): string | undefined; emit(event: string): void };
    };

    const reqA = makeReq("client-id-A");
    const resA = makeRes();
    const reqB = makeReq("client-id-B");
    const resB = makeRes();

    const seenA: Array<string | undefined> = [];
    const seenB: Array<string | undefined> = [];

    const pA = new Promise<void>((resolve) => {
      requestContextMiddleware(reqA, resA, () => {
        seenA.push(currentRequestId());
        setTimeout(() => {
          seenA.push(currentRequestId());
          resA.emit("finish");
          resolve();
        }, 20);
      });
    });

    const pB = new Promise<void>((resolve) => {
      requestContextMiddleware(reqB, resB, () => {
        seenB.push(currentRequestId());
        setTimeout(() => {
          seenB.push(currentRequestId());
          resB.emit("finish");
          resolve();
        }, 5);
      });
    });

    await Promise.all([pA, pB]);

    const idA = resA.getHeader("x-request-id");
    const idB = resB.getHeader("x-request-id");
    expect(idA).toMatch(UUID_RE);
    expect(idB).toMatch(UUID_RE);
    expect(idA).not.toBe(idB);
    expect(idA).not.toBe("client-id-A");
    expect(idB).not.toBe("client-id-B");
    expect(reqA.headers["x-request-id"]).toBeUndefined();
    expect(reqB.headers["x-request-id"]).toBeUndefined();
    expect(seenA).toEqual([idA, idA]);
    expect(seenB).toEqual([idB, idB]);
    expect(currentRequestId()).toBeUndefined();
  });

  it("writeAudit prefers explicit requestId, falls back to currentRequestId(), and uses null outside request", async () => {
    const queries: Array<{ params: unknown[] }> = [];
    const fakePool = {
      query: async (_sql: string, params: unknown[]) => {
        queries.push({ params });
        return { rows: [] };
      },
    } as unknown as Pool;

    await writeAudit(fakePool, { action: "outside.none" });
    await runWithRequestContext("req-ctx-111", async () => {
      await writeAudit(fakePool, { action: "inside.fallback" });
      await writeAudit(fakePool, { action: "inside.null", requestId: null });
      await writeAudit(fakePool, { action: "inside.explicit", requestId: "caller-222" });
    });
    await writeAudit(fakePool, { action: "outside.after" });

    expect(queries[0]!.params[6]).toBeNull();
    expect(queries[1]!.params[6]).toBe("req-ctx-111");
    expect(queries[2]!.params[6]).toBe("req-ctx-111");
    expect(queries[3]!.params[6]).toBe("caller-222");
    expect(queries[4]!.params[6]).toBeNull();
  });

  it("logs at most once per request, logs aborted on close before finish, and skips health routes", async () => {
    cap = captureLogs();

    const createMockRes = () => {
      const headers = new Map<string, string>();
      const listeners = new Map<string, Array<() => void>>();
      return {
        statusCode: 200,
        setHeader(k: string, v: string) {
          headers.set(k.toLowerCase(), v);
        },
        on(event: string, cb: () => void) {
          const list = listeners.get(event) ?? [];
          list.push(cb);
          listeners.set(event, list);
        },
        emit(event: string) {
          for (const cb of listeners.get(event) ?? []) cb();
        },
      } as unknown as Response & { emit(event: string): void };
    };

    // 1. Aborted request (close before finish, followed by spurious finish)
    const reqAbort = {
      method: "POST",
      headers: {},
      baseUrl: "/projects",
      route: { path: "/:slug/runs" },
      originalUrl: "/projects/secret-proj/runs?token=doNotLeak",
    } as unknown as Request;
    const resAbort = createMockRes();
    requestContextMiddleware(reqAbort, resAbort, () => {});
    resAbort.emit("close");
    resAbort.emit("finish");

    // 2. Normal request (finish followed by close)
    const reqOk = {
      method: "GET",
      headers: {},
      baseUrl: "",
      route: { path: "/projects/:slug" },
      originalUrl: "/projects/real-secret-slug?q=secretQuery",
    } as unknown as Request;
    const resOk = createMockRes();
    requestContextMiddleware(reqOk, resOk, () => {});
    resOk.emit("finish");
    resOk.emit("close");

    // 3. Health route (must not be logged)
    const reqHealth = {
      method: "GET",
      headers: {},
      baseUrl: "",
      route: { path: "/health/live" },
      originalUrl: "/health/live",
    } as unknown as Request;
    const resHealth = createMockRes();
    requestContextMiddleware(reqHealth, resHealth, () => {});
    resHealth.emit("finish");

    const lines = cap
      .out()
      .split(/\r?\n/)
      .filter((l) => l.includes("HttpAccess"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/POST \/projects\/:slug\/runs aborted \d+ms$/);
    expect(lines[1]).toMatch(/GET \/projects\/:slug 200 \d+ms$/);
    expect(cap.out()).not.toContain("secret-proj");
    expect(cap.out()).not.toContain("real-secret-slug");
    expect(cap.out()).not.toContain("doNotLeak");
    expect(cap.out()).not.toContain("secretQuery");
    expect(cap.out()).not.toContain("/health/live");
  });
});

@Public()
@Controller("__request_context_probe")
class RequestContextProbeController {
  private readonly logger = new Logger(RequestContextProbeController.name);

  @Get("ok")
  ok(@Req() req: Request): { requestId: string | undefined; headerSeen: unknown } {
    this.logger.log("probe handler ran");
    return { requestId: currentRequestId(), headerSeen: req.headers["x-request-id"] };
  }

  @Post("json")
  @HttpCode(200)
  json(): { requestId: string | undefined } {
    return { requestId: currentRequestId() };
  }

  @Get("slow-abort")
  slowAbort(@Req() req: Request): Promise<{ ok: boolean }> {
    return new Promise((resolve) => {
      req.on("close", () => resolve({ ok: false }));
    });
  }
}

describe("requestContextMiddleware in createApp (unit)", () => {
  let app: INestApplication;
  let cap: ReturnType<typeof captureLogs> | undefined;

  beforeAll(async () => {
    app = await createApp({
      config: testConfig({
        githubWebhook: {
          enabled: true,
          secret: "test-webhook-secret-at-least-32-chars",
          appId: null,
        },
        workerApi: {
          enabled: true,
          tokenSha256: [],
          leaseMs: 60_000,
          heartbeatMs: 20_000,
          coding: {
            enabled: true,
            publishEnabled: false,
            appId: null,
            installationId: null,
            privateKeyFile: null,
          },
        },
      }),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
      workerRunDeps: null,
      extraControllers: [RequestContextProbeController],
    });
    await app.init();
  });

  afterEach(() => {
    cap?.restore();
    cap = undefined;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("sets server-generated X-Request-Id, ignores client header, and prefixes logs via RedactingLogger", async () => {
    cap = captureLogs();
    const res = await request(app.getHttpServer())
      .get("/__request_context_probe/ok?secretParam=shouldNotAppear")
      .set("X-Request-Id", "client-spoof-id-123")
      .expect(200);

    const reqId = res.headers["x-request-id"];
    expect(reqId).toMatch(UUID_RE);
    expect(reqId).not.toBe("client-spoof-id-123");
    expect(res.body.requestId).toBe(reqId);
    expect(res.body.headerSeen).toBeUndefined();

    const out = cap.out();
    expect(out).toContain(`[req:${reqId}] probe handler ran`);
    expect(out).toContain(`[req:${reqId}] GET /__request_context_probe/ok 200 `);
    expect(out).not.toContain("client-spoof-id-123");
    expect(out).not.toContain("secretParam");
    expect(out).not.toContain("shouldNotAppear");
  });

  it("preserves AsyncLocalStorage context after req.on(data/end) middlewares (webhook & propose-patch) and JSON body parser", async () => {
    cap = captureLogs();
    const rJson = await request(app.getHttpServer())
      .post("/__request_context_probe/json")
      .set("Content-Type", "application/json")
      .send({ hello: "world" })
      .expect(200);
    expect(rJson.headers["x-request-id"]).toMatch(UUID_RE);
    expect(rJson.body.requestId).toBe(rJson.headers["x-request-id"]);

    const rWebhook = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .send('{"zen":"keep-context"}')
      .expect(500);
    expect(rWebhook.headers["x-request-id"]).toMatch(UUID_RE);

    const rPatch = await request(app.getHttpServer())
      .post("/worker-api/v1/runs/00000000-0000-4000-8000-000000000001/propose-patch")
      .set("Content-Type", "application/json")
      .send('{"diff":"abc"}')
      .expect(401);
    expect(rPatch.headers["x-request-id"]).toMatch(UUID_RE);

    const out = cap.out();
    expect(out).toContain(`[req:${rWebhook.headers["x-request-id"]}] POST /webhooks/github 500 `);
    expect(out).toContain(`[req:${rPatch.headers["x-request-id"]}] POST /worker-api/v1/runs/:runId/propose-patch 401 `);
  });

  it("attaches X-Request-Id on 404, 413, 415, and /llm-proxy and omits health routes from access logs", async () => {
    cap = captureLogs();

    const rLive = await request(app.getHttpServer()).get("/health/live").expect(200);
    expect(rLive.headers["x-request-id"]).toMatch(UUID_RE);
    const rReady = await request(app.getHttpServer()).get("/health/ready").expect(503);
    expect(rReady.headers["x-request-id"]).toMatch(UUID_RE);

    const r404 = await request(app.getHttpServer()).get("/nonexistent/12345?leak=1").expect(404);
    expect(r404.headers["x-request-id"]).toMatch(UUID_RE);

    const r415 = await request(app.getHttpServer())
      .post("/projects")
      .set("Content-Type", "text/plain")
      .send("x=1")
      .expect(415);
    expect(r415.headers["x-request-id"]).toMatch(UUID_RE);

    const r413 = await request(app.getHttpServer())
      .post("/projects")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ data: "a".repeat(120 * 1024) }))
      .expect(413);
    expect(r413.headers["x-request-id"]).toMatch(UUID_RE);

    const rLlm = await request(app.getHttpServer())
      .post("/llm-proxy/v1/messages")
      .set("Content-Type", "application/json")
      .send("{}")
      .expect(404);
    expect(rLlm.headers["x-request-id"]).toMatch(UUID_RE);

    const out = cap.out();
    expect(out).not.toContain("/health/live");
    expect(out).not.toContain("/health/ready");
    expect(out).toContain(`[req:${r404.headers["x-request-id"]}] GET unmatched 404 `);
    expect(out).not.toContain("12345");
    expect(out).not.toContain("leak=1");
  });

  it("logs aborted when client closes connection before response finishes", async () => {
    cap = captureLogs();
    const httpServer = app.getHttpServer();
    await new Promise<void>((resolve, reject) => {
      const addr = httpServer.listen(0, "127.0.0.1", () => {
        const port = (addr.address() as { port: number }).port;
        const req = request(`http://127.0.0.1:${port}`)
          .get("/__request_context_probe/slow-abort")
          .timeout({ response: 50 });
        req.end(() => {
          setTimeout(() => {
            httpServer.close(() => resolve());
          }, 50);
        });
      });
      addr.on("error", reject);
    });

    const accessLines = cap
      .out()
      .split(/\r?\n/)
      .filter((l) => l.includes("HttpAccess"));
    expect(accessLines).toHaveLength(1);
    expect(accessLines[0]).toMatch(/\[req:[0-9a-f-]{36}\] GET \/__request_context_probe\/slow-abort aborted \d+ms$/i);
  });
});
