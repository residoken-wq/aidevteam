import { z } from "zod";
import { SupportSuggestionBundleOutputSchema } from "./support-journey";

/**
 * Read-only Support Ticket Suggestions Response schema (P8-07B).
 * Wraps the P8-11A SupportSuggestionBundleOutputSchema with ticket_id, generated_at, and requiresHuman: true.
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
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketSuggestionsResponse = z.infer<
  typeof SupportTicketSuggestionsResponseSchema
>;
