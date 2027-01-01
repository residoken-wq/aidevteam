import { describe, expect, it } from "vitest";
import {
  SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS,
  SupportAdminTicketDetailSchema,
  SupportTicketDuplicateLinkPutSchema,
  SupportTicketDuplicateLinkResponseSchema,
  SupportTicketDuplicateUnlinkResponseSchema,
  truncateDuplicateTitle,
} from "./support-ticket-duplicate-link";
import { computeTicketSla } from "./support-ticket-sla";

describe("support-ticket-duplicate-link contracts (P8-07C)", () => {
  const validTicketId = "11111111-1111-4111-8111-111111111111";
  const validTargetId = "22222222-2222-4222-8222-222222222222";

  it("truncates long titles cleanly to max 80 chars with ellipsis", () => {
    expect(truncateDuplicateTitle("  Short title  ")).toBe("Short title");
    const longTitle = "A".repeat(120);
    const out = truncateDuplicateTitle(longTitle);
    expect(out.length).toBe(SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS);
    expect(out.endsWith("…")).toBe(true);
  });

  it("validates PUT duplicate-of payload strictly and rejects extra fields", () => {
    expect(
      SupportTicketDuplicateLinkPutSchema.parse({ duplicateOfTicketId: validTargetId }),
    ).toEqual({ duplicateOfTicketId: validTargetId });

    expect(() =>
      SupportTicketDuplicateLinkPutSchema.parse({
        duplicateOfTicketId: validTargetId,
        orgId: validTicketId,
      }),
    ).toThrow();

    expect(() =>
      SupportTicketDuplicateLinkPutSchema.parse({ duplicateOfTicketId: "not-a-uuid" }),
    ).toThrow();
  });

  it("validates PUT, DELETE, and GET detail responses strictly", () => {
    expect(
      SupportTicketDuplicateLinkResponseSchema.parse({
        ticket_id: validTicketId,
        duplicateOf: { id: validTargetId, title: "Canonical issue" },
        linked_by_github_user_id: 900000001,
        created_at: "2026-12-20T10:00:00.000Z",
        requiresHuman: true,
      }).requiresHuman,
    ).toBe(true);

    expect(
      SupportTicketDuplicateUnlinkResponseSchema.parse({
        ticket_id: validTicketId,
        removed: true,
        requiresHuman: true,
      }).removed,
    ).toBe(true);

    const detail = SupportAdminTicketDetailSchema.parse({
      id: validTicketId,
      product_id: "33333333-3333-4333-8333-333333333333",
      product_env_id: "44444444-4444-4444-8444-444444444444",
      environment: "staging",
      conversation_id: "55555555-5555-4555-8555-555555555555",
      tenant_hash: "a".repeat(64),
      end_user_ref: "usr_01",
      release_version: null,
      release_version_unverified: true,
      kind: "bug",
      title: "Ticket title",
      description: "Ticket description",
      evidence: null,
      evidence_consent: false,
      consent_at: null,
      status: "open",
      created_at: "2026-12-20T10:00:00.000Z",
      sla: computeTicketSla({
        severity: null,
        status: "open",
        createdAt: "2026-12-20T10:00:00.000Z",
        closedAt: null,
        responses: [],
        now: "2026-12-20T10:05:00.000Z",
      }),
      hotfix: null,
      duplicateOf: { id: validTargetId, title: "Canonical issue" },
      duplicates: [],
    });
    expect(detail.duplicateOf?.id).toBe(validTargetId);
  });
});
