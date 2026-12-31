import { z } from "zod";
import { rejectNullBytes } from "./common";
import { SupportTicketStatusSchema, type SupportTicketStatus } from "./support-ticket";

/**
 * Contracts for support ticket status transitions (open | triaged | closed) (TICKET-STATUS-1).
 * Pure Zod schemas only (no `node:*` imports; safe for both browser and server bundles).
 */

export const SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS = 5;
export const SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS = 500;

/**
 * Single authoritative transition table for support tickets:
 * open -> triaged | closed, triaged -> closed | open, closed -> open (reopen).
 */
export const SUPPORT_TICKET_STATUS_TRANSITIONS: Readonly<
  Record<SupportTicketStatus, readonly SupportTicketStatus[]>
> = {
  open: ["triaged", "closed"],
  triaged: ["closed", "open"],
  closed: ["open"],
};

export function isAllowedTicketStatusTransition(
  from: SupportTicketStatus,
  to: SupportTicketStatus,
): boolean {
  return SUPPORT_TICKET_STATUS_TRANSITIONS[from].includes(to);
}

const StatusChangeReasonSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(
          SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS,
          `reason: at least ${SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS} characters`,
        )
        .max(
          SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS,
          `reason: at most ${SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS} characters`,
        ),
    ),
);

export const SupportTicketStatusChangeSchema = z
  .object({
    from: SupportTicketStatusSchema,
    to: SupportTicketStatusSchema,
    reason: StatusChangeReasonSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!isAllowedTicketStatusTransition(val.from, val.to)) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: "invalid_ticket_transition",
        params: { problem: "invalid_ticket_transition" },
      });
    }
  });

export type SupportTicketStatusChangeInput = z.input<typeof SupportTicketStatusChangeSchema>;
export type SupportTicketStatusChange = z.infer<typeof SupportTicketStatusChangeSchema>;

export const SupportTicketStatusChangeResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    from: SupportTicketStatusSchema,
    to: SupportTicketStatusSchema,
    status: SupportTicketStatusSchema,
    closed_at: z.string().nullable(),
    reason: z
      .string()
      .min(SUPPORT_TICKET_STATUS_CHANGE_REASON_MIN_CHARS)
      .max(SUPPORT_TICKET_STATUS_CHANGE_REASON_MAX_CHARS),
    changed_by_github_user_id: z.number().int().positive(),
    changed_at: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "changed_at must be a valid ISO timestamp"),
  })
  .strict();

export type SupportTicketStatusChangeResponse = z.infer<
  typeof SupportTicketStatusChangeResponseSchema
>;
