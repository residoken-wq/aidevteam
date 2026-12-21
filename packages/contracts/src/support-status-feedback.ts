import { z } from "zod";
import { rejectNullBytes } from "./common";
import { canonicalJson, sha256Hex } from "./github-issue";
import { SupportSemverSchema } from "./support-registry";
import {
  SupportTicketKindSchema,
  SupportTicketStatusSchema,
  type SupportTicketKind,
} from "./support-ticket";

/**
 * Pure deterministic support ticket status feedback drafter (P8-10A).
 * - Draft only (`requiresHuman: true`), never sends notifications or calls AI/network/DB.
 * - Hard rule: never emits `"fixed"` (`fixed_in_release`) unless both `release` and `verification`
 *   evidence are present and `verified_at >= deployed_at`.
 */

export const SUPPORT_FEEDBACK_TICKET_ID_MAX_CHARS = 128;
export const SUPPORT_FEEDBACK_VERSION_MAX_CHARS = 64;
export const SUPPORT_FEEDBACK_TIMESTAMP_MAX_CHARS = 64;
export const SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS = 1000;

export const SUPPORT_FEEDBACK_LOCALES = ["vi", "en"] as const;
export const SupportFeedbackLocaleSchema = z.enum(SUPPORT_FEEDBACK_LOCALES);
export type SupportFeedbackLocale = z.infer<typeof SupportFeedbackLocaleSchema>;

export const SUPPORT_FEEDBACK_VERIFICATION_METHODS = [
  "uat",
  "smoke",
  "user_confirmed",
] as const;
export const SupportFeedbackVerificationMethodSchema = z.enum(
  SUPPORT_FEEDBACK_VERIFICATION_METHODS,
);
export type SupportFeedbackVerificationMethod = z.infer<
  typeof SupportFeedbackVerificationMethodSchema
>;

export const SUPPORT_FEEDBACK_MESSAGE_KINDS = [
  "acknowledged",
  "in_progress",
  "fix_pending_release",
  "fixed",
  "closed",
] as const;
export const SupportFeedbackMessageKindSchema = z.enum(SUPPORT_FEEDBACK_MESSAGE_KINDS);
export type SupportFeedbackMessageKind = z.infer<typeof SupportFeedbackMessageKindSchema>;

export const SUPPORT_FEEDBACK_CLAIMS = [
  "ticket_received",
  "ticket_triaged",
  "investigation_in_progress",
  "request_under_review",
  "fix_pending_release",
  "fixed_in_release",
  "verified_after_deploy",
  "ticket_closed",
  "workaround_included",
] as const;
export const SupportFeedbackClaimSchema = z.enum(SUPPORT_FEEDBACK_CLAIMS);
export type SupportFeedbackClaim = z.infer<typeof SupportFeedbackClaimSchema>;

export const SUPPORT_FEEDBACK_BLOCKED_REASONS = [
  "fixed_requires_deploy_evidence",
  "fixed_requires_verification",
  "verification_before_deploy",
] as const;
export const SupportFeedbackBlockedReasonSchema = z.enum(
  SUPPORT_FEEDBACK_BLOCKED_REASONS,
);
export type SupportFeedbackBlockedReason = z.infer<
  typeof SupportFeedbackBlockedReasonSchema
>;

const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

function isValidIsoTimestamp(value: string): boolean {
  const match = ISO_DATETIME_REGEX.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return false;
  }

  if (match[8] !== "Z") {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }

  return Number.isFinite(Date.parse(value));
}

const IsoTimestampSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "timestamp is required")
        .max(
          SUPPORT_FEEDBACK_TIMESTAMP_MAX_CHARS,
          `timestamp: at most ${SUPPORT_FEEDBACK_TIMESTAMP_MAX_CHARS} characters`,
        )
        .refine(
          isValidIsoTimestamp,
          "timestamp must be a valid ISO-8601 datetime with timezone (e.g. Z or +07:00)",
        ),
    ),
);

export const SupportFeedbackTicketSchema = z
  .object({
    id: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .min(1, "ticket.id is required")
            .max(
              SUPPORT_FEEDBACK_TICKET_ID_MAX_CHARS,
              `ticket.id: at most ${SUPPORT_FEEDBACK_TICKET_ID_MAX_CHARS} characters`,
            ),
        ),
    ),
    status: SupportTicketStatusSchema,
    kind: SupportTicketKindSchema,
    locale: SupportFeedbackLocaleSchema,
  })
  .strict();

export type SupportFeedbackTicket = z.infer<typeof SupportFeedbackTicketSchema>;

