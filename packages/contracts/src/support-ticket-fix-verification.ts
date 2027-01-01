import { z } from "zod";
import { rejectNullBytes } from "./common";
import { SupportSemverSchema } from "./support-registry";
import {
  SupportFeedbackVerificationMethodSchema,
  type SupportFeedbackVerificationMethod,
} from "./support-status-feedback";

/**
 * Contracts for post-deploy bug fix verifications on support tickets (TICKET-FIXED-1).
 * Pure Zod schemas & constants only (no `node:*` imports; safe for both browser and server bundles).
 * Confirming a fix only unlocks the `"fixed"` status-feedback draft; it never auto-sends or closes tickets.
 */

export const SUPPORT_FIX_VERIFICATION_OUTCOMES = ["fixed", "not_fixed"] as const;
export type SupportFixVerificationOutcome = (typeof SUPPORT_FIX_VERIFICATION_OUTCOMES)[number];
export const SupportFixVerificationOutcomeSchema = z.enum(SUPPORT_FIX_VERIFICATION_OUTCOMES);

export const SUPPORT_FIX_VERIFICATION_INVALID_REASONS = [
  "not_fixed",
  "deployment_withdrawn",
  "older_release_deployed",
  "verification_before_deploy",
] as const;
export type SupportFixVerificationInvalidReason =
  (typeof SUPPORT_FIX_VERIFICATION_INVALID_REASONS)[number];
export const SupportFixVerificationInvalidReasonSchema = z.enum(
  SUPPORT_FIX_VERIFICATION_INVALID_REASONS,
);

export const SUPPORT_FIX_VERIFICATION_CONFLICT_CODES = [
  "deployment_withdrawn",
  "older_release_deployed",
  "newer_deployment_required",
] as const;
export type SupportFixVerificationConflictCode =
  (typeof SUPPORT_FIX_VERIFICATION_CONFLICT_CODES)[number];

export const SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS = 500;
export const SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT = 20;

const IsoTimestampStringSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => Number.isFinite(Date.parse(v)), "timestamp must be a valid ISO timestamp");

const FixVerificationReasonSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "reason must not be blank")
        .max(
          SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS,
          `reason: at most ${SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS} characters`,
        ),
    ),
);

export const SupportTicketFixVerificationFixedCreateSchema = z
  .object({
    outcome: z.literal("fixed"),
    product_release_id: z.string().uuid(),
    method: SupportFeedbackVerificationMethodSchema,
  })
  .strict();

export const SupportTicketFixVerificationNotFixedCreateSchema = z
  .object({
    outcome: z.literal("not_fixed"),
    reason: FixVerificationReasonSchema.optional(),
  })
  .strict();

export const SupportTicketFixVerificationCreateSchema = z.discriminatedUnion("outcome", [
  SupportTicketFixVerificationFixedCreateSchema,
  SupportTicketFixVerificationNotFixedCreateSchema,
]);

export type SupportTicketFixVerificationCreateInput = z.input<
  typeof SupportTicketFixVerificationCreateSchema
>;
export type SupportTicketFixVerificationCreate = z.infer<
  typeof SupportTicketFixVerificationCreateSchema
>;

export const SupportTicketEligibleReleaseSchema = z
  .object({
    product_release_id: z.string().uuid(),
    deployment_record_id: z.string().uuid(),
    release_version: SupportSemverSchema,
    target_sha: z.string().regex(/^[0-9a-f]{40}$/, "target_sha must be 40 lowercase hex characters"),
    release_manifest_digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/, "release_manifest_digest must be sha256:<64hex>"),
    deployed_at: IsoTimestampStringSchema,
  })
  .strict();

export type SupportTicketEligibleRelease = z.infer<typeof SupportTicketEligibleReleaseSchema>;

export const SupportTicketFixVerificationRecordSchema = z
  .object({
    id: z.string().uuid(),
    seq: z.number().int().positive(),
    outcome: SupportFixVerificationOutcomeSchema,
    product_release_id: z.string().uuid().nullable(),
    deployment_record_id: z.string().uuid().nullable(),
    release_version: SupportSemverSchema.nullable(),
    target_sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "target_sha must be 40 lowercase hex characters")
      .nullable(),
    release_manifest_digest: z
      .string()
      .regex(/^sha256:[0-9a-f]{64}$/, "release_manifest_digest must be sha256:<64hex>")
      .nullable(),
    deployed_at: IsoTimestampStringSchema.nullable(),
    method: SupportFeedbackVerificationMethodSchema.nullable(),
    reason: z.string().max(SUPPORT_FIX_VERIFICATION_REASON_MAX_CHARS).nullable(),
    verified_by_github_user_id: z.number().int().positive(),
    verified_at: IsoTimestampStringSchema,
  })
  .strict();

export type SupportTicketFixVerificationRecord = z.infer<
  typeof SupportTicketFixVerificationRecordSchema
>;

export const SupportTicketFixVerificationGetResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    latest: SupportTicketFixVerificationRecordSchema.nullable(),
    effective: z.boolean(),
    invalid_reason: SupportFixVerificationInvalidReasonSchema.nullable(),
    eligible_releases: z
      .array(SupportTicketEligibleReleaseSchema)
      .max(SUPPORT_FIX_VERIFICATION_ELIGIBLE_RELEASES_LIMIT),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketFixVerificationGetResponse = z.infer<
  typeof SupportTicketFixVerificationGetResponseSchema
>;

export const SupportTicketFixVerificationCreateResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    verification: SupportTicketFixVerificationRecordSchema,
    effective: z.boolean(),
    invalid_reason: SupportFixVerificationInvalidReasonSchema.nullable(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketFixVerificationCreateResponse = z.infer<
  typeof SupportTicketFixVerificationCreateResponseSchema
>;

export type { SupportFeedbackVerificationMethod };
