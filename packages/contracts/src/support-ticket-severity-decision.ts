import { z } from "zod";
import {
  SupportSeverityOverrideInputSchema,
  SupportSeveritySchema,
  SupportSlaTargetSchema,
} from "./support-severity";

/**
 * Contracts for persisting a human severity decision on a support ticket (P8-09B).
 * The system suggestion (P8-09A `suggestSeverity`) is recomputed on the server; the client only sends
 * the selected severity and a reason. The decider identity comes from the session, never from the body.
 * Pure Zod schemas only (no `node:*` imports; safe for both browser and server bundles).
 */

/** Severities a human may select for a security ticket (floor SEV2, fail closed). */
export const SUPPORT_SECURITY_SEVERITY_FLOOR = ["SEV1", "SEV2"] as const;

export const SupportTicketSeverityDecisionCreateSchema = SupportSeverityOverrideInputSchema.omit({
  github_user_id: true,
});

export type SupportTicketSeverityDecisionCreateInput = z.input<
  typeof SupportTicketSeverityDecisionCreateSchema
>;

export const SupportTicketSeverityDecisionSchema = z
  .object({
    suggested: SupportSeveritySchema,
    selected: SupportSeveritySchema,
    overridden: z.boolean(),
    reason: z.string().min(1).max(500),
    sla_targets: SupportSlaTargetSchema,
    hotfix_eligible: z.boolean(),
    decided_by_github_user_id: z.number().int().positive(),
    decided_at: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => Number.isFinite(Date.parse(v)), "decided_at must be a valid ISO timestamp"),
  })
  .strict();

export type SupportTicketSeverityDecision = z.infer<typeof SupportTicketSeverityDecisionSchema>;

export const SupportTicketSeverityDecisionResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    decision: SupportTicketSeverityDecisionSchema,
    requiresHuman: z.literal(true),
  })
  .strict();

export type SupportTicketSeverityDecisionResponse = z.infer<
  typeof SupportTicketSeverityDecisionResponseSchema
>;
