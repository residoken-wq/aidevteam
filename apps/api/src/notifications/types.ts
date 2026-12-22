import {
  OrgTimezoneSchema,
  redact,
  RUN_ALERT_RULES,
  type ApprovalCommandEnvironment,
  type RunAlertRule,
} from "@aidevteam/contracts";
import { z } from "zod";

export const NOTIFICATION_CHANNEL = "email" as const;
export type NotificationChannel = typeof NOTIFICATION_CHANNEL;

export const NOTIFICATION_EVENT_KINDS = [
  "release_approval_recorded",
  "release_approval_rejected",
  "hotfix_opened",
  "run_alert_firing",
  "daily_digest",
] as const;
export type NotificationEventKind = (typeof NOTIFICATION_EVENT_KINDS)[number];

const DigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .nullable();

const EnvironmentSchema = z.enum(["uat", "production"]).nullable();

const OrgSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/);

const SafeUrlSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((u) => /^https:\/\/[^\s@]+$/.test(u), "comment_url must be an https URL without credentials");

const IsoTimestampSchema = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), "timestamp must be a valid ISO timestamp");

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
    project_slug: OrgSlugSchema,
    hotfix_id: z.string().uuid(),
    incident_id: z.string().regex(/^INC-[0-9]{8}-[0-9]{3}$/),
    severity: z.enum(["SEV1", "SEV2"]),
    opened_by_github_user_id: z.number().int().positive(),
    occurred_at: IsoTimestampSchema,
  })
  .strict();

export const RunAlertFiringPayloadSchema = z
  .object({
    org_slug: OrgSlugSchema,
    rule: z.enum(RUN_ALERT_RULES),
    value: z.number().finite(),
    threshold: z.number().finite(),
    window: z.literal("24h"),
    evaluated_at: IsoTimestampSchema,
  })
  .strict();

export const DailyDigestPayloadSchema = z
  .object({
    org_slug: OrgSlugSchema,
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    timezone: OrgTimezoneSchema.optional(),
    runs: z
      .object({
        succeeded: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        cancelled: z.number().int().nonnegative(),
      })
      .strict(),
    approvals: z
      .object({
        uat: z.number().int().nonnegative(),
        production: z.number().int().nonnegative(),
        rejected: z.number().int().nonnegative(),
      })
      .strict(),
    hotfixes_opened: z.number().int().nonnegative(),
    trains: z
      .object({
        open: z.number().int().nonnegative(),
        manifest_attached: z.number().int().nonnegative(),
        by_window: z
          .array(
            z
              .object({
                train_window: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
                open: z.number().int().nonnegative(),
                manifest_attached: z.number().int().nonnegative(),
              })
              .strict(),
          )
          .optional(),
      })
      .strict(),
    alerts_firing: z.array(z.enum(RUN_ALERT_RULES)),
  })
  .strict();

export type ApprovalRecordedPayload = z.infer<typeof ApprovalRecordedPayloadSchema>;
export type ApprovalRejectedPayload = z.infer<typeof ApprovalRejectedPayloadSchema>;
export type HotfixOpenedPayload = z.infer<typeof HotfixOpenedPayloadSchema>;
export type RunAlertFiringPayload = z.infer<typeof RunAlertFiringPayloadSchema>;
export type DailyDigestPayload = z.infer<typeof DailyDigestPayloadSchema>;

export type EnqueueNotificationInput =
  | {
      orgId: string | null;
      eventKind: "release_approval_recorded";
      environment: ApprovalCommandEnvironment | null;
      digest: string | null;
      approverGithubUserId: number | null;
      commentUrl: string;
      occurredAt?: Date;
      dedupeKey?: string | null;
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
      dedupeKey?: string | null;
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
      dedupeKey?: string | null;
    }
  | {
      orgId: string;
      eventKind: "run_alert_firing";
      orgSlug: string;
      rule: RunAlertRule;
      value: number;
      threshold: number;
      window: "24h";
      evaluatedAt: Date;
      dedupeKey: string;
    }
  | {
      orgId: string;
      eventKind: "daily_digest";
      orgSlug: string;
      date: string;
      timezone?: string;
      runs: {
        succeeded: number;
        failed: number;
        cancelled: number;
      };
      approvals: {
        uat: number;
        production: number;
        rejected: number;
      };
      hotfixesOpened: number;
      trains: {
        open: number;
        manifestAttached: number;
        byWindow?: Array<{
          trainWindow: string;
          open: number;
          manifestAttached: number;
        }>;
      };
      alertsFiring: RunAlertRule[];
      dedupeKey: string;
    };

export function sanitizeOutboxReason(raw: string): string {
  const cleaned = redact(raw).replace(/[\r\n\0]+/g, " ").trim();
  return (cleaned || "rejected").slice(0, 64);
}