export const SupportFeedbackReleaseEvidenceSchema = z
  .object({
    version: rejectNullBytes(
      SupportSemverSchema.pipe(
        z
          .string()
          .max(
            SUPPORT_FEEDBACK_VERSION_MAX_CHARS,
            `release.version: at most ${SUPPORT_FEEDBACK_VERSION_MAX_CHARS} characters`,
          ),
      ),
    ),
    target_sha: rejectNullBytes(
      z
        .string()
        .regex(/^[0-9a-f]{40}$/, "release.target_sha must be 40 lowercase hex characters"),
    ),
    deployed_at: IsoTimestampSchema,
  })
  .strict();

export type SupportFeedbackReleaseEvidence = z.infer<
  typeof SupportFeedbackReleaseEvidenceSchema
>;

export const SupportFeedbackVerificationEvidenceSchema = z
  .object({
    verified_by_github_user_id: z
      .number()
      .int("verified_by_github_user_id must be an integer")
      .positive("verified_by_github_user_id must be positive")
      .max(Number.MAX_SAFE_INTEGER, "verified_by_github_user_id exceeds safe integer range"),
    verified_at: IsoTimestampSchema,
    method: SupportFeedbackVerificationMethodSchema,
  })
  .strict();

export type SupportFeedbackVerificationEvidence = z.infer<
  typeof SupportFeedbackVerificationEvidenceSchema
>;

export const SupportFeedbackEvidenceSchema = z
  .object({
    release: SupportFeedbackReleaseEvidenceSchema.optional(),
    verification: SupportFeedbackVerificationEvidenceSchema.optional(),
    workaround_text: rejectNullBytes(
      z
        .string()
        .max(
          SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS,
          `workaround_text: at most ${SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS} characters`,
        ),
    ).optional(),
  })
  .strict();

export type SupportFeedbackEvidence = z.infer<typeof SupportFeedbackEvidenceSchema>;

export const DraftStatusFeedbackInputSchema = z
  .object({
    ticket: SupportFeedbackTicketSchema,
    evidence: SupportFeedbackEvidenceSchema.optional(),
  })
  .strict();

export type DraftStatusFeedbackInput = z.input<typeof DraftStatusFeedbackInputSchema>;

export const DraftStatusFeedbackOutputSchema = z
  .object({
    messageKind: SupportFeedbackMessageKindSchema,
    subject: z.string().min(1),
    body: z.string().min(1),
    claims: z.array(SupportFeedbackClaimSchema),
    blocked: z.array(SupportFeedbackBlockedReasonSchema),
    requiresHuman: z.literal(true),
  })
  .strict();

export type DraftStatusFeedbackOutput = z.infer<typeof DraftStatusFeedbackOutputSchema>;

export const SupportTicketStatusFeedbackQuerySchema = z
  .object({
    locale: SupportFeedbackLocaleSchema.default("vi"),
  })
  .strict();

export type SupportTicketStatusFeedbackQuery = z.infer<
  typeof SupportTicketStatusFeedbackQuerySchema
>;

export const SupportTicketStatusFeedbackResponseSchema = DraftStatusFeedbackOutputSchema.extend({
  draftSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "draftSha256 must be 64 lowercase hex characters"),
  generatedAt: z
    .string()
    .min(1)
    .max(64)
    .refine((v) => Number.isFinite(Date.parse(v)), "generatedAt must be a valid ISO timestamp"),
}).strict();

export type SupportTicketStatusFeedbackResponse = z.infer<
  typeof SupportTicketStatusFeedbackResponseSchema
>;

export const SupportTicketStatusFeedbackPublishBodySchema = z
  .object({
    locale: SupportFeedbackLocaleSchema,
    messageKind: SupportFeedbackMessageKindSchema,
    expectedDraftSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "expectedDraftSha256 must be 64 lowercase hex characters"),
  })
  .strict();

export type SupportTicketStatusFeedbackPublishBody = z.infer<
  typeof SupportTicketStatusFeedbackPublishBodySchema
>;

export const SupportTicketStatusFeedbackPublishResponseSchema = z
  .object({
    messageId: z.string().uuid(),
    conversationId: z.string().uuid(),
    ticketId: z.string().uuid(),
    locale: SupportFeedbackLocaleSchema,
    messageKind: SupportFeedbackMessageKindSchema,
    draftSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "draftSha256 must be 64 lowercase hex characters"),
    publishedAt: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "publishedAt must be a valid ISO timestamp"),
    publishedByGithubUserId: z.number().int().positive(),
  })
  .strict();

export type SupportTicketStatusFeedbackPublishResponse = z.infer<
  typeof SupportTicketStatusFeedbackPublishResponseSchema
>;

/**
 * Computes the canonical SHA-256 hex digest of a pure drafted status feedback output (P8-10C).
 * Used to verify the human operator is publishing the exact draft they reviewed.
 */
