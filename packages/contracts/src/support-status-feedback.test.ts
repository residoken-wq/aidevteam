import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as barrel from "./index";
import {
  canonicalStatusFeedbackDraftSha256,
  draftStatusFeedback,
  DraftStatusFeedbackInputSchema,
  DraftStatusFeedbackOutputSchema,
  sanitizeWorkaroundText,
  SUPPORT_FEEDBACK_BLOCKED_REASONS,
  SUPPORT_FEEDBACK_CLAIMS,
  SUPPORT_FEEDBACK_MESSAGE_KINDS,
  SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS,
  SupportTicketStatusFeedbackPublishBodySchema,
  SupportTicketStatusFeedbackPublishResponseSchema,
} from "./support-status-feedback";

const VALID_SHA = "0123456789abcdef0123456789abcdef01234567";
const DEPLOYED_AT = "2026-12-08T10:00:00.000Z";
const VERIFIED_AFTER_AT = "2026-12-08T10:15:00.000Z";
const VERIFIED_BEFORE_AT = "2026-12-08T09:59:59.000Z";

function makeRelease(overrides: Partial<{ version: string; target_sha: string; deployed_at: string }> = {}) {
  return {
    version: overrides.version ?? "1.2.3",
    target_sha: overrides.target_sha ?? VALID_SHA,
    deployed_at: overrides.deployed_at ?? DEPLOYED_AT,
  };
}

function makeVerification(
  overrides: Partial<{
    verified_by_github_user_id: number;
    verified_at: string;
    method: "uat" | "smoke" | "user_confirmed";
  }> = {},
) {
  return {
    verified_by_github_user_id: overrides.verified_by_github_user_id ?? 900000001,
    verified_at: overrides.verified_at ?? VERIFIED_AFTER_AT,
    method: overrides.method ?? ("uat" as const),
  };
}

