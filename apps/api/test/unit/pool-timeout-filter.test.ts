import { Controller, Get, type INestApplication } from "@nestjs/common";
import { ErrorResponseSchema } from "@aidevteam/contracts";
import { createPool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/bootstrap";
import { Public } from "../../src/rbac/decorators";
import { testConfig } from "../helpers";

const FAKE_DB_PASSWORD = ["pw", "_fake_"].join("") + "x".repeat(10);

@Public()
@Controller("__pool_probe")
class PoolProbeController {
  @Get("timeout")
  timeout(): never {
    throw new Error("timeout exceeded when trying to connect");
  }

  @Get("timeout-wrapped")
  timeoutWrapped(): never {
    throw new Error("query failed", {
      cause: new Error("timeout exceeded when trying to connect"),
    });
  }

  @Get("other-error")
  otherError(): never {
    throw new Error(`unexpected failure postgres://postgres:${FAKE_DB_PASSWORD}@127.0.0.1:5432/prod`);
  }
}

describe("PoolTimeoutExceptionFilter (unit)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp({
      config: testConfig(),
      pool: createPool("postgres://unused@127.0.0.1:1/unused_test"),
      extraControllers: [PoolProbeController],
    });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it("returns HTTP 503 with Retry-After: 5 and ErrorResponseSchema body on pg-pool connect timeout", async () => {
    const res = await request(app.getHttpServer()).get("/__pool_probe/timeout").expect(503);
    expect(res.headers["retry-after"]).toBe("5");
    const parsed = ErrorResponseSchema.parse(res.body);
    expect(parsed.statusCode).toBe(503);
    expect(parsed.message).toBe("service_unavailable");
  });

  it("returns HTTP 503 when pg-pool timeout is wrapped as error.cause", async () => {
    const res = await request(app.getHttpServer()).get("/__pool_probe/timeout-wrapped").expect(503);
    expect(res.headers["retry-after"]).toBe("5");
    expect(res.body).toEqual({ statusCode: 503, message: "service_unavailable" });
  });

  it("preserves generic 500 and redacted logging for all other errors", async () => {
    let logged = "";
    const capture = (chunk: unknown) => {
      logged += String(chunk);
      return true;
    };
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(capture as never);
    try {
      const res = await request(app.getHttpServer()).get("/__pool_probe/other-error").expect(500);
      expect(res.headers["retry-after"]).toBeUndefined();
      expect(res.body.statusCode).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain(FAKE_DB_PASSWORD);
      expect(JSON.stringify(res.body)).not.toContain("postgres://");
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }
    expect(logged).toContain("unexpected failure");
    expect(logged).not.toContain(FAKE_DB_PASSWORD);
  });
});
