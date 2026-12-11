import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

describe("SupportTicketsService.createTaskFromTicket unit guards (P8-08B)", () => {
  it("throws ForbiddenException (403) when actor lacks task:write permission", async () => {
    const fakePool = { connect: vi.fn() } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.createTaskFromTicket(
        "11111111-1111-4111-8111-111111111111",
        {
          userId: "22222222-2222-4222-8222-222222222222",
          githubUserId: 900000001,
          roles: ["org_admin"],
          permissions: new Set(["support_product:write"]),
        },
        "33333333-3333-4333-8333-333333333333",
        "44444444-4444-4444-8444-444444444444",
        { confirm: true, title: "Task title", body: "Task body" },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