describe("support-status-feedback (P8-10A)", () => {
  describe("hard rule: no false 'fixed' until deployed and verified", () => {
    it("emits 'fixed' with fixed_in_release when release and post-deploy verification are both present (vi)", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "550e8400-e29b-41d4-a716-446655440000",
          status: "closed",
          kind: "bug",
          locale: "vi",
        },
        evidence: {
          release: makeRelease(),
          verification: makeVerification({ method: "uat" }),
        },
      });

      expect(DraftStatusFeedbackOutputSchema.parse(result)).toEqual(result);
      expect(result.messageKind).toBe("fixed");
      expect(result.claims).toContain("fixed_in_release");
      expect(result.claims).toContain("verified_after_deploy");
      expect(result.claims).toContain("ticket_closed");
      expect(result.blocked).toEqual([]);
      expect(result.requiresHuman).toBe(true);
      expect(result.subject).toContain("khắc phục");
      expect(result.body).toContain("kiểm chứng");
    });

    it("emits 'fixed' in English when verified_at equals deployed_at and status is triaged", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "ticket-002",
          status: "triaged",
          kind: "bug",
          locale: "en",
        },
        evidence: {
          release: makeRelease({ deployed_at: DEPLOYED_AT }),
          verification: makeVerification({ verified_at: DEPLOYED_AT, method: "smoke" }),
        },
      });

      expect(result.messageKind).toBe("fixed");
      expect(result.claims).toEqual(["fixed_in_release", "verified_after_deploy"]);
      expect(result.blocked).toEqual([]);
      expect(result.requiresHuman).toBe(true);
      expect(result.subject).toBe("Issue fixed and verified");
      expect(result.body).toContain("deployed and verified");
    });

    it("compares timestamps accurately across timezone offsets", () => {
      const equalInstant = draftStatusFeedback({
        ticket: { id: "t-tz-eq", status: "closed", kind: "bug", locale: "en" },
        evidence: {
          release: makeRelease({ deployed_at: "2026-12-08T10:00:00Z" }),
          verification: makeVerification({
            verified_at: "2026-12-08T17:00:00+07:00",
            method: "user_confirmed",
          }),
        },
      });
      expect(equalInstant.messageKind).toBe("fixed");
      expect(equalInstant.blocked).toEqual([]);

      const earlierInstant = draftStatusFeedback({
        ticket: { id: "t-tz-lt", status: "closed", kind: "bug", locale: "en" },
        evidence: {
          release: makeRelease({ deployed_at: "2026-12-08T10:00:00Z" }),
          verification: makeVerification({ verified_at: "2026-12-08T16:59:59+07:00" }),
        },
      });
      expect(earlierInstant.messageKind).toBe("fix_pending_release");
      expect(earlierInstant.blocked).toEqual(["verification_before_deploy"]);
      expect(earlierInstant.claims).not.toContain("fixed_in_release");
    });

    it("blocks 'fixed' and downgrades when release evidence is missing", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "ticket-no-release",
          status: "closed",
          kind: "bug",
          locale: "vi",
        },
        evidence: {
          verification: makeVerification(),
        },
      });

      expect(result.messageKind).toBe("fix_pending_release");
      expect(result.blocked).toEqual(["fixed_requires_deploy_evidence"]);
      expect(result.claims).not.toContain("fixed_in_release");
      expect(result.claims).not.toContain("ticket_closed");
      expect(result.requiresHuman).toBe(true);
      expect(result.body.toLowerCase()).not.toContain("đã sửa");
      expect(result.body.toLowerCase()).not.toContain("fixed");
    });

    it("blocks 'fixed' and downgrades when verification evidence is missing", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "ticket-no-verification",
          status: "closed",
          kind: "bug",
          locale: "en",
        },
        evidence: {
          release: makeRelease(),
        },
      });

      expect(result.messageKind).toBe("fix_pending_release");
      expect(result.blocked).toEqual(["fixed_requires_verification"]);
      expect(result.claims).not.toContain("fixed_in_release");
      expect(result.claims).not.toContain("ticket_closed");
      expect(result.requiresHuman).toBe(true);
      expect(result.body.toLowerCase()).not.toContain("fixed");
    });

    it("blocks 'fixed' and 'closed' for a closed bug with neither release nor verification", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "ticket-closed-bug-no-evidence",
          status: "closed",
          kind: "bug",
          locale: "vi",
        },
      });

      expect(result.messageKind).toBe("in_progress");
      expect(result.blocked).toEqual([
        "fixed_requires_deploy_evidence",
        "fixed_requires_verification",
      ]);
      expect(result.claims).not.toContain("fixed_in_release");
      expect(result.claims).not.toContain("ticket_closed");
      expect(result.requiresHuman).toBe(true);
      expect(result.body.toLowerCase()).not.toContain("đã sửa");
    });

    it("blocks 'fixed' when verification occurred before deploy", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "ticket-verified-before-deploy",
          status: "closed",
          kind: "bug",
          locale: "vi",
        },
        evidence: {
          release: makeRelease({ deployed_at: DEPLOYED_AT }),
          verification: makeVerification({ verified_at: VERIFIED_BEFORE_AT }),
        },
      });

      expect(result.messageKind).toBe("fix_pending_release");
      expect(result.blocked).toEqual(["verification_before_deploy"]);
      expect(result.claims).not.toContain("fixed_in_release");
      expect(result.claims).not.toContain("ticket_closed");
      expect(result.requiresHuman).toBe(true);
    });
  });

  describe("ticket status and kind transitions", () => {
    it("emits 'acknowledged' for open tickets without release/verification evidence (vi & en)", () => {
      const viResult = draftStatusFeedback({
        ticket: { id: "t-open-vi", status: "open", kind: "bug", locale: "vi" },
      });
      const enResult = draftStatusFeedback({
        ticket: { id: "t-open-en", status: "open", kind: "question", locale: "en" },
      });

      expect(viResult.messageKind).toBe("acknowledged");
      expect(viResult.claims).toEqual(["ticket_received"]);
      expect(viResult.blocked).toEqual([]);
      expect(viResult.requiresHuman).toBe(true);

      expect(enResult.messageKind).toBe("acknowledged");
      expect(enResult.claims).toEqual(["ticket_received"]);
      expect(enResult.blocked).toEqual([]);
      expect(enResult.requiresHuman).toBe(true);
    });

    it("emits 'in_progress' for triaged tickets without evidence", () => {
      const bugResult = draftStatusFeedback({
        ticket: { id: "t-triaged-bug", status: "triaged", kind: "bug", locale: "en" },
      });
      const featureResult = draftStatusFeedback({
        ticket: { id: "t-triaged-feat", status: "triaged", kind: "feature", locale: "vi" },
      });

      expect(bugResult.messageKind).toBe("in_progress");
      expect(bugResult.claims).toEqual(["ticket_triaged", "investigation_in_progress"]);
      expect(bugResult.blocked).toEqual([]);

      expect(featureResult.messageKind).toBe("in_progress");
      expect(featureResult.claims).toEqual(["ticket_triaged", "request_under_review"]);
      expect(featureResult.blocked).toEqual([]);
    });

    it("allows 'closed' only for closed question/feature tickets without conflicting fix evidence", () => {
      const closedQuestion = draftStatusFeedback({
        ticket: { id: "t-q-closed", status: "closed", kind: "question", locale: "vi" },
      });
      const closedFeature = draftStatusFeedback({
        ticket: { id: "t-f-closed", status: "closed", kind: "feature", locale: "en" },
      });

      expect(closedQuestion.messageKind).toBe("closed");
      expect(closedQuestion.claims).toEqual(["ticket_closed"]);
      expect(closedQuestion.blocked).toEqual([]);
      expect(closedQuestion.requiresHuman).toBe(true);

      expect(closedFeature.messageKind).toBe("closed");
      expect(closedFeature.claims).toEqual(["ticket_closed"]);
      expect(closedFeature.blocked).toEqual([]);
      expect(closedFeature.requiresHuman).toBe(true);
    });

    it("does not emit 'closed' for open or triaged question/feature tickets, and blocks partial fix evidence", () => {
      const openQuestion = draftStatusFeedback({
        ticket: { id: "t-q-open", status: "open", kind: "question", locale: "en" },
      });
      expect(openQuestion.messageKind).toBe("acknowledged");
      expect(openQuestion.claims).not.toContain("ticket_closed");

      const partialFeature = draftStatusFeedback({
        ticket: { id: "t-f-partial", status: "closed", kind: "feature", locale: "en" },
        evidence: { release: makeRelease() },
      });
      expect(partialFeature.messageKind).toBe("fix_pending_release");
      expect(partialFeature.blocked).toEqual(["fixed_requires_verification"]);
      expect(partialFeature.claims).not.toContain("ticket_closed");
    });

    it("handles empty evidence object identically to omitted evidence", () => {
      const withOmitted = draftStatusFeedback({
        ticket: { id: "t-empty-ev", status: "open", kind: "bug", locale: "vi" },
      });
      const withEmpty = draftStatusFeedback({
        ticket: { id: "t-empty-ev", status: "open", kind: "bug", locale: "vi" },
        evidence: {},
      });
      expect(withEmpty).toEqual(withOmitted);
    });

    it("downgrades triaged tickets with incomplete or pre-deploy evidence", () => {
      const triagedReleaseOnly = draftStatusFeedback({
        ticket: { id: "t-tr-rel", status: "triaged", kind: "bug", locale: "vi" },
        evidence: { release: makeRelease() },
      });
      expect(triagedReleaseOnly.messageKind).toBe("fix_pending_release");
      expect(triagedReleaseOnly.blocked).toEqual(["fixed_requires_verification"]);

      const triagedVerifiedOnly = draftStatusFeedback({
        ticket: { id: "t-tr-ver", status: "triaged", kind: "bug", locale: "en" },
        evidence: { verification: makeVerification() },
      });
      expect(triagedVerifiedOnly.messageKind).toBe("fix_pending_release");
      expect(triagedVerifiedOnly.blocked).toEqual(["fixed_requires_deploy_evidence"]);
    });
  });

  describe("strict schema validation, SHA format, timestamps, and null bytes", () => {
    it("rejects malformed target_sha values (uppercase, short, long, non-hex)", () => {
      const badShas = [
        "A".repeat(40),
        "0123456789abcdef0123456789abcdef0123456",
        "0123456789abcdef0123456789abcdef012345678",
        "g123456789abcdef0123456789abcdef01234567",
      ];

      for (const badSha of badShas) {
        expect(() =>
          draftStatusFeedback({
            ticket: { id: "t-bad-sha", status: "closed", kind: "bug", locale: "en" },
            evidence: {
              release: makeRelease({ target_sha: badSha }),
              verification: makeVerification(),
            },
          }),
        ).toThrow();
      }
    });

    it("rejects invalid ISO timestamps and impossible calendar dates", () => {
      const badTimestamps = [
        "2026-12-08",
        "2026-12-08T10:00:00",
        "2026-02-30T10:00:00Z",
        "not-a-timestamp",
      ];

      for (const badTs of badTimestamps) {
        expect(() =>
          draftStatusFeedback({
            ticket: { id: "t-bad-ts", status: "closed", kind: "bug", locale: "en" },
            evidence: {
              release: makeRelease({ deployed_at: badTs }),
            },
          }),
        ).toThrow();

        expect(() =>
          draftStatusFeedback({
            ticket: { id: "t-bad-vts", status: "closed", kind: "bug", locale: "en" },
            evidence: {
              verification: makeVerification({ verified_at: badTs }),
            },
          }),
        ).toThrow();
      }
    });

    it("rejects invalid verified_by_github_user_id and verification method", () => {
      for (const badId of [0, -1, 1.5, Number.NaN]) {
        expect(() =>
          draftStatusFeedback({
            ticket: { id: "t-bad-uid", status: "triaged", kind: "bug", locale: "en" },
            evidence: {
              verification: makeVerification({ verified_by_github_user_id: badId }),
            },
          }),
        ).toThrow();
      }

      expect(() =>
        DraftStatusFeedbackInputSchema.parse({
          ticket: { id: "t-bad-method", status: "triaged", kind: "bug", locale: "en" },
          evidence: {
            verification: {
              verified_by_github_user_id: 900000001,
              verified_at: VERIFIED_AFTER_AT,
              method: "manual_guess",
            },
          },
        }),
      ).toThrow();
    });

    it("rejects null bytes (\\u0000) in any string field", () => {
      const payloads = [
        {
          ticket: { id: "t-\u0000-1", status: "open", kind: "bug", locale: "vi" },
        },
        {
          ticket: { id: "t-1", status: "open", kind: "bug", locale: "vi" },
          evidence: {
            release: makeRelease({ version: "1.0.0\u0000" }),
          },
        },
        {
          ticket: { id: "t-1", status: "open", kind: "bug", locale: "vi" },
          evidence: {
            release: makeRelease({ target_sha: `${"a".repeat(39)}\u0000` }),
          },
        },
        {
          ticket: { id: "t-1", status: "open", kind: "bug", locale: "vi" },
          evidence: {
            workaround_text: "Thử tải lại trang\u0000",
          },
        },
      ];

      for (const payload of payloads) {
        expect(() => DraftStatusFeedbackInputSchema.parse(payload)).toThrow();
      }
    });

    it("enforces .strict() and rejects unknown properties including PII fields", () => {
      expect(() =>
        DraftStatusFeedbackInputSchema.parse({
          ticket: {
            id: "t-1",
            status: "open",
            kind: "bug",
            locale: "vi",
            reporter_name: "Học viên Test 01",
            email: "test01@example.com",
          },
        }),
      ).toThrow();

      expect(() =>
        DraftStatusFeedbackInputSchema.parse({
          ticket: { id: "t-1", status: "open", kind: "bug", locale: "vi" },
          extraField: "unexpected",
        }),
      ).toThrow();
    });
  });

  describe("workaround sanitization, template safety, and determinism", () => {
    it("trims and strips ANSI/control characters from workaround_text while preserving valid text", () => {
      const cleaned = sanitizeWorkaroundText("  \u0007Bước 1:\u001b[31m Tải lại trang\u0008\r\nBước 2: Đăng nhập lại\u007f  ");
      expect(cleaned).toBe("Bước 1: Tải lại trang\nBước 2: Đăng nhập lại");

      const result = draftStatusFeedback({
        ticket: { id: "t-wa", status: "triaged", kind: "bug", locale: "vi" },
        evidence: {
          workaround_text: "  \u0007Tạm thời đăng xuất rồi đăng nhập lại\u001b[0m  ",
        },
      });

      expect(result.claims).toContain("workaround_included");
      expect(result.body).toContain("Tạm thời đăng xuất rồi đăng nhập lại");
      const hasDisallowedControlChar = Array.from(result.body).some((ch) => {
        const code = ch.charCodeAt(0);
        return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
      });
      expect(hasDisallowedControlChar).toBe(false);
    });

    it("omits workaround section when workaround_text contains only whitespace/control chars", () => {
      const result = draftStatusFeedback({
        ticket: { id: "t-wa-empty", status: "triaged", kind: "bug", locale: "en" },
        evidence: {
          workaround_text: "  \u0007\u001b[31m\u0008  ",
        },
      });

      expect(result.claims).not.toContain("workaround_included");
      expect(result.body).not.toContain("Workaround");
    });

    it("rejects workaround_text exceeding 1000 characters", () => {
      const tooLong = "a".repeat(SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS + 1);
      expect(() =>
        draftStatusFeedback({
          ticket: { id: "t-wa-long", status: "triaged", kind: "bug", locale: "en" },
          evidence: {
            workaround_text: tooLong,
          },
        }),
      ).toThrow();
    });

    it("never leaks arbitrary input strings (ticket.id, release version, sha, user id) into subject/body", () => {
      const result = draftStatusFeedback({
        ticket: {
          id: "INJECT-CANARY-Học viên Test 01-test01@example.com",
          status: "closed",
          kind: "bug",
          locale: "vi",
        },
        evidence: {
          release: makeRelease({
            version: "99.88.77-canary",
            target_sha: "deadbeef".repeat(5),
          }),
          verification: makeVerification({
            verified_by_github_user_id: 900000123,
          }),
        },
      });

      expect(result.subject).not.toContain("INJECT-CANARY");
      expect(result.body).not.toContain("INJECT-CANARY");
      expect(result.body).not.toContain("Học viên Test 01");
      expect(result.body).not.toContain("example.com");
      expect(result.body).not.toContain("99.88.77-canary");
      expect(result.body).not.toContain("deadbeef");
      expect(result.body).not.toContain("900000123");
    });

    it("never promises a fix date / ETA in any message kind or locale", () => {
      const cases = [
        { ticket: { id: "t1", status: "open" as const, kind: "bug" as const, locale: "vi" as const } },
        { ticket: { id: "t2", status: "open" as const, kind: "bug" as const, locale: "en" as const } },
        { ticket: { id: "t3", status: "triaged" as const, kind: "bug" as const, locale: "vi" as const } },
        { ticket: { id: "t4", status: "triaged" as const, kind: "bug" as const, locale: "en" as const } },
        { ticket: { id: "t5", status: "closed" as const, kind: "bug" as const, locale: "vi" as const }, evidence: { release: makeRelease() } },
        { ticket: { id: "t6", status: "closed" as const, kind: "bug" as const, locale: "en" as const }, evidence: { release: makeRelease() } },
        { ticket: { id: "t7", status: "closed" as const, kind: "question" as const, locale: "vi" as const } },
        { ticket: { id: "t8", status: "closed" as const, kind: "feature" as const, locale: "en" as const } },
      ];

      const forbiddenEtaRegex = /\b(tomorrow|next week|within \d+|eta|ngày mai|tuần sau|hôm nay|sẽ xong trước)\b/i;
      for (const c of cases) {
        const out = draftStatusFeedback(c);
        expect(out.requiresHuman).toBe(true);
        expect(out.subject).not.toMatch(forbiddenEtaRegex);
        expect(out.body).not.toMatch(forbiddenEtaRegex);
      }
    });

    it("is strictly deterministic across repeated invocations", () => {
      const input = {
        ticket: { id: "t-det", status: "closed" as const, kind: "bug" as const, locale: "vi" as const },
        evidence: {
          release: makeRelease(),
          verification: makeVerification(),
          workaround_text: "  Xóa cache trình duyệt  ",
        },
      };

      const first = draftStatusFeedback(input);
      const second = draftStatusFeedback(input);
      expect(second).toEqual(first);
    });

    it("stays pure (no node:* imports, no network/AI/child_process) and is exported from index barrel", () => {
      const source = readFileSync(
        path.resolve(__dirname, "./support-status-feedback.ts"),
        "utf8",
      );
      expect(source).not.toMatch(/from\s+["']node:/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/child_process/);

      expect(barrel.draftStatusFeedback).toBe(draftStatusFeedback);
      expect(barrel.canonicalStatusFeedbackDraftSha256).toBe(canonicalStatusFeedbackDraftSha256);
      expect(barrel.SUPPORT_FEEDBACK_MESSAGE_KINDS).toEqual(SUPPORT_FEEDBACK_MESSAGE_KINDS);
      expect(barrel.SUPPORT_FEEDBACK_CLAIMS).toEqual(SUPPORT_FEEDBACK_CLAIMS);
      expect(barrel.SUPPORT_FEEDBACK_BLOCKED_REASONS).toEqual(SUPPORT_FEEDBACK_BLOCKED_REASONS);
    });
  });

  describe("publish schemas and canonicalStatusFeedbackDraftSha256 (P8-10C)", () => {
    it("computes deterministic 64-char hex SHA-256 and changes when draft fields change", () => {
      const viDraft = draftStatusFeedback({
        ticket: { id: "t-sha", status: "open", kind: "bug", locale: "vi" },
      });
      const enDraft = draftStatusFeedback({
        ticket: { id: "t-sha", status: "open", kind: "bug", locale: "en" },
      });

      const sha1 = canonicalStatusFeedbackDraftSha256(viDraft);
      const sha2 = canonicalStatusFeedbackDraftSha256(viDraft);
      const shaEn = canonicalStatusFeedbackDraftSha256(enDraft);

      expect(sha1).toMatch(/^[0-9a-f]{64}$/);
      expect(sha2).toBe(sha1);
      expect(shaEn).not.toBe(sha1);
    });

    it("rejects free-form subject/body in SupportTicketStatusFeedbackPublishBodySchema", () => {
      const validSha = "a".repeat(64);
      expect(
        SupportTicketStatusFeedbackPublishBodySchema.safeParse({
          locale: "vi",
          messageKind: "acknowledged",
          expectedDraftSha256: validSha,
        }).success,
      ).toBe(true);

      expect(
        SupportTicketStatusFeedbackPublishBodySchema.safeParse({
          locale: "vi",
          messageKind: "acknowledged",
          expectedDraftSha256: validSha,
          subject: "custom",
          body: "custom",
        }).success,
      ).toBe(false);

      expect(
        SupportTicketStatusFeedbackPublishBodySchema.safeParse({
          locale: "vi",
          messageKind: "acknowledged",
          expectedDraftSha256: "not-hex",
        }).success,
      ).toBe(false);
    });

    it("validates SupportTicketStatusFeedbackPublishResponseSchema", () => {
      expect(
        SupportTicketStatusFeedbackPublishResponseSchema.safeParse({
          messageId: "11111111-1111-4111-8111-111111111111",
          conversationId: "22222222-2222-4222-8222-222222222222",
          ticketId: "33333333-3333-4333-8333-333333333333",
          locale: "vi",
          messageKind: "acknowledged",
          draftSha256: "b".repeat(64),
          publishedAt: "2026-12-20T10:00:00.000Z",
          publishedByGithubUserId: 900000001,
        }).success,
      ).toBe(true);
    });
  });
});
