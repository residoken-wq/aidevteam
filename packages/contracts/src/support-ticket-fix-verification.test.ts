import { describe, expect, it } from "vitest";
import {
  SUPPORT_FIX_VERIFICATION_CONFLICT_CODES,
  SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT,
  SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS,
  SupportTicketFixVerificationCreateResponseSchema,
  SupportTicketFixVerificationCreateSchema,
  SupportTicketFixVerificationGetResponseSchema,
} from "./support-ticket-fix-verification";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

describe("support-ticket-fix-verification contracts (TICKET-FIXED-1)", () => {
  it("accepts valid fixed and not_fixed request payloads", () => {
    expect(
      SupportTicketFixVerificationCreateSchema.parse({
        outcome: "fixed",
        product_release_id: UUID_1,
        method: "uat",
      }),
    ).toEqual({
      outcome: "fixed",
      product_release_id: UUID_1,
      method: "uat",
    });

    expect(
      SupportTicketFixVerificationCreateSchema.parse({
        outcome: "not_fixed",
      }),
    ).toEqual({
      outcome: "not_fixed",
    });

    expect(
      SupportTicketFixVerificationCreateSchema.parse({
        outcome: "not_fixed",
        reason: "  Vẫn tái hiện lỗi trên staging  ",
      }),
    ).toEqual({
      outcome: "not_fixed",
      reason: "Vẫn tái hiện lỗi trên staging",
    });
  });

  it("rejects extra fields, invalid outcome/method, client timestamps, blank/oversized/null-byte reasons", () => {
    const badPayloads: unknown[] = [
      {},
      { outcome: "fixed" },
      { outcome: "fixed", product_release_id: "not-a-uuid", method: "uat" },
      { outcome: "fixed", product_release_id: UUID_1, method: "manual" },
      { outcome: "fixed", product_release_id: UUID_1, method: "uat", verified_at: "2026-12-31T00:00:00Z" },
      { outcome: "fixed", product_release_id: UUID_1, method: "uat", reason: "extra" },
      { outcome: "fixed", product_release_id: UUID_1, method: "uat", deployment_record_id: UUID_2 },
      { outcome: "not_fixed", product_release_id: UUID_1 },
      { outcome: "not_fixed", method: "smoke" },
      { outcome: "not_fixed", reason: "   " },
      { outcome: "not_fixed", reason: "x".repeat(SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS + 1) },
      { outcome: "not_fixed", reason: "bad\u0000reason" },
      { outcome: "unknown" },
    ];
    for (const payload of badPayloads) {
      expect(SupportTicketFixVerificationCreateSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("validates GET and POST response DTOs with strict fields", () => {
    const fixedRecord = {
      id: UUID_3,
      seq: 1,
      outcome: "fixed" as const,
      product_release_id: UUID_1,
      deployment_record_id: UUID_2,
      release_version: "1.2.3",
      target_sha: "a".repeat(40),
      release_manifest_digest: `sha256:${"b".repeat(64)}`,
      deployed_at: "2026-12-31T01:00:00.000Z",
      method: "smoke" as const,
      reason: null,
      verified_by_github_user_id: 900000001,
      verified_at: "2026-12-31T02:00:00.000Z",
    };

    const getRes = SupportTicketFixVerificationGetResponseSchema.parse({
      ticket_id: UUID_1,
      latest: fixedRecord,
      effective: true,
      invalid_reason: null,
      eligible_releases: [
        {
          product_release_id: UUID_1,
          deployment_record_id: UUID_2,
          release_version: "1.2.3",
          target_sha: "a".repeat(40),
          release_manifest_digest: `sha256:${"b".repeat(64)}`,
          deployed_at: "2026-12-31T01:00:00.000Z",
        },
      ],
      requiresHuman: true,
    });
    expect(getRes.effective).toBe(true);
    expect(SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT).toBe(20);

    const postRes = SupportTicketFixVerificationCreateResponseSchema.parse({
      ticket_id: UUID_1,
      verification: fixedRecord,
      effective: true,
      invalid_reason: null,
      requiresHuman: true,
    });
    expect(postRes.requiresHuman).toBe(true);
    expect(SUPPORT_FIX_VERIFICATION_CONFLICT_CODES).toContain("newer_deployment_required");
  });
});
