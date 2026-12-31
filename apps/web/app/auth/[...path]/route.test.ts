import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { securityHeaders } from "../../../lib/security-headers";
import { DELETE, GET, PATCH, POST, PUT } from "./route";

function expectAllSecurityHeaders(res: Response): void {
  for (const h of securityHeaders) {
    expect(res.headers.get(h.key)).toBe(h.value);
  }
}

describe("Auth proxy route handler (/auth/[...path])", () => {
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

  it("keeps the /auth prefix when forwarding to upstream API", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ githubUserId: 900000001 }), {
        status: 200,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      }),
    );

    const req = new NextRequest("https://cc.example.com/auth/me", {
      headers: { cookie: "__Host-cc_session=sess-val-01" },
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["me"] }) });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ githubUserId: 900000001 });
    expectAllSecurityHeaders(res);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(targetUrl)).toBe("http://127.0.0.1:3001/auth/me");
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
  });

  it("forwards upstream X-Request-Id response header to browser and drops client X-Request-Id", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ githubUserId: 900000001 }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-request-id": "srv-auth-req-123",
        },
      }),
    );

    const req = new NextRequest("https://cc.example.com/auth/me", {
      headers: {
        cookie: "__Host-cc_session=sess-val-01",
        "x-request-id": "client-spoof-auth-id",
      },
    });
    const res = await GET(req, { params: Promise.resolve({ path: ["me"] }) });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("srv-auth-req-123");
    const [, init] = fetchSpy.mock.calls[0]!;
    expect(new Headers(init?.headers).get("x-request-id")).toBeNull();
  });

  it("returns 502 JSON with security headers when upstream API is down, without leaking internal URL", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error("connect ECONNREFUSED 127.0.0.1:3001"),
    );

    const req = new NextRequest("https://cc.example.com/auth/me");
    const res = await GET(req, { params: Promise.resolve({ path: ["me"] }) });

    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "upstream_unavailable" });
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain("3001");
    expectAllSecurityHeaders(res);
  });

  it("returns 504 JSON with security headers when upstream API times out", async () => {
    const timeoutErr = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(timeoutErr);

    const req = new NextRequest("https://cc.example.com/auth/me");
    const res = await GET(req, { params: Promise.resolve({ path: ["me"] }) });

    expect(res.status).toBe(504);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "upstream_timeout" });
    expectAllSecurityHeaders(res);
  });

  it("preserves 302 Location to GitHub OAuth and state Set-Cookie on github/login without following redirect", async () => {
    const authorizeUrl =
      "https://github.com/login/oauth/authorize?client_id=test-client&state=state-val-01";
    const stateCookie =
      "__Host-cc_oauth_state=state-val-01; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600";

    const upstreamHeaders = new Headers({
      location: authorizeUrl,
      "cache-control": "no-store",
    });
    upstreamHeaders.append("set-cookie", stateCookie);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: upstreamHeaders }),
    );

    const req = new NextRequest("https://cc.example.com/auth/github/login");
    const res = await GET(req, { params: Promise.resolve({ path: ["github", "login"] }) });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(authorizeUrl);
    expect(res.headers.getSetCookie()).toEqual([stateCookie]);
    expectAllSecurityHeaders(res);

    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(targetUrl)).toBe("http://127.0.0.1:3001/auth/github/login");
    expect(init?.redirect).toBe("manual");
  });

  it("forwards query params (?code=...&state=...) verbatim and preserves multiple Set-Cookie attributes on github/callback", async () => {
    const clearStateCookie =
      "__Host-cc_oauth_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
    const sessionCookie =
      "__Host-cc_session=sess-val-01; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600";

    const upstreamHeaders = new Headers({
      location: "/",
      "cache-control": "no-store",
    });
    upstreamHeaders.append("set-cookie", clearStateCookie);
    upstreamHeaders.append("set-cookie", sessionCookie);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 302, headers: upstreamHeaders }),
    );

    const req = new NextRequest(
      "https://cc.example.com/auth/github/callback?code=test-code-01&state=state-val-01",
      { headers: { cookie: "__Host-cc_oauth_state=state-val-01" } },
    );
    const res = await GET(req, { params: Promise.resolve({ path: ["github", "callback"] }) });

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const cookies = res.headers.getSetCookie();
    expect(cookies).toEqual([clearStateCookie, sessionCookie]);
    for (const c of cookies) {
      expect(c).toContain("HttpOnly");
      expect(c).toContain("Secure");
      expect(c).toContain("SameSite=Lax");
    }
    expectAllSecurityHeaders(res);

    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(targetUrl)).toBe(
      "http://127.0.0.1:3001/auth/github/callback?code=test-code-01&state=state-val-01",
    );
    const sent = new Headers(init?.headers);
    expect(sent.get("cookie")).toBe("__Host-cc_oauth_state=state-val-01");
  });

  it("rejects path traversal, double slashes, and schemes with 400 without calling upstream", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const badPaths: string[][] = [
      [],
      [".."],
      ["github", "..", "me"],
      ["%2e%2e", "me"],
      ["github//login"],
      ["http://evil.example.com"],
      ["https://169.254.169.254/latest"],
    ];

    for (const segments of badPaths) {
      const req = new NextRequest("https://cc.example.com/auth/bad");
      const res = await GET(req, { params: Promise.resolve({ path: segments }) });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_path" });
      expectAllSecurityHeaders(res);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards cookie, origin, and x-csrf-token on POST logout", async () => {
    const clearSessionCookie =
      "__Host-cc_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
    const upstreamHeaders = new Headers({ location: "/login" });
    upstreamHeaders.append("set-cookie", clearSessionCookie);

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 303, headers: upstreamHeaders }),
    );

    const req = new NextRequest("https://cc.example.com/auth/logout", {
      method: "POST",
      headers: {
        cookie: "__Host-cc_session=sess-val-01",
        origin: "https://cc.example.com",
        "x-csrf-token": "csrf-val-01",
        "x-internal-secret": "should-not-pass",
      },
    });

    const res = await POST(req, { params: Promise.resolve({ path: ["logout"] }) });

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login");
    expect(res.headers.getSetCookie()).toEqual([clearSessionCookie]);
    expectAllSecurityHeaders(res);

    const [targetUrl, init] = fetchSpy.mock.calls[0]!;
    expect(String(targetUrl)).toBe("http://127.0.0.1:3001/auth/logout");
    expect(init?.method).toBe("POST");
    const sent = new Headers(init?.headers);
    expect(sent.get("cookie")).toBe("__Host-cc_session=sess-val-01");
    expect(sent.get("origin")).toBe("https://cc.example.com");
    expect(sent.get("x-csrf-token")).toBe("csrf-val-01");
    expect(sent.get("x-internal-secret")).toBeNull();
  });

  it.each([
    ["PUT", PUT],
    ["PATCH", PATCH],
    ["DELETE", DELETE],
  ] as const)("forwards %s method with security headers", async (method, handler) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const req = new NextRequest("https://cc.example.com/auth/active-org", {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgSlug: "org-test-a" }),
    });
    const res = await handler(req, { params: Promise.resolve({ path: ["active-org"] }) });

    expect(res.status).toBe(200);
    expectAllSecurityHeaders(res);
    expect(fetchSpy.mock.calls[0]?.[1]?.method).toBe(method);
  });
});
