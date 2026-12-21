import { z } from "zod";
import { SupportAdminTicketSchema } from "./support-ticket";

/**
 * Contracts for manual human-confirmed Support Ticket duplicate linking (P8-07C).
 * Pure Zod schemas & pure helpers only (no `node:*` imports; safe for both browser and server bundles).
 * Advisory policy (D-2026-12-20-10): linking never auto-closes, auto-merges, or mutates ticket status.
 */

export const SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS = 80;
export const SUPPORT_DUPLICATE_BACKLINKS_MAX = 50;

export function truncateDuplicateTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
}

export const SupportTicketDuplicateSummarySchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().min(1).max(SUPPORT_DUPLICATE_TITLE_SUMMARY_MAX_CHARS),
  })
  .strict();

export type SupportTicketDuplicateSummary = z.infer<typeof SupportTicketDuplicateSummarySchema>;

export const SupportAdminTicketDetailSchema = SupportAdminTicketSchema.extend({
  duplicateOf: SupportTicketDuplicateSummarySchema.nullable(),
  duplicates: z.array(SupportTicketDuplicateSummarySchema).max(SUPPORT_DUPLICATE_BACKLINKS_MAX),
}).strict();

export type SupportAdminTicketDetail = z.infer<typeof SupportAdminTicketDetailSchema>;

export const SupportTicketDuplicateLinkPutSchema = z
  .object({
    duplicateOfTicketId: z.string().uuid(),
  })
  .strict();

export type SupportTicketDuplicateLinkPutInput = z.input<
  typeof SupportTicketDuplicateLinkPutSchema
>;
export type SupportTicketDuplicateLinkPut = z.infer<typeof SupportTicketDuplicateLinkPutSchema>;

export const SupportTicketDuplicateLinkResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    duplicateOf: SupportTicketDuplicateSummarySchema,
    linked_by_github_user_id: z.number().int().positive(),
    created_at: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "created_at must be a valid ISO timestamp"),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketDuplicateLinkResponse = z.infer<
  typeof SupportTicketDuplicateLinkResponseSchema
>;

export const SupportTicketDuplicateUnlinkResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    removed: z.boolean(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketDuplicateUnlinkResponse = z.infer<
  typeof SupportTicketDuplicateUnlinkResponseSchema
>;
