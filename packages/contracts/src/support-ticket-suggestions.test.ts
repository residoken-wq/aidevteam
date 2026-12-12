import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import { buildSupportSuggestionBundle } from "./support-journey";
import {
  SupportTicketSuggestionsResponseSchema,
  type SupportTicketSuggestionsResponse,
} from "./support-ticket-suggestions";

const TICKET_ID = "11111111-1111-4111-8111-111111111111";

describe("SupportTicketSuggestionsResponseSchema (P8-07B)", () => {
  const sampleBundle = buildSupportSuggestionBundle({
    ticket: {
      id: TICKET_ID,
      product: "product-alpha",
      kind: "bug",
      status: "open",
      title: "Test User 01 cannot export CSV",
      description: "Test User 01 gets HTTP 500 when exporting CSV on product-alpha.",
      has_evidence: true,
      release_version: "1.4.0",
      created_at: "2026-12-09T07:00:00.000Z",
    },
    candidates: [],
    requested_by: {
      github_user_id: 900000001,
      role: "org_admin",
    },
    locale: "vi",
  });

  it("is exported from the contracts barrel", () => {
    expect(barrel.SupportTicketSuggestionsResponseSchema).toBe(
      SupportTicketSuggestionsResponseSchema,
    );
  });

  it("accepts a valid strict suggestions response", () => {
    const payload: SupportTicketSuggestionsResponse = {
      ticket_id: TICKET_ID,
      generated_at: "2026-12-09T07:05:00.000Z",
      bundle: sampleBundle,
      linked_task: null,
      severity_decision: null,
      requiresHuman: true,
    };
    const parsed = SupportTicketSuggestionsResponseSchema.parse(payload);
    expect(parsed.ticket_id).toBe(TICKET_ID);
    expect(parsed.requiresHuman).toBe(true);
    expect(parsed.bundle.requiresHuman).toBe(true);
  });

  it("rejects extra unknown fields (strict) and requiresHuman !== true", () => {
    expect(() =>
      SupportTicketSuggestionsResponseSchema.parse({
        ticket_id: TICKET_ID,
        generated_at: "2026-12-09T07:05:00.000Z",
        bundle: sampleBundle,
        requiresHuman: true,
        extra_field: "nope",
      }),
    ).toThrow();

    expect(() =>
      SupportTicketSuggestionsResponseSchema.parse({
        ticket_id: TICKET_ID,
        generated_at: "2026-12-09T07:05:00.000Z",
        bundle: sampleBundle,
        requiresHuman: false,
      }),
    ).toThrow();

    expect(() =>
      SupportTicketSuggestionsResponseSchema.parse({
        ticket_id: "not-a-uuid",
        generated_at: "2026-12-09T07:05:00.000Z",
        bundle: sampleBundle,
        requiresHuman: true,
      }),
    ).toThrow();

    expect(() =>
      SupportTicketSuggestionsResponseSchema.parse({
        ticket_id: TICKET_ID,
        generated_at: "not-a-timestamp",
        bundle: sampleBundle,
        requiresHuman: true,
      }),
    ).toThrow();
  });
});
