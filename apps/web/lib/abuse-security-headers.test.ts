import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { proxy } from "../proxy";
import { NON_EMBED_HEADERS_SOURCE, buildEmbedCsp, embedBaseSecurityHeaders, securityHeaders } from "./security-headers";

const require = createRequire(import.meta.url);
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp") as {
  pathToRegexp: (pattern: string) => RegExp;
};

describe("Web security headers & CSP abuse tests (P10-01A Group 6/7)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("disables X-Powered-By and applies full securityHeaders + CSP to non-embed pages and error paths", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    const rules = await nextConfig.headers!();
    const nonEmbedRule = rules.find((r) => r.source === NON_EMBED_HEADERS_SOURCE);
    expect(nonEmbedRule).toBeDefined();
    expect(nonEmbedRule!.headers).toEqual(securityHeaders);

    const headerMap = new Map(nonEmbedRule!.headers.map((h) => [h.key.toLowerCase(), h.value]));
    expect(headerMap.get("x-content-type-options")).toBe("nosniff");
    expect(headerMap.get("x-frame-options")).toBe("DENY");
    expect(headerMap.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(headerMap.get("permissions-policy")).toContain("camera=()");
    expect(headerMap.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const nonEmbedRe = pathToRegexp(NON_EMBED_HEADERS_SOURCE);
    for (const errOrPagePath of ["/login", "/404", "/500", "/does-not-exist", "/projects/../../etc/passwd"]) {
      expect(nonEmbedRe.test(errOrPagePath), `${errOrPagePath} must match non-embed securityHeaders`).toBe(true);
    }
  });

  it("strips spoofed internal embed/nonce headers on non-embed routes in proxy()", async () => {
    const req = new NextRequest("https://cc.example.com/login", {
      headers: {
        "x-embed-route": "1",
        "x-embed-allowed-origins": '["https://evil.example.net"]',
        "x-nonce": "attacker-nonce-123456",
      },
    });
    const res = await proxy(req);
    expect(res.headers.get("x-middleware-request-x-embed-route")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-embed-allowed-origins")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-nonce")).toBeNull();
  });

  it("returns 404 with security headers, Cache-Control: no-store, and frame-ancestors 'none' for /embed/* abuse and upstream 500", async () => {
    // 1. Subpath and double-encoded traversal under /embed/*
    for (const badPath of ["/embed/subpath", "/embed/%252e%252e/etc/passwd"]) {
      const subRes = await proxy(new NextRequest(`https://cc.example.com${badPath}`));
      expect(subRes.status).toBe(404);
      expect(subRes.headers.get("cache-control")).toBe("no-store");
      expect(subRes.headers.get("x-powered-by")).toBeNull();
      expect(subRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      for (const h of embedBaseSecurityHeaders) {
        expect(subRes.headers.get(h.key)).toBe(h.value);
      }
    }

    // 2. Malicious publishable_key_id
    const badKeyRes = await proxy(
      new NextRequest("https://cc.example.com/embed?publishable_key_id=' OR '1'='1"),
    );
    expect(badKeyRes.status).toBe(404);
    expect(badKeyRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    // 3. Upstream frame-policy API fails with 500 -> proxy fails closed to 404 with strict CSP
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("error", { status: 500 }));
    const errRes = await proxy(
      new NextRequest("https://cc.example.com/embed?publishable_key_id=pk_1234567890abcdef"),
    );
    expect(errRes.status).toBe(404);
    expect(errRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(errRes.headers.get("cache-control")).toBe("no-store");
  });

  it("blocks CSP header/directive injection via origins or nonce in buildEmbedCsp", () => {
    const maliciousOrigins = [
      "https://ok.example.com\r\nX-Injected: 1",
      "https://ok.example.com; script-src 'unsafe-inline'",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "https://ok.example.com\u0000",
      "*",
    ];
    const cspFromOrigins = buildEmbedCsp(maliciousOrigins, "bad;nonce 'unsafe-inline'");
    expect(cspFromOrigins).toContain("frame-ancestors 'none'");
    expect(cspFromOrigins).toContain("script-src 'self'");
    expect(cspFromOrigins).not.toContain("unsafe-inline");
    expect(cspFromOrigins).not.toContain("X-Injected");
    expect(cspFromOrigins).not.toContain("*");
  });
});
