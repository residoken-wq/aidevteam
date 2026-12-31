import { z } from "zod";
import { rejectNullBytes } from "./common";
import { HOTFIX_STATES } from "./hotfix";

/**
 * Contracts for linking SEV1/SEV2 support tickets to opened hotfixes (TICKET-HOTFIX-1).
 * Pure Zod schemas & constants only (no `node:*` imports; safe for both browser and server bundles).
 * Linking a ticket never opens, transitions, or approves a hotfix.
 */

export const SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX = /^INC-\d{8}-\d{3}$/;

export const SupportTicketHotfixSeveritySchema = z.enum(["SEV1", "SEV2"]);
export type SupportTicketHotfixSeverity = z.infer<typeof SupportTicketHotfixSeveritySchema>;

export const SupportTicketHotfixStateSchema = z.enum(HOTFIX_STATES);
export type SupportTicketHotfixState = z.infer<typeof SupportTicketHotfixStateSchema>;

export const SupportTicketHotfixSummarySchema = z
  .object({
    incident_id: z
      .string()
      .regex(SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX, "incident_id must match INC-YYYYMMDD-NNN"),
    severity: SupportTicketHotfixSeveritySchema,
    state: SupportTicketHotfixStateSchema,
  })
  .strict();

export type SupportTicketHotfixSummary = z.infer<typeof SupportTicketHotfixSummarySchema>;

export const SupportTicketHotfixLinkCreateSchema = z
  .object({
    incident_id: rejectNullBytes(
      z
        .string()
        .transform((v) => v.trim())
        .pipe(
          z
            .string()
            .regex(
              SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX,
              "incident_id must match INC-YYYYMMDD-NNN",
            ),
        ),
    ),
  })
  .strict();

export type SupportTicketHotfixLinkCreateInput = z.input<
  typeof SupportTicketHotfixLinkCreateSchema
>;
export type SupportTicketHotfixLinkCreate = z.infer<typeof SupportTicketHotfixLinkCreateSchema>;

export const SupportTicketHotfixLinkResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    hotfix_id: z.string().uuid(),
    hotfix: SupportTicketHotfixSummarySchema,
    created: z.boolean(),
    linked_by_github_user_id: z.number().int().positive(),
    created_at: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "created_at must be a valid ISO timestamp"),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketHotfixLinkResponse = z.infer<
  typeof SupportTicketHotfixLinkResponseSchema
>;

export const SupportTicketHotfixUnlinkResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    hotfix_id: z.string().uuid(),
    incident_id: z
      .string()
      .regex(SUPPORT_TICKET_HOTFIX_INCIDENT_ID_REGEX, "incident_id must match INC-YYYYMMDD-NNN"),
    removed: z.literal(true),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketHotfixUnlinkResponse = z.infer<
  typeof SupportTicketHotfixUnlinkResponseSchema
>;
