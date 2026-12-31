import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import { SupportTicketStatusSchema, type SupportTicketStatus } from "./support-ticket";
import {
  isAllowedTicketStatusTransition,
  SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS,
  SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS,
  SUPPORT_TICKET_STATUS_TRANSITIONS,
  SupportTicketStatusChangeResponseSchema,
  SupportTicketStatusChangeSchema,
} from "./support-ticket-status";

const ALL_STATUSES: readonly SupportTicketStatus[] = SupportTicketStatusSchema.options;
const ALLOWED_PAIRS = new Set([
  "open->triaged",
  "open->closed",
  "triaged->closed",
  "triaged->open",
  "closed->open",
]);

describe("support-ticket-status contracts (TICKET-STATUS-1)", () => {
  it("exports status change schemas and transition table from barrel", () => {
    expect(barrel.SupportTicketStatusChangeSchema).toBe(SupportTicketStatusChangeSchema);
    expect(barrel.SupportTicketStatusChangeResponseSchema).toBe(
      SupportTicketStatusChangeResponseSchema,
    );
    expect(barrel.SUPPORT_TICKET_STATUS_TRANSITIONS).toBe(SUPPORT_TICKET_STATUS_TRANSITIONS);
    expect(barrel.isAllowedTicketStatusTransition).toBe(isAllowedTicketStatusTransition);
    expect(SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS).toBe(5);
    expect(SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS).toBe(500);
  });

  it("evaluates all 9 (from, to) transition pairs according to the single transition table", () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        const expected = ALLOWED_PAIRS.has(`${from}->${to}`);
        expect(isAllowedTicketStatusTransition(from, to), `${from}->${to}`).toBe(expected);

        const parsed = SupportTicketStatusChangeSchema.safeParse({
          from,
          to,
          reason: "   Lý do chuyển trạng thái hợp lệ   ",
        });
        expect(parsed.success, `schema ${from}->${to}`).toBe(expected);
        if (parsed.success) {
          expect(parsed.data).toEqual({
            from,
            to,
            reason: "Lý do chuyển trạng thái hợp lệ",
          });
        } else {
          expect(
            parsed.error.issues.some(
              (i) =>
                (i as { params?: { problem?: unknown } }).params?.problem ===
                "invalid_ticket_transition",
            ),
          ).toBe(true);
        }
      }
    }
  });

  it("rejects empty, whitespace-only, too-short, too-long, null-byte reason and unknown keys", () => {
    for (const badReason of ["", "    ", "1234", "  1234  ", "x".repeat(501), "abc\u0000def"]) {
      const res = SupportTicketStatusChangeSchema.safeParse({
        from: "open",
        to: "triaged",
        reason: badReason,
      });
      expect(res.success, `badReason=${JSON.stringify(badReason)}`).toBe(false);
    }

    // Exactly 5 chars and 500 chars after trim pass
    expect(
      SupportTicketStatusChangeSchema.parse({
        from: "open",
        to: "triaged",
        reason: "  12345  ",
      }).reason,
    ).toBe("12345");
    expect(
      SupportTicketStatusChangeSchema.parse({
        from: "open",
        to: "triaged",
        reason: "a".repeat(500),
      }).reason.length,
    ).toBe(500);

    // Extra keys rejected (.strict())
    expect(
      SupportTicketStatusChangeSchema.safeParse({
        from: "open",
        to: "triaged",
        reason: "Lý do hợp lệ",
        orgId: "org-other",
      }).success,
    ).toBe(false);
    expect(
      SupportTicketStatusChangeSchema.safeParse({
        from: "open",
        to: "triaged",
        reason: "Lý do hợp lệ",
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("validates SupportTicketStatusChangeResponseSchema strictly", () => {
    const valid = {
      ticket_id: "11111111-1111-4111-8111-111111111111",
      from: "open",
      to: "closed",
      status: "closed",
      closed_at: "2026-12-31T10:00:00.000Z",
      reason: "Đã xử lý xong.",
      changed_by_github_user_id: 900000001,
      changed_at: "2026-12-31T10:00:00.000Z",
    };
    expect(SupportTicketStatusChangeResponseSchema.parse(valid)).toEqual(valid);
    expect(
      SupportTicketStatusChangeResponseSchema.safeParse({ ...valid, extra: 1 }).success,
    ).toBe(false);
  });
});
