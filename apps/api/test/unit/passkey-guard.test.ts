import "reflect-metadata";
import { Controller, ForbiddenException, Get, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/config";
import { SESSION_COOKIE } from "../../src/cookies";
import { Authenticated, RequireRecentStepUp, requireRecentStepUp } from "../../src/rbac/decorators";
import { RbacGuard } from "../../src/rbac/rbac.guard";

@Controller("test-step-up")
class DummyStepUpController {
  @Authenticated()
  @requireRecentStepUp()
  @Get("action")
  action() {
    return { ok: true };
  }

  @Authenticated()
  @RequireRecentStepUp()
  @Get("action-upper")
  actionUpper() {
    return { ok: true };
  }
}

function mockContext(handlerName: "action" | "actionUpper", cookieToken: string): ExecutionContext {
  const req = {
    method: "GET",
    headers: { cookie: `${SESSION_COOKIE}=${cookieToken}` },
    route: { path: `/test-step-up/${handlerName}` },
  };
  return {
    getHandler: () => DummyStepUpController.prototype[handlerName],
    getClass: () => DummyStepUpController,
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe("requireRecentStepUp() guard unit tests (SEC-2)", () => {
  const config = { publicBaseUrl: "https://cc.example.com" } as AppConfig;

  it("allows request when current session has a recent step-up", async () => {
    const hasRecentStepUp = vi.fn().mockResolvedValue(true);
    const auth = {
      getSession: vi.fn().mockResolvedValue({
        sessionId: "sess-1",
        userId: "user-1",
        githubUserId: 900000001,
        githubLogin: "test-user-01",
        activeOrgId: null,
      }),
      hasRecentStepUp,
    };
    const rbac = {
      memberships: vi.fn().mockResolvedValue([]),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
      resolveOrg: vi.fn().mockReturnValue(null),
    };
    const pool = { query: vi.fn().mockResolvedValue({ rowCount: 1 }) };
    const guard = new RbacGuard(new Reflector(), auth as never, rbac as never, pool as never, config);

    await expect(guard.canActivate(mockContext("action", "tok1"))).resolves.toBe(true);
    expect(hasRecentStepUp).toHaveBeenCalledWith("sess-1");
  });

  it("rejects with 403 step_up_required and audits when step-up is missing or expired", async () => {
    const hasRecentStepUp = vi.fn().mockResolvedValue(false);
    const auth = {
      getSession: vi.fn().mockResolvedValue({
        sessionId: "sess-2",
        userId: "user-1",
        githubUserId: 900000001,
        githubLogin: "test-user-01",
        activeOrgId: null,
      }),
      hasRecentStepUp,
    };
    const rbac = {
      memberships: vi.fn().mockResolvedValue([]),
      isPlatformAdmin: vi.fn().mockResolvedValue(false),
      resolveOrg: vi.fn().mockReturnValue(null),
    };
    const pool = { query: vi.fn().mockResolvedValue({ rowCount: 1 }) };
    const guard = new RbacGuard(new Reflector(), auth as never, rbac as never, pool as never, config);

    let thrown: unknown;
    try {
      await guard.canActivate(mockContext("actionUpper", "tok2"));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as ForbiddenException).getResponse()).toEqual({
      statusCode: 403,
      message: "step_up_required",
    });
    expect(hasRecentStepUp).toHaveBeenCalledWith("sess-2");
    expect(pool.query).toHaveBeenCalledTimes(1);
    const auditParams = pool.query.mock.calls[0]![1] as unknown[];
    expect(auditParams[3]).toBe("rbac.denied");
    expect(JSON.parse(String(auditParams[7]))).toEqual({ reason: "step_up_required" });
  });
});
