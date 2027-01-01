import { draftStatusFeedback } from "@aidevteam/contracts";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  buildStatusFeedbackInputFromTicket,
  SupportTicketsService,
} from "../../src/support/tickets/support-tickets.service";
import { testConfig } from "../helpers";

describe("buildStatusFeedbackInputFromTicket (P8-10B)", () => {
  it("maps real ticket fields and omits release/verification evidence so fixed is never emitted", () => {
    const input = buildStatusFeedbackInputFromTicket(
      {
        id: "33333333-3333-4333-8333-333333333331",
        kind: "bug",
        status: "closed",
        release_version: "1.2.3",
      },
      "vi",
    );

    expect(input).toEqual({
      ticket: {
        id: "33333333-3333-4333-8333-333333333331",
        kind: "bug",
        status: "closed",
        locale: "vi",
      },
    });
    expect(input.evidence).toBeUndefined();

    const draft = draftStatusFeedback(input);
    expect(draft.messageKind).not.toBe("fixed");
    expect(draft.requiresHuman).toBe(true);
    expect(draft.blocked).toContain("fixed_requires_deploy_evidence");
    expect(draft.blocked).toContain("fixed_requires_verification");
  });

  it("supports en locale and triaged/open statuses without leaking version or extra fields", () => {
    const input = buildStatusFeedbackInputFromTicket(
      {
        id: "33333333-3333-4333-8333-333333333332",
        kind: "question",
        status: "triaged",
        release_version: null,
      },
      "en",
    );

    expect(input).toEqual({
      ticket: {
        id: "33333333-3333-4333-8333-333333333332",
        kind: "question",
        status: "triaged",
        locale: "en",
      },
    });

    const draft = draftStatusFeedback(input);
    expect(draft.messageKind).toBe("in_progress");
    expect(draft.requiresHuman).toBe(true);
  });

  it("attaches release & verification evidence when verifiedEvidence is supplied so draftStatusFeedback allows fixed", () => {
    const input = buildStatusFeedbackInputFromTicket(
      {
        id: "33333333-3333-4333-8333-333333333331",
        kind: "bug",
        status: "closed",
        release_version: "9.9.9-ignored",
      },
      "vi",
      {
        release: {
          version: "1.2.4",
          target_sha: "a".repeat(40),
          deployed_at: "2026-12-31T01:00:00.000Z",
        },
        verification: {
          verified_by_github_user_id: 900000001,
          verified_at: "2026-12-31T02:00:00.000Z",
          method: "uat",
        },
      },
    );

    const draft = draftStatusFeedback(input);
    expect(draft.messageKind).toBe("fixed");
    expect(draft.blocked).toEqual([]);
    expect(draft.claims).toEqual(["fixed_in_release", "verified_after_deploy", "ticket_closed"]);
  });

  it("throws BadRequestException (400) when locale query is invalid", async () => {
    const fakePool = { query: vi.fn() } as unknown as ConstructorParameters<typeof SupportTicketsService>[0];
    const fakeRateLimit = {} as unknown as ConstructorParameters<typeof SupportTicketsService>[2];
    const service = new SupportTicketsService(fakePool, testConfig(), fakeRateLimit);

    await expect(
      service.getTicketStatusFeedback(
        "11111111-1111-4111-8111-111111111111",
        { userId: "22222222-2222-4222-8222-222222222222", githubUserId: 900000001 },
        "33333333-3333-4333-8333-333333333333",
        "44444444-4444-4444-8444-444444444444",
        { locale: "fr" },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
