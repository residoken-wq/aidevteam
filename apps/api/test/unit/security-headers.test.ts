import { Controller, Get, type INestApplication, Res } from "@nestjs/common";
import { createPool } from "@aidevteam/db";
import type { Response } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap";
import { Public } from "../../src/rbac/decorators";
import { testConfig } from "../helpers";

const EXPECTED_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function expectSecurityHeaders(res: request.Response, expectedCacheControl = "no-store"): void {
  expect(res.headers["x-content-type-options"]).toBe("nosniff");
  expect(res.headers["x-frame-options"]).toBe("DENY");
  expect(res.headers["referrer-policy"]).toBe("no-referrer");
  expect(res.headers["content-security-policy"]).toBe(EXPECTED_CSP);
  expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
  expect(res.headers["cache-control"]).toBe(expectedCacheControl);
  expect(res.headers["strict-transport-security"]).toBeUndefined();
}

@Public()
@Controller("__security_headers_probe")
class SecurityHeadersProbeController {
  @Get("default")
  defaultResponse(): { ok: boolean } {
    return { ok: true };
  }

  @Get("custom-cache")
  customCache(@Res({ passthrough: true }) res: Response): { ok: boolean } {
    res.setHeader("Cache-Control", "private, max-age=60");
    return { ok: true };
  }

  @Get("writehead-cache")
  writeHeadCache(@Res() res: Response): void {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=120",
    });
    res.end(JSON.stringify({ ok: true }));
  }

  @Get("boom")
  boom(): never {
    throw new Error("probe unhandled boom");
  }
}

describe("securityHeadersMiddleware (unit)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp({
      config: testConfig({
        githubWebhook: {
          enabled: true,
          secret: "test-webhook-secret-at-least-32-chars",
          appId: null,
        },
      }),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
      extraControllers: [SecurityHeadersProbeController],
    });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("attaches all baseline security headers and omits HSTS on 200, 404, 500, and 503 responses", async () => {
    const r200 = await request(app.getHttpServer()).get("/__security_headers_probe/default").expect(200);
    expectSecurityHeaders(r200);

    const rLive = await request(app.getHttpServer()).get("/health/live").expect(200);
    expectSecurityHeaders(rLive);

    const rReady = await request(app.getHttpServer()).get("/health/ready").expect(503);
    expectSecurityHeaders(rReady);

    const r404 = await request(app.getHttpServer()).get("/route-does-not-exist").expect(404);
    expectSecurityHeaders(r404);

    const r500 = await request(app.getHttpServer()).get("/__security_headers_probe/boom").expect(500);
    expectSecurityHeaders(r500);
  });

  it("does not overwrite Cache-Control when a route sets it via setHeader or writeHead", async () => {
    const rCustom = await request(app.getHttpServer()).get("/__security_headers_probe/custom-cache").expect(200);
    expectSecurityHeaders(rCustom, "private, max-age=60");

    const rWriteHead = await request(app.getHttpServer()).get("/__security_headers_probe/writehead-cache").expect(200);
    expectSecurityHeaders(rWriteHead, "public, max-age=120");
  });

  it("attaches security headers before body parsers on malformed JSON (400) and oversized JSON (413)", async () => {
    const rBadJson = await request(app.getHttpServer())
      .post("/projects")
      .set("Content-Type", "application/json")
      .send('{"broken":')
      .expect(400);
    expectSecurityHeaders(rBadJson);

    const largeJson = JSON.stringify({ data: "x".repeat(120 * 1024) });
    const r413 = await request(app.getHttpServer())
      .post("/projects")
      .set("Content-Type", "application/json")
      .send(largeJson)
      .expect(413);
    expectSecurityHeaders(r413);
  });

  it("attaches security headers on /webhooks/github (500 when DB down and 413), /support/embed/*, and /auth/github/callback redirect", async () => {
    const rWebhookDown = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .send('{"zen":"test"}')
      .expect(500);
    expectSecurityHeaders(rWebhookDown);

    const oversizedWebhook = Buffer.alloc(5 * 1024 * 1024 + 64, "a");
    const rWebhook413 = await request(app.getHttpServer())
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .send(oversizedWebhook)
      .expect(413);
    expectSecurityHeaders(rWebhook413);

    const rEmbed = await request(app.getHttpServer()).get("/support/embed/frame-policy").expect(404);
    expectSecurityHeaders(rEmbed);

    const rCallback = await request(app.getHttpServer()).get("/auth/github/callback?error=access_denied").expect(303);
    expect(rCallback.headers.location).toBe("/login?error=failed");
    expectSecurityHeaders(rCallback);
  });
});
