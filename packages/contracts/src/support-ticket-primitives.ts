import { z } from "zod";

/**
 * Shared primitive constants and enum schemas for support tickets.
 * Kept separate from `support-ticket.ts` to avoid circular imports with
 * `support-severity.ts` and `support-ticket-sla.ts`.
 */

export const SUPPORT_TICKET_TITLE_MAX_CHARS = 200;
export const SUPPORT_TICKET_DESCRIPTION_MAX_CHARS = 8000;

export const SupportTicketKindSchema = z.enum(["bug", "question", "feature"]);
export type SupportTicketKind = z.infer<typeof SupportTicketKindSchema>;

export const SupportTicketStatusSchema = z.enum(["open", "triaged", "closed"]);
export type SupportTicketStatus = z.infer<typeof SupportTicketStatusSchema>;
