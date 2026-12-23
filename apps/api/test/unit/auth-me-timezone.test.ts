import type { Pool } from "@aidevteam/db";
import { MeResponseSchema } from "@aidevteam/contracts";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { AuthController } from "../../src/auth/auth.controller";
import type { AuthService } from "../../src/auth/auth.service";
import type { RateLimitService } from "../../src/rate-limit";
import { setAuth } from "../../src/rbac/auth-context";
import { RbacService } from "../../src/rbac/rbac.service";
import { testConfig } from "../helpers";

describe("AuthController.me & RbacService org timezone (MO-09B)", () => {
  it("reads org timezone from DB via RbacService and exposes activeOrg.timezone without leaking other orgs", async () => {
    const query = vi.fn(async (sql: string) => {
      expect(sql).toContain("o.timezone");
      return {
        rows: [
          {
            org_id: "org-a-id",
            slug: "org-test-a",
            name: "Org Test A",
            timezone: "Asia/Ho_Chi_Minh",
            roles: ["org_admin"],
          },
          {
            org_id: "org-b-id",
            slug: "org-test-b",
            name: "Org Test B",
            timezone: "UTC",
            roles: ["viewer"],
          },
        ],
      };
    });
    const pool = { query } as unknown as Pool;
    const rbac = new RbacService(pool);

    const memberships = await rbac.memberships("user-1");
    expect(memberships).toEqual([
      { orgId: "org-a-id", orgSlug: "org-test-a", orgName: "Org Test A", timezone: "Asia/Ho_Chi_Minh", roles: ["org_admin"] },
      { orgId: "org-b-id", orgSlug: "org-test-b", orgName: "Org Test B", timezone: "UTC", roles: ["viewer"] },
    ]);

    const orgA = rbac.resolveOrg(memberships, "org-a-id");
    const orgB = rbac.resolveOrg(memberships, "org-b-id");
    const orgUnselected = rbac.resolveOrg(memberships, null);
    expect(orgA?.timezone).toBe("Asia/Ho_Chi_Minh");
    expect(orgB?.timezone).toBe("UTC");
    expect(orgUnselected).toBeNull();

    const controller = new AuthController(
      {} as AuthService,
      {} as RateLimitService,
      testConfig(),
      pool,
    );

    const makeRes = () => ({ setHeader: vi.fn() }) as unknown as Response;

    const reqA = { query: { timezone: "America/New_York" }, headers: {} } as unknown as Request;
    setAuth(reqA, {
      sessionId: "sess-a",
      userId: "user-1",
      githubUserId: 900000001,
      githubLogin: "test-user-01",
      memberships,
      platformAdmin: false,
      org: orgA,
    });
    const meA = MeResponseSchema.parse(controller.me(reqA, makeRes()));
    expect(meA.activeOrg?.slug).toBe("org-test-a");
    expect(meA.activeOrg?.timezone).toBe("Asia/Ho_Chi_Minh");
    // orgs summary must not expose other orgs' timezones
    expect(meA.orgs).toEqual([
      { slug: "org-test-a", roles: ["org_admin"] },
      { slug: "org-test-b", roles: ["viewer"] },
    ]);
    expect(meA.memberships).toEqual([
      { slug: "org-test-a", name: "Org Test A", roles: ["org_admin"] },
      { slug: "org-test-b", name: "Org Test B", roles: ["viewer"] },
    ]);

    const reqB = { query: { timezone: "Asia/Tokyo" }, headers: {} } as unknown as Request;
    setAuth(reqB, {
      sessionId: "sess-b",
      userId: "user-1",
      githubUserId: 900000001,
      githubLogin: "test-user-01",
      memberships,
      platformAdmin: false,
      org: orgB,
    });
    const meB = MeResponseSchema.parse(controller.me(reqB, makeRes()));
    expect(meB.activeOrg?.slug).toBe("org-test-b");
    expect(meB.activeOrg?.timezone).toBe("UTC");
  });
});
