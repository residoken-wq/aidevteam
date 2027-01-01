import { describe, expect, it } from "vitest";
import {
  SupportTicketHotfixLinkCreateSchema,
  SupportTicketHotfixLinkResponseSchema,
  SupportTicketHotfixSummarySchema,
  SupportTicketHotfixUnlinkResponseSchema,
} from "./support-ticket-hotfix";

describe("support-ticket-hotfix contracts (TICKET-HOTFIX-1)", () => {
  const validTicketId = "11111111-1111-4111-8111-111111111111";
  const validHotfixId = "22222222-2222-4222-8222-222222222222";

  it("validates INC-YYYYMMDD-NNN strictly and rejects invalid formats, null bytes, and extra keys", () => {
    expect(
      SupportTicketHotfixLinkCreateSchema.parse({ incident_id: "  INC-20261231-001  " }),
    ).toEqual({ incident_id: "INC-20261231-001" });

    for (const bad of [
      { incident_id: "INC-2026123-001" },
      { incident_id: "INC-20261231-01" },
      { incident_id: "inc-20261231-001" },
      { incident_id: "INC-20261231-001\u0000" },
      { incident_id: "INC-20261231-001", extra: true },
      {},
    ]) {
      expect(SupportTicketHotfixLinkCreateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("validates summary, link response, and unlink response strictly", () => {
    const summary = SupportTicketHotfixSummarySchema.parse({
      incident_id: "INC-20261231-001",
      severity: "SEV1",
      state: "INCIDENT_CONFIRMED",
    });
    expect(summary.incident_id).toBe("INC-20261231-001");

    expect(
      SupportTicketHotfixSummarySchema.safeParse({
        incident_id: "INC-20261231-001",
        severity: "SEV3",
        state: "INCIDENT_CONFIRMED",
      }).success,
    ).toBe(false);

    const linked = SupportTicketHotfixLinkResponseSchema.parse({
      ticket_id: validTicketId,
      hotfix_id: validHotfixId,
      hotfix: summary,
      created: true,
      linked_by_github_user_id: 900000001,
      created_at: "2026-12-31T08:00:00.000Z",
      requiresHuman: true,
    });
    expect(linked.created).toBe(true);

    const unlinked = SupportTicketHotfixUnlinkResponseSchema.parse({
      ticket_id: validTicketId,
      hotfix_id: validHotfixId,
      incident_id: "INC-20261231-001",
      removed: true,
      requiresHuman: true,
    });
    expect(unlinked.removed).toBe(true);
  });
});
