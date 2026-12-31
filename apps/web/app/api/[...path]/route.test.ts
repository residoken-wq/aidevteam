import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { securityHeaders } from "../../../lib/security-headers";
import { DELETE, GET, MAX_PROXY_BODY_BYTES, PATCH, POST, PUT } from "./route";

function expectAllSecurityHeaders(res: Response): void {
  for (const h of securityHeaders) {
    expect(res.headers.get(h.key)).toBe(h.value);
  }
}

describe("API proxy route handler (/api/[...path])", () => {
  const originalEnv = process.env.API_INTERNAL_URL;

  beforeEach(() => {
    process.env.API_INTERNAL_URL = "http://127.0.0.1:3001";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalEnv === undefined) {
      delete process.env.API_INTERNAL_URL;
    } else {
      process.env.API_INTERNAL_URL = originalEnv;
    }
  });

  it("forwards GET method and query string with security headers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      }),
    );

    const req = new NextRequest("https://cc.example.com/api/projects/demo/tasks?limit=10&offset=20");
    const res = await GET(req, { params: Promise.resolve({ path: ["projects", "demo", "tasks"] }) });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expectAllSecurityHeaders(res);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(targetUrl)).toBe("http://127.0.0.1:3001/projects/demo/tasks?limit=10&offset=20");
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
    expect(init?.body).toBeUndefined();
  });

  it.each([
    ["POST", POST],
    ["PUT", PUT],
    ["PATCH", PATCH],
    ["DELETE", DELETE],
  ] as const)("forwards %s method and request body verbatim", async (method, handler) => {
    const payload = JSON.stringify({ title: "Fix proxy" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ method }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const req = new NextRequest("https://cc.example.com/api/tasks", {
      method,
      headers: { "content-type": "application/json" },
      body: payload,
    });
    const res = await handler(req, { params: Promise.resolve({ path: ["tasks"] }) });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ method });
    expectAllSecurityHeaders(res);

    const [, init] = fetchSpy.mock.calls[0]!;
    expect(init?.method).toBe(method);
    expect(Buffer.from(init?.body as Uint8Array).toString("utf8")).toBe(payload);
  });

  it("forwards only allowlisted headers and strips unknown headers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("ok", { status: 200 }),
    );

    const req = new NextRequest("https://cc.example.com/api/runs", {
      method: "POST",
      headers: {
        cookie: "__Host-cc_session=abc",
        "content-type": "application/json",
        accept: "application/json",
        origin: "https://cc.example.com",
        "x-csrf-token": "tok-1",
        authorization: "Bearer embed-tok",
        "idempotency-key": "idem-123",
        "x-request-id": "req-456",
        "user-agent": "Vitest/1.0",
        "x-forwarded-for": "203.0.113.5",
        "x-real-ip": "203.0.113.5",
        "x-internal-secret": "should-not-pass",
        "x-forwarded-host": "evil.example.net",
      },
      body: "{}",
    });

    await POST(req, { params: Promise.resolve({ path: ["runs"] }) });

    const [, init] = fetchSpy.mock.calls[0]!;
    const sent = new Headers(init?.headers);
    expect(sent.get("cookie")).toBe("__Host-cc_session=abc");
    expect(sent.get("content-type")).toBe("application/json");
    expect(sent.get("accept")).toBe("application/json");
    expect(sent.get("origin")).toBe("https://cc.example.com");
    expect(sent.get("x-csrf-token")).toBe("tok-1");
    expect(sent.get("authorization")).toBe("Bearer embed-tok");
    expect(sent.get("idempotency-key")).toBe("idem-123");
    expect(sent.get("x-request-id")).toBeNull();
    expect(sent.get("user-agent")).toBe("Vitest/1.0");
    expect(sent.get("x-forwarded-for")).toBe("203.0.113.5");
    expect(sent.get("x-real-ip")).toBe("203.0.113.5");
    expect(sent.get("x-internal-secret")).toBeNull();
    expect(sent.get("x-forwarded-host")).toBeNull();
  });

  it("forwards upstream X-Request-Id response header to browser on 200 and error responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-request-id": "srv-api-req-789",
        },
      }),
    );

    const req = new NextRequest("https://cc.example.com/api/projects");
    const res = await GET(req, { params: Promise.resolve({ path: ["projects"] }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("srv-api-req-789");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ statusCode: 404, message: "not_found" }), {
        status: 404,
        headers: {
          "content-type": "application/json",
          "x-request-id": "srv-api-req-404",
        },
      }),
    );
    const errRes = await GET(new NextRequest("https://cc.example.com/api/missing"), {
      params: Promise.resolve({ path: ["missing"] }),
    });
    expect(errRes.status).toBe(404);
    expect(errRes.headers.get("x-request-id")).toBe("srv-api-req-404");
  });

  it("preserves multiple set-cookie headers, location, and 204 null body", async () => {
    const upstreamHeaders = new Headers({
      location: "/login?next=%2F",
    });
    upstreamHeaders.append("set-cookie", "a=1; Path=/; HttpOnly");
    upstreamHeaders.append("set-cookie", "b=2; Path=/; Secure");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: upstreamHeaders }),
    );

    const req = new NextRequest("https://cc.example.com/api/redirect");
    const res = await GET(req, { params: Promise.resolve({ path: ["redirect"] }) });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?next=%2F");
    expect(res.headers.getSetCookie()).toEqual([
      "a=1; Path=/; HttpOnly",
      "b=2; Path=/; Secure",
    ]);
    expectAllSecurityHeaders(res);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 204 }));
    const res204 = await DELETE(
      new NextRequest("https://cc.example.com/api/items/1", { method: "DELETE" }),
      { params: Promise.resolve({ path: ["items", "1"] }) },
    );
    expect(res204.status).toBe(204);
    expectAllSecurityHeaders(res204);
  });

  it("returns 502 upstream_unavailable with security headers when fetch throws, without leaking internal URL", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error("connect ECONNREFUSED 127.0.0.1:3001"),
    );

    const req = new NextRequest("https://cc.example.com/api/health");
    const res = await GET(req, { params: Promise.resolve({ path: ["health"] }) });

    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "upstream_unavailable" });
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain("3001");
    expectAllSecurityHeaders(res);
  });

  it("rejects path traversal, double slashes, and absolute URLs without calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const badPaths: string[][] = [
      [],
      [".."],
      ["projects", "..", "secret"],
      ["%2e%2e", "secret"],
      ["a//b"],
      ["http://evil.example.com"],
      ["https://169.254.169.254/latest"],
    ];

    for (const segments of badPaths) {
      const req = new NextRequest("https://cc.example.com/api/bad");
      const res = await GET(req, { params: Promise.resolve({ path: segments }) });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_path" });
      expectAllSecurityHeaders(res);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects bodies exceeding MAX_PROXY_BODY_BYTES with 413 and security headers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const oversized = "x".repeat(MAX_PROXY_BODY_BYTES + 1);
    const req = new NextRequest("https://cc.example.com/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: oversized,
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["tasks"] }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "payload_too_large" });
    expectAllSecurityHeaders(res);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
