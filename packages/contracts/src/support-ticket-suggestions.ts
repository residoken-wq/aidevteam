import { z } from "zod";
import { SupportSuggestionBundleOutputSchema } from "./support-journey";
import { SupportTicketSeverityDecisionSchema } from "./support-ticket-severity-decision";
import { SupportTicketLinkedTaskSchema } from "./support-ticket-task";

/**
 * Read-only Support Ticket Suggestions Response schema (P8-07B / P8-08B / P8-09B).
 * Wraps the P8-11A SupportSuggestionBundleOutputSchema with ticket_id, generated_at, linked_task, the latest human severity_decision, and requiresHuman: true.
 * No `node:*` imports (safe for both browser and server bundles).
 */
export const SupportTicketSuggestionsResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    generated_at: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "generated_at must be a valid ISO timestamp"),
    bundle: SupportSuggestionBundleOutputSchema,
    linked_task: SupportTicketLinkedTaskSchema.nullable().default(null),
    severity_decision: SupportTicketSeverityDecisionSchema.nullable().default(null),
    support_answer_enabled: z.boolean().optional(),
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketSuggestionsResponse = z.infer<
  typeof SupportTicketSuggestionsResponseSchema
>;