export function canonicalStatusFeedbackDraftSha256(
  draft: DraftStatusFeedbackOutput,
): string {
  const parsed = DraftStatusFeedbackOutputSchema.parse(draft);
  return sha256Hex(canonicalJson(parsed));
}

type TemplateKey =
  | "acknowledged"
  | "in_progress_bug"
  | "in_progress_other"
  | "fix_pending_release"
  | "fixed"
  | "closed";

interface FeedbackTemplate {
  readonly subject: string;
  readonly body: string;
}

const FEEDBACK_TEMPLATES: Record<SupportFeedbackLocale, Record<TemplateKey, FeedbackTemplate>> = {
  vi: {
    acknowledged: {
      subject: "Đã tiếp nhận yêu cầu hỗ trợ",
      body: "Chúng tôi đã tiếp nhận yêu cầu hỗ trợ của bạn và đưa vào hàng đợi kiểm tra. Chúng tôi sẽ cập nhật khi có tiến triển mới.",
    },
    in_progress_bug: {
      subject: "Yêu cầu hỗ trợ đang được xử lý",
      body: "Đội ngũ kỹ thuật đang kiểm tra và xử lý yêu cầu bạn đã báo cáo. Chúng tôi sẽ thông báo ngay khi bản cập nhật được phát hành và kiểm chứng đầy đủ.",
    },
    in_progress_other: {
      subject: "Yêu cầu hỗ trợ đang được xem xét",
      body: "Yêu cầu của bạn đã được phân loại và đang được đội ngũ phụ trách xem xét. Chúng tôi sẽ phản hồi khi có kết quả tiếp theo.",
    },
    fix_pending_release: {
      subject: "Cập nhật tiến độ xử lý: đang chờ hoàn tất phát hành và kiểm chứng",
      body: "Quá trình xử lý đang tiếp tục và bản cập nhật hiện chưa hoàn tất đầy đủ điều kiện phát hành và kiểm chứng trên môi trường thực tế. Chúng tôi sẽ thông báo lại sau khi quá trình phát hành và kiểm chứng hoàn tất.",
    },
    fixed: {
      subject: "Sự cố đã được khắc phục và kiểm chứng",
      body: "Bản cập nhật khắc phục sự cố bạn báo cáo đã được phát hành và kiểm chứng thành công sau khi triển khai. Nếu bạn vẫn gặp trở ngại tương tự, vui lòng phản hồi lại để chúng tôi kiểm tra tiếp.",
    },
    closed: {
      subject: "Yêu cầu hỗ trợ đã được đóng",
      body: "Yêu cầu hỗ trợ của bạn đã hoàn tất trao đổi và được chuyển sang trạng thái đóng. Nếu bạn cần hỗ trợ thêm, vui lòng mở yêu cầu mới.",
    },
  },
  en: {
    acknowledged: {
      subject: "Support request received",
      body: "We have received your support request and placed it in our review queue. We will share an update once there is new progress.",
    },
    in_progress_bug: {
      subject: "Support request in progress",
      body: "Our engineering team is actively investigating and working on your report. We will update you once an update is deployed and verified.",
    },
    in_progress_other: {
      subject: "Support request under review",
      body: "Your request has been triaged and is currently under review by our team. We will follow up when we have an update.",
    },
    fix_pending_release: {
      subject: "Status update: fix pending verified release",
      body: "Work on your report is ongoing, and the update has not yet completed both deployment and post-deploy verification. We will follow up once deployment and verification are complete.",
    },
    fixed: {
      subject: "Issue fixed and verified",
      body: "A fix for your reported issue has been deployed and verified after release. If you still experience the same issue, please reply so we can investigate further.",
    },
    closed: {
      subject: "Support request closed",
      body: "Your support request has been completed and marked as closed. If you need further assistance, please open a new request.",
    },
  },
};

const WORKAROUND_HEADINGS: Record<SupportFeedbackLocale, string> = {
  vi: "Hướng dẫn tạm thời / Lưu ý:",
  en: "Workaround / Notes:",
};

/**
 * Strips ANSI escape sequences and C0/C1 control characters (preserving `\n`),
 * normalizes `\r\n` to `\n`, trims whitespace, and caps at 1000 characters.
 */
export function sanitizeWorkaroundText(raw: string): string {
  let result = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);

    if (code === 0x1b) {
      const next = raw.charCodeAt(i + 1);
      if (next === 0x5b) {
        // Skip CSI escape sequence: ESC [ ... final byte (0x40..0x7E)
        i += 2;
        while (i < raw.length) {
          const c = raw.charCodeAt(i);
          if (c >= 0x40 && c <= 0x7e) break;
          i += 1;
        }
        continue;
      }
      if (next === 0x5d) {
        // Skip OSC escape sequence: ESC ] ... BEL or ST (ESC \)
        i += 2;
        while (i < raw.length) {
          const c = raw.charCodeAt(i);
          if (c === 0x07) break;
          if (c === 0x1b && raw.charCodeAt(i + 1) === 0x5c) {
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      continue;
    }

    if (code === 0x0d) {
      if (raw.charCodeAt(i + 1) === 0x0a) {
        i += 1;
      }
      result += "\n";
      continue;
    }

    if (code === 0x0a) {
      result += "\n";
      continue;
    }

    if (code === 0x09) {
      result += " ";
      continue;
    }

    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }

    result += raw[i]!;
  }

  return result.trim().slice(0, SUPPORT_FEEDBACK_WORKAROUND_MAX_CHARS);
}

