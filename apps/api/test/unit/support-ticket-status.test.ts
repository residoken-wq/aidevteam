import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const TICKET_ID = "44444444-4444-4444-8444-444444444444";

describe("SupportTicketsService.changeTicketStatus unit guards (TICKET-STATUS-1)", () => {
  it("throws ForbiddenException (403) when actor has support_ticket:read but lacks task:write", async () => {
    const fakePool = { connect: vi.fn() } as unknown as ConstructorParameters<
      typeof SupportTicketsService
    >[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.changeTicketStatus(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          permissions: new Set(["support_ticket:read"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { from: "open", to: "triaged", reason: "Đang kiểm tra ticket này" },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(fakePool.connect).not.toHaveBeenCalled();
  });

  it("throws UnprocessableEntityException (422 invalid_ticket_transition) for invalid transition pair", async () => {
    const fakePool = { connect: vi.fn() } as unknown as ConstructorParameters<
      typeof SupportTicketsService
    >[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.changeTicketStatus(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { from: "closed", to: "triaged", reason: "Thử chuyển sai trạng thái" },
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("requires conditional WHERE status = from on UPDATE and throws 409 ticket_status_conflict when 0 rows updated", async () => {
    const executedQueries: Array<{ sql: string; params?: unknown[] }> = [];
    const fakeClient = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        executedQueries.push({ sql, params });
        if (sql === "BEGIN" || sql === "ROLLBACK" || sql === "COMMIT") {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM support_products")) {
          return { rows: [{ id: PRODUCT_ID }], rowCount: 1 };
        }
        if (sql.includes("FROM support_tickets")) {
          return {
            rows: [
              {
                id: TICKET_ID,
                product_id: PRODUCT_ID,
                product_env_id: "55555555-5555-4555-8555-555555555555",
                environment: "staging",
                conversation_id: "66666666-6666-4666-8666-666666666666",
                tenant_hash: "a".repeat(64),
                end_user_ref: "usr_01",
                release_version: null,
                release_version_unverified: true,
                kind: "bug",
                title: "Bug title",
                description: "Bug description",
                evidence: null,
                evidence_consent: false,
                consent_at: null,
                status: "open",
                created_at: new Date("2026-12-30T00:00:00.000Z"),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("UPDATE support_tickets")) {
          // Simulate conditional UPDATE matching 0 rows (stale status)
          return { rows: [], rowCount: 0 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      release: vi.fn(),
    };
    const fakePool = {
      connect: vi.fn(async () => fakeClient),
    } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.changeTicketStatus(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { from: "open", to: "closed", reason: "Đóng ticket hợp lệ" },
      ),
    ).rejects.toThrow(ConflictException);

    const updateQuery = executedQueries.find((q) => q.sql.includes("UPDATE support_tickets"));
    expect(updateQuery).toBeDefined();
    expect(updateQuery!.sql).toMatch(/WHERE[\s\S]*org_id\s*=[\s\S]*id\s*=[\s\S]*status\s*=/i);
    expect(updateQuery!.sql).not.toMatch(/\bclosed_at\s*=/i);
    expect(executedQueries.some((q) => q.sql.includes("audit_events"))).toBe(false);
    expect(executedQueries.some((q) => q.sql === "ROLLBACK")).toBe(true);
  });
});
