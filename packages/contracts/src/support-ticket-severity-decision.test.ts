import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  SUPPORT_SECURITY_SEVERITY_FLOOR,
  SupportTicketSeverityDecisionCreateSchema,
  SupportTicketSeverityDecisionResponseSchema,
  SupportTicketSeverityDecisionSchema,
} from "./support-ticket-severity-decision";

const TICKET_ID = "11111111-1111-4111-8111-111111111111";

const decision = {
  suggested: "SEV3",
  selected: "SEV2",
  overridden: true,
  reason: "Nhieu khach hang khong thanh toan duoc",
  sla_targets: { first_response_minutes: 60, update_interval_minutes: 120 },
  hotfix_eligible: true,
  decided_by_github_user_id: 900000301,
  decided_at: "2026-12-12T08:00:00.000Z",
} as const;

describe("support ticket severity decision contracts (P8-09B)", () => {
  it("is exported from the contracts barrel", () => {
    expect(barrel.SupportTicketSeverityDecisionCreateSchema).toBe(SupportTicketSeverityDecisionCreateSchema);
    expect(barrel.SupportTicketSeverityDecisionResponseSchema).toBe(SupportTicketSeverityDecisionResponseSchema);
    expect(barrel.SUPPORT_SECURITY_SEVERITY_FLOOR).toEqual(["SEV1", "SEV2"]);
    expect(SUPPORT_SECURITY_SEVERITY_FLOOR).toEqual(["SEV1", "SEV2"]);
  });

  it("create body accepts severity + reason and trims the reason", () => {
    const parsed = SupportTicketSeverityDecisionCreateSchema.parse({
      severity: "SEV2",
      reason: "   Nhieu khach hang bi anh huong   ",
    });
    expect(parsed).toEqual({ severity: "SEV2", reason: "Nhieu khach hang bi anh huong" });
  });

  it("create body rejects github_user_id (decider comes from the session), extra keys and bad values", () => {
    expect(
      SupportTicketSeverityDecisionCreateSchema.safeParse({
        severity: "SEV2",
        reason: "Nhieu khach hang bi anh huong",
        github_user_id: 1,
      }).success,
    ).toBe(false);
    expect(
      SupportTicketSeverityDecisionCreateSchema.safeParse({
        severity: "SEV2",
        reason: "Nhieu khach hang bi anh huong",
        orgId: "x",
      }).success,
    ).toBe(false);
    expect(SupportTicketSeverityDecisionCreateSchema.safeParse({ severity: "SEV5", reason: "Ly do du dai roi" }).success).toBe(false);
    expect(SupportTicketSeverityDecisionCreateSchema.safeParse({ severity: "SEV2", reason: "ngan" }).success).toBe(false);
    expect(SupportTicketSeverityDecisionCreateSchema.safeParse({ severity: "SEV2", reason: "x".repeat(501) }).success).toBe(false);
    expect(
      SupportTicketSeverityDecisionCreateSchema.safeParse({ severity: "SEV2", reason: "Ly do co null\u0000 byte" }).success,
    ).toBe(false);
  });

  it("decision and response schemas are strict and require requiresHuman: true", () => {
    expect(SupportTicketSeverityDecisionSchema.parse(decision)).toEqual(decision);
    expect(SupportTicketSeverityDecisionSchema.safeParse({ ...decision, extra: 1 }).success).toBe(false);
    expect(
      SupportTicketSeverityDecisionResponseSchema.parse({ ticket_id: TICKET_ID, decision, requiresHuman: true }).decision
        .selected,
    ).toBe("SEV2");
    expect(
      SupportTicketSeverityDecisionResponseSchema.safeParse({ ticket_id: TICKET_ID, decision, requiresHuman: false })
        .success,
    ).toBe(false);
  });
});