interface ResolutionPlan {
  readonly messageKind: SupportFeedbackMessageKind;
  readonly templateKey: TemplateKey;
  readonly claims: SupportFeedbackClaim[];
  readonly blocked: SupportFeedbackBlockedReason[];
}

function resolveFeedbackPlan(
  status: z.infer<typeof SupportTicketStatusSchema>,
  kind: SupportTicketKind,
  evidence: SupportFeedbackEvidence | undefined,
): ResolutionPlan {
  const release = evidence?.release;
  const verification = evidence?.verification;
  const hasRelease = release !== undefined;
  const hasVerification = verification !== undefined;

  if (hasRelease && hasVerification) {
    const deployedAtMs = Date.parse(release.deployed_at);
    const verifiedAtMs = Date.parse(verification.verified_at);

    if (verifiedAtMs >= deployedAtMs) {
      const claims: SupportFeedbackClaim[] = ["fixed_in_release", "verified_after_deploy"];
      if (status === "closed") {
        claims.push("ticket_closed");
      }
      return {
        messageKind: "fixed",
        templateKey: "fixed",
        claims,
        blocked: [],
      };
    }

    return {
      messageKind: "fix_pending_release",
      templateKey: "fix_pending_release",
      claims: ["fix_pending_release"],
      blocked: ["verification_before_deploy"],
    };
  }

  if (hasRelease && !hasVerification) {
    return {
      messageKind: "fix_pending_release",
      templateKey: "fix_pending_release",
      claims: ["fix_pending_release"],
      blocked: ["fixed_requires_verification"],
    };
  }

  if (!hasRelease && hasVerification) {
    return {
      messageKind: "fix_pending_release",
      templateKey: "fix_pending_release",
      claims: ["fix_pending_release"],
      blocked: ["fixed_requires_deploy_evidence"],
    };
  }

  if (status === "closed") {
    if (kind === "question" || kind === "feature") {
      return {
        messageKind: "closed",
        templateKey: "closed",
        claims: ["ticket_closed"],
        blocked: [],
      };
    }

    return {
      messageKind: "in_progress",
      templateKey: "in_progress_bug",
      claims: ["investigation_in_progress"],
      blocked: ["fixed_requires_deploy_evidence", "fixed_requires_verification"],
    };
  }

  if (status === "triaged") {
    if (kind === "bug") {
      return {
        messageKind: "in_progress",
        templateKey: "in_progress_bug",
        claims: ["ticket_triaged", "investigation_in_progress"],
        blocked: [],
      };
    }

    return {
      messageKind: "in_progress",
      templateKey: "in_progress_other",
      claims: ["ticket_triaged", "request_under_review"],
      blocked: [],
    };
  }

  return {
    messageKind: "acknowledged",
    templateKey: "acknowledged",
    claims: ["ticket_received"],
    blocked: [],
  };
}

/**
 * Pure deterministic drafter for end-user ticket status feedback (draft only, `requiresHuman: true`).
 * Never emits `"fixed"` (`fixed_in_release`) without both deploy evidence and post-deploy verification.
 */
export function draftStatusFeedback(
  input: DraftStatusFeedbackInput,
): DraftStatusFeedbackOutput {
  const parsed = DraftStatusFeedbackInputSchema.parse(input);
  const { ticket, evidence } = parsed;

  const plan = resolveFeedbackPlan(ticket.status, ticket.kind, evidence);
  const template = FEEDBACK_TEMPLATES[ticket.locale][plan.templateKey];
  const claims: SupportFeedbackClaim[] = [...plan.claims];

  let body = template.body;
  if (evidence?.workaround_text !== undefined) {
    const cleanedWorkaround = sanitizeWorkaroundText(evidence.workaround_text);
    if (cleanedWorkaround.length > 0) {
      body = `${body}\n\n${WORKAROUND_HEADINGS[ticket.locale]}\n${cleanedWorkaround}`;
      claims.push("workaround_included");
    }
  }

  return DraftStatusFeedbackOutputSchema.parse({
    messageKind: plan.messageKind,
    subject: template.subject,
    body,
    claims,
    blocked: plan.blocked,
    requiresHuman: true,
  });
}
