import { redact, type ApprovalCommandEnvironment } from "@aidevteam/contracts";
import { z } from "zod";

export const NOTIFICATION_CHANNEL = "email" as const;
export type NotificationChannel = typeof NOTIFICATION_CHANNEL;

export const NOTIFICATION_EVENT_KINDS = [
  "release_approval_recorded",
  "release_approval_rejected",
  "hotfix_opened",
] as const;
export type NotificationEventKind = (typeof NOTIFICATION_EVENT_KINDS)[number];

const DigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .nullable();

const EnvironmentSchema = z.enum(["uat", "production"]).nullable();

const SafeUrlSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((u) => /^https:\/\/[^\s@]+$/.test(u), "comment_url must be an https URL without credentials");

const IsoTimestampSchema = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "occurred_at must be a valid ISO timestamp");

export const ApprovalRecordedPayloadSchema = z
  .object({
    environment: EnvironmentSchema,
    digest: DigestSchema,
    approver_github_user_id: z.number().int().positive().nullable(),
    comment_url: SafeUrlSchema,
    occurred_at: IsoTimestampSchema,
  })
  .strict();

export const ApprovalRejectedPayloadSchema = z
  .object({
    environment: EnvironmentSchema,
    digest: DigestSchema,
    approver_github_user_id: z.number().int().positive().nullable(),
    comment_url: SafeUrlSchema,
    reason: z.string().min(1).max(64),
    occurred_at: IsoTimestampSchema,
  })
  .strict();

export const HotfixOpenedPayloadSchema = z
  .object({
    project_id: z.string().uuid(),
    project_slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    hotfix_id: z.string().uuid(),
    incident_id: z.string().regex(/^INC-[0-9]{8}-[0-9]{3}$/),
    severity: z.enum(["SEV1", "SEV2"]),
    opened_by_github_user_id: z.number().int().positive(),
    occurred_at: IsoTimestampSchema,
  })
  .strict();

export type ApprovalRecordedPayload = z.infer<typeof ApprovalRecordedPayloadSchema>;
export type ApprovalRejectedPayload = z.infer<typeof ApprovalRejectedPayloadSchema>;
export type HotfixOpenedPayload = z.infer<typeof HotfixOpenedPayloadSchema>;

export type EnqueueNotificationInput =
  | {
      orgId: string | null;
      eventKind: "release_approval_recorded";
      environment: ApprovalCommandEnvironment | null;
      digest: string | null;
      approverGithubUserId: number | null;
      commentUrl: string;
      occurredAt?: Date;
    }
  | {
      orgId: string | null;
      eventKind: "release_approval_rejected";
      environment: ApprovalCommandEnvironment | null;
      digest: string | null;
      approverGithubUserId: number | null;
      commentUrl: string;
      reason: string;
      occurredAt?: Date;
    }
  | {
      orgId: string | null;
      eventKind: "hotfix_opened";
      projectId: string;
      projectSlug: string;
      hotfixId: string;
      incidentId: string;
      severity: "SEV1" | "SEV2";
      openedByGithubUserId: number;
      occurredAt?: Date;
    };

export function sanitizeOutboxReason(raw: string): string {
  const cleaned = redact(raw).replace(/[\r\n\0]+/g, " ").trim();
  return (cleaned || "rejected").slice(0, 64);
}
