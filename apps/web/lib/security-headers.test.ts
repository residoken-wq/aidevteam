import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import {
  EMBED_HEADERS_SOURCE,
  NON_EMBED_HEADERS_SOURCE,
  buildEmbedCsp,
  embedBaseSecurityHeaders,
  isEmbedPath,
  securityHeaders,
} from "./security-headers";

const require = createRequire(import.meta.url);
const { pathToRegexp } = require("next/dist/compiled/path-to-regexp") as {
  pathToRegexp: (pattern: string) => RegExp;
};

const byKey = new Map(securityHeaders.map((h) => [h.key.toLowerCase(), h.value]));

describe("securityHeaders", () => {
  it("blocks MIME sniffing", () => {
    expect(byKey.get("x-content-type-options")).toBe("nosniff");
  });

  it("blocks framing (clickjacking)", () => {
    expect(byKey.get("x-frame-options")).toBe("DENY");
    expect(byKey.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("disables plugins/object embedding", () => {
    expect(byKey.get("content-security-policy")).toContain("object-src 'none'");
  });

  it("has no duplicate header keys", () => {
    expect(byKey.size).toBe(securityHeaders.length);
  });
});

describe("embed security headers & dynamic CSP (P8-02B)", () => {
  it("excludes only /embed and /embed/* from X-Frame-Options: DENY and frame-ancestors 'none'", async () => {
    const rules = await nextConfig.headers!();
    const nonEmbedRule = rules.find((r) => r.source === NON_EMBED_HEADERS_SOURCE);
    const embedRule = rules.find((r) => r.source === EMBED_HEADERS_SOURCE);
    expect(nonEmbedRule).toBeDefined();
    expect(embedRule).toBeDefined();

    const nonEmbedRe = pathToRegexp(NON_EMBED_HEADERS_SOURCE);
    const embedRe = pathToRegexp(EMBED_HEADERS_SOURCE);

    for (const p of ["/", "/login", "/projects", "/projects/demo/settings", "/embedded", "/embed-test", "/api/projects"]) {
      expect(nonEmbedRe.test(p), `${p} must match non-embed global headers`).toBe(true);
      expect(embedRe.test(p), `${p} must NOT match embed headers`).toBe(false);
    }

    for (const p of ["/embed", "/embed/", "/embed/chat"]) {
      expect(nonEmbedRe.test(p), `${p} must be excluded from X-Frame-Options: DENY`).toBe(false);
      expect(embedRe.test(p), `${p} must match embed base headers`).toBe(true);
      expect(isEmbedPath(p)).toBe(true);
    }

    expect(isEmbedPath("/embedded")).toBe(false);
    expect(embedBaseSecurityHeaders.some((h) => h.key.toLowerCase() === "x-frame-options")).toBe(false);
    expect(embedBaseSecurityHeaders.some((h) => h.key.toLowerCase() === "content-security-policy")).toBe(false);
  });

  it("buildEmbedCsp filters unsafe origins and never allows unsafe-inline/eval or wildcard", () => {
    const csp = buildEmbedCsp(
      [
        "https://app.example.com",
        "https://evil.example.com/path",
        "https://bad space.example.com",
        "https://bad;script-src 'unsafe-inline'.example.com",
        "https://*.example.com",
        "https://user:pass@example.com",
        "http://evil.example.com",
        "http://127.0.0.1:4100",
        "https://app.example.com",
      ],
      "AbCdEfGh1234567890_-",
    );

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("script-src 'self' 'nonce-AbCdEfGh1234567890_-'");
    expect(csp).toContain("frame-ancestors https://app.example.com http://127.0.0.1:4100");
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("user:pass");
    expect(csp).not.toContain("/path");
    expect(csp).not.toContain("http://evil.example.com");

    const fallback = buildEmbedCsp(["https://*.example.com", "not-an-origin"]);
    expect(fallback).toContain("frame-ancestors 'none'");
  });

  it("embed client code never writes to localStorage, sessionStorage, cookies, or dangerouslySetInnerHTML", () => {
    const clientSource = fs.readFileSync(
      path.resolve(__dirname, "../app/embed/embed-chat-client.tsx"),
      "utf-8",
    );
    expect(clientSource).not.toMatch(/\blocalStorage\b/);
    expect(clientSource).not.toMatch(/\bsessionStorage\b/);
    expect(clientSource).not.toMatch(/\bdocument\.cookie\b/);
    expect(clientSource).not.toMatch(/\bdangerouslySetInnerHTML\b/);
  });
});
