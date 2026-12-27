import { Body, Controller, Delete, Get, HttpCode, type INestApplication, Patch, Post, Put } from "@nestjs/common";
import { createPool } from "@aidevteam/db";
import http from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/bootstrap";
import { Public } from "../../src/rbac/decorators";
import { testConfig } from "../helpers";

@Public()
@Controller("__json_ct_probe")
class JsonContentTypeProbeController {
  @Get()
  getOk(): { method: string } {
    return { method: "GET" };
  }

  @Post()
  @HttpCode(200)
  postOk(@Body() body: unknown): { method: string; body: unknown } {
    return { method: "POST", body };
  }

  @Put()
  putOk(@Body() body: unknown): { method: string; body: unknown } {
    return { method: "PUT", body };
  }

  @Patch()
  patchOk(@Body() body: unknown): { method: string; body: unknown } {
    return { method: "PATCH", body };
  }

  @Delete()
  deleteOk(@Body() body: unknown): { method: string; body: unknown } {
    return { method: "DELETE", body };
  }
}

function sendChunked(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          ...headers,
          "Transfer-Encoding": "chunked",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

describe("jsonOnlyContentTypeMiddleware (unit)", () => {
  let app: INestApplication;
  let port = 0;

  beforeAll(async () => {
    app = await createApp({
      config: testConfig(),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
      extraControllers: [JsonContentTypeProbeController],
    });
    await app.listen(0, "127.0.0.1");
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app?.close();
  });

  it("rejects POST/PUT/PATCH/DELETE with non-JSON body as 415 with standard error body and security headers", async () => {
    const methods = ["post", "put", "patch", "delete"] as const;
    const badTypes = [
      "text/plain",
      "text/plain; charset=utf-8",
      "application/x-www-form-urlencoded",
      "multipart/form-data; boundary=----TestBoundary",
      "application/xml",
      "application/json-patch+json",
      "application/json, text/plain",
    ];

    for (const method of methods) {
      for (const ct of badTypes) {
        const res = await request(app.getHttpServer())[method]("/__json_ct_probe")
          .set("Content-Type", ct)
          .send("key=value");
        expect(res.status, `${method.toUpperCase()} ${ct}`).toBe(415);
        expect(res.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["cache-control"]).toBe("no-store");
      }

      // Raw body without Content-Type header
      const noCt = await request(app.getHttpServer())[method]("/__json_ct_probe")
        .unset("Content-Type")
        .send(Buffer.from("raw-bytes"));
      expect(noCt.status, `${method.toUpperCase()} missing Content-Type`).toBe(415);
      expect(noCt.body).toEqual({ statusCode: 415, message: "unsupported_media_type" });
    }
  });

  it("enforces 415 when Transfer-Encoding: chunked sends non-JSON and allows chunked application/json", async () => {
    const badChunked = await sendChunked(
      port,
      "POST",
      "/__json_ct_probe",
      { "Content-Type": "text/plain" },
      "hello",
    );
    expect(badChunked.status).toBe(415);
    expect(JSON.parse(badChunked.body)).toEqual({ statusCode: 415, message: "unsupported_media_type" });

    const goodChunked = await sendChunked(
      port,
      "POST",
      "/__json_ct_probe",
      { "Content-Type": "application/json; charset=utf-8" },
      JSON.stringify({ ok: true }),
    );
    expect(goodChunked.status).toBe(200);
    expect(JSON.parse(goodChunked.body)).toEqual({ method: "POST", body: { ok: true } });
  });

  it("accepts application/json with optional charset parameter (case-insensitive)", async () => {
    for (const ct of ["application/json", "application/json; charset=utf-8", 'Application/JSON; charset="UTF-8"']) {
      const res = await request(app.getHttpServer())
        .post("/__json_ct_probe")
        .set("Content-Type", ct)
        .send(JSON.stringify({ hello: "world" }))
        .expect(200);
      expect(res.body).toEqual({ method: "POST", body: { hello: "world" } });
    }
  });

  it("does not block bodyless write requests or GET requests", async () => {
    await request(app.getHttpServer()).get("/__json_ct_probe").set("Content-Type", "text/plain").expect(200);
    await request(app.getHttpServer()).post("/__json_ct_probe").expect(200);
    await request(app.getHttpServer()).delete("/__json_ct_probe").expect(200);
    await request(app.getHttpServer())
      .post("/__json_ct_probe")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .set("Content-Length", "0")
      .expect(200);
  });

  it("enforces exact method + path allowlist for /auth/active-org (no prefix or trailing-slash bypass)", async () => {
    // Allowlisted exact route: POST /auth/active-org passes middleware (returns 401 unauthenticated, not 415)
    const allowedForm = await request(app.getHttpServer())
      .post("/auth/active-org?next=/")
      .type("form")
      .send("orgSlug=org-test-a");
    expect(allowedForm.status).toBe(401);

    // Non-JSON other than urlencoded on /auth/active-org still gets 415
    const badCtOnAllowlisted = await request(app.getHttpServer())
      .post("/auth/active-org")
      .set("Content-Type", "text/plain")
      .send("orgSlug=org-test-a");
    expect(badCtOnAllowlisted.status).toBe(415);

    // Trailing slash, sub-path, and wrong method do NOT match the allowlist -> 415
    const trailingSlash = await request(app.getHttpServer())
      .post("/auth/active-org/")
      .type("form")
      .send("orgSlug=org-test-a");
    expect(trailingSlash.status).toBe(415);

    const subPath = await request(app.getHttpServer())
      .post("/auth/active-org/extra")
      .type("form")
      .send("orgSlug=org-test-a");
    expect(subPath.status).toBe(415);

    const wrongMethod = await request(app.getHttpServer())
      .put("/auth/active-org")
      .type("form")
      .send("orgSlug=org-test-a");
    expect(wrongMethod.status).toBe(415);
  });
});
