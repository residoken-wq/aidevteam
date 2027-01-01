import { ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const TICKET_ID = "44444444-4444-4444-8444-444444444444";

describe("SupportTicketsService hotfix link unit guards (TICKET-HOTFIX-1)", () => {
  it("throws ForbiddenException (403) when actor lacks task:write on link and unlink", async () => {
    const fakePool = { connect: vi.fn() } as unknown as ConstructorParameters<
      typeof SupportTicketsService
    >[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.linkTicketHotfix(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["maintainer"],
          permissions: new Set(["support_ticket:read"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { incident_id: "INC-20261231-001" },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.unlinkTicketHotfix(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["maintainer"],
          permissions: new Set(["support_ticket:read"]),
        },
        PRODUCT_ID,
        TICKET_ID,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(fakePool.connect).not.toHaveBeenCalled();
  });

  it("throws 422 ticket_has_no_project when ticket.project_id is null", async () => {
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) {
          return { rows: [{ id: PRODUCT_ID, project_id: "55555555-5555-4555-8555-555555555555" }], rowCount: 1 };
        }
        if (sql.includes("FROM support_tickets")) {
          return { rows: [{ id: TICKET_ID, project_id: null, status: "open" }], rowCount: 1 };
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
      service.linkTicketHotfix(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["org_admin"],
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { incident_id: "INC-20261231-001" },
      ),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it("rolls back link insert if writeAudit fails inside the transaction", async () => {
    const executedSql: string[] = [];
    const fakeClient = {
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (sql.includes("FROM support_products")) {
          return { rows: [{ id: PRODUCT_ID, project_id: "55555555-5555-4555-8555-555555555555" }], rowCount: 1 };
        }
        if (sql.includes("FROM support_tickets")) {
          return {
            rows: [{ id: TICKET_ID, project_id: "55555555-5555-4555-8555-555555555555", status: "open" }],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM projects")) {
          return {
            rows: [{ id: "55555555-5555-4555-8555-555555555555", slug: "proj-1", archived_at: null }],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM hotfixes")) {
          return {
            rows: [
              {
                id: "66666666-6666-4666-8666-666666666666",
                incident_id: "INC-20261231-001",
                severity: "SEV1",
                state: "INCIDENT_CONFIRMED",
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM support_ticket_severity_decisions")) {
          return { rows: [{ selected_severity: "SEV1" }], rowCount: 1 };
        }
        if (sql.includes("FROM support_ticket_hotfix_links")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("INSERT INTO support_ticket_hotfix_links")) {
          return { rows: [{ created_at: new Date("2026-12-31T08:00:00.000Z") }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO audit_events")) {
          throw new Error("simulated audit failure");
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
      service.linkTicketHotfix(
        ORG_ID,
        {
          userId: USER_ID,
          githubUserId: 900000001,
          roles: ["org_admin"],
          permissions: new Set(["support_ticket:read", "task:write"]),
        },
        PRODUCT_ID,
        TICKET_ID,
        { incident_id: "INC-20261231-001" },
      ),
    ).rejects.toThrow("simulated audit failure");

    expect(executedSql).toContain("ROLLBACK");
    expect(executedSql).not.toContain("COMMIT");
  });
});
