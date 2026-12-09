import { z } from "zod";
import { rejectNullBytes } from "./common";
import {
  findDuplicateCandidates,
  FindDuplicateCandidatesOutputSchema,
  SUPPORT_DUPLICATE_MAX_TICKETS,
  SupportDuplicateCandidateTicketSchema,
} from "./support-duplicates";
import {
  suggestSeverity,
  SupportSeverityInputSchema,
  SupportSeveritySuggestionSchema,
} from "./support-severity";
import {
  draftStatusFeedback,
  DraftStatusFeedbackOutputSchema,
  SupportFeedbackLocaleSchema,
} from "./support-status-feedback";
import {
  draftEngineeringTaskFromTicket,
  SUPPORT_TASK_BRIDGE_WARNINGS,
  SupportTaskDraftRequesterSchema,
  SupportTaskDraftSchema,
  SupportTaskDraftTicketSchema,
} from "./support-task-bridge";
import { SupportTicketStatusSchema } from "./support-ticket";
import { SupportTriageOutputSchema, triageSupportReport } from "./support-triage";

/**
 * Read-only Support Suggestion Bundle contracts (P8-11A).
 * - Pure composition of existing P8-05A..P8-10A exported functions (no duplicated business logic).
 * - Advisory only (`requiresHuman` is always `true`): never writes DB, creates tasks, sends messages, or calls AI/network.
 * - No `node:*` imports (safe for both browser and server bundles).
 */

const BoundedCreatedAtSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1, "created_at is required").max(64))
    .refine((v) => Number.isFinite(Date.parse(v)), "created_at must be a valid ISO timestamp"),
);

export const SupportJourneyTicketSchema = z
  .object({
    ...SupportTaskDraftTicketSchema.shape,
    status: SupportTicketStatusSchema,
    has_evidence: z.boolean().default(false),
    created_at: BoundedCreatedAtSchema.optional(),
  })
  .strict();

export type SupportJourneyTicket = z.input<typeof SupportJourneyTicketSchema>;

export const SupportJourneySeveritySignalsSchema = SupportSeverityInputSchema.pick({
  affected_users_estimate: true,
  data_loss_reported: true,
  security_reported: true,
  workaround_available: true,
  production: true,
  payment_or_billing: true,
}).strict();

export type SupportJourneySeveritySignals = z.infer<typeof SupportJourneySeveritySignalsSchema>;

export const SupportSuggestionBundleInputSchema = z
  .object({
    ticket: SupportJourneyTicketSchema,
    candidates: z
      .array(SupportDuplicateCandidateTicketSchema)
      .max(
        SUPPORT_DUPLICATE_MAX_TICKETS,
        `candidates: at most ${SUPPORT_DUPLICATE_MAX_TICKETS} items`,
      )
      .default([]),
    severity_signals: SupportJourneySeveritySignalsSchema.optional(),
    requested_by: SupportTaskDraftRequesterSchema,
    locale: SupportFeedbackLocaleSchema,
  })
  .strict();

export type SupportSuggestionBundleInput = z.input<typeof SupportSuggestionBundleInputSchema>;

export const SUPPORT_JOURNEY_WARNINGS = [
  ...SUPPORT_TASK_BRIDGE_WARNINGS,
  "task_draft_role_denied",
  "security_ticket_never_grouped",
  "triage_escalated",
  "status_feedback_blocked",
] as const;

export type SupportJourneyWarning = (typeof SUPPORT_JOURNEY_WARNINGS)[number];
export const SupportJourneyWarningSchema = z.enum(SUPPORT_JOURNEY_WARNINGS);

export const SupportSuggestionBundleOutputSchema = z
  .object({
    triage: SupportTriageOutputSchema,
    duplicates: FindDuplicateCandidatesOutputSchema,
    severity: SupportSeveritySuggestionSchema,
    task_draft: SupportTaskDraftSchema.nullable(),
    task_draft_denied_reason: z.literal("role_not_allowed").nullable(),
    status_feedback: DraftStatusFeedbackOutputSchema,
    requiresHuman: z.literal(true),
    warnings: z.array(SupportJourneyWarningSchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.task_draft === null && val.task_draft_denied_reason === null) {
      ctx.addIssue({
        code: "custom",
        path: ["task_draft_denied_reason"],
        message: "task_draft_denied_reason is required when task_draft is null",
      });
    }
    if (val.task_draft !== null && val.task_draft_denied_reason !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["task_draft_denied_reason"],
        message: "task_draft_denied_reason must be null when task_draft is present",
      });
    }
  });

export type SupportSuggestionBundleOutput = z.infer<typeof SupportSuggestionBundleOutputSchema>;

function assertBundleInvariants(params: {
  isSecurityTicket: boolean;
  duplicates: z.infer<typeof FindDuplicateCandidatesOutputSchema>;
  severity: z.infer<typeof SupportSeveritySuggestionSchema>;
  statusFeedback: z.infer<typeof DraftStatusFeedbackOutputSchema>;
}): void {
  const { isSecurityTicket, duplicates, severity, statusFeedback } = params;

  if (isSecurityTicket) {
    if (duplicates.candidates.length > 0 || !duplicates.reasons.includes("security_never_grouped")) {
      throw new Error(
        "Security invariant violated: security tickets must never suggest duplicate candidates",
      );
    }
    if (severity.suggested !== "SEV1" && severity.suggested !== "SEV2") {
      throw new Error(
        "Security invariant violated: security tickets must have suggested severity >= SEV2",
      );
    }
  }

  if (statusFeedback.messageKind === "fixed") {
    throw new Error(
      "Status feedback invariant violated: read-only bundle must never emit 'fixed' without release and verification evidence",
    );
  }
}

/**
 * Builds a deterministic, read-only support suggestion bundle by composing existing pure functions:
 * triage -> duplicates -> severity -> task draft -> status feedback draft.
 * Uses each module's default thresholds/SLA targets (currently REQUIRES_OWNER_APPROVAL).
 */
export function buildSupportSuggestionBundle(
  input: SupportSuggestionBundleInput,
): SupportSuggestionBundleOutput {
  const parsed = SupportSuggestionBundleInputSchema.parse(input);
  const { ticket, candidates, severity_signals: severitySignals, requested_by: requestedBy, locale } =
    parsed;

  // 1. Triage classification (P8-05A)
  const triage = triageSupportReport({
    text: `${ticket.title}\n${ticket.description}`,
    hasEvidence: ticket.has_evidence,
    product: ticket.product,
    locale,
  });

  // 2. Duplicate detection within the same product (P8-07A, default threshold)
  const isSecurityBySignal = severitySignals?.security_reported === true;
  const duplicates = findDuplicateCandidates({
    ticket: {
      id: ticket.id,
      product: ticket.product,
      title: ticket.title,
      description: ticket.description,
      kind: isSecurityBySignal ? "security" : ticket.kind,
      triage_category: triage.category,
      release_version: ticket.release_version,
      status: ticket.status,
      ...(ticket.created_at !== undefined ? { created_at: ticket.created_at } : {}),
    },
    candidates,
  });

  // 3. Severity & SLA suggestion (P8-09A, default SLA targets)
  const severity = suggestSeverity({
    kind: ticket.kind,
    triage_category: triage.category,
    title: ticket.title,
    description: ticket.description,
    ...severitySignals,
  });

  // 4. Engineering task draft (P8-08A, RBAC role check + untrusted content isolation)
  const taskDraftResult = draftEngineeringTaskFromTicket({
    ticket: {
      id: ticket.id,
      product: ticket.product,
      kind: ticket.kind,
      title: ticket.title,
      description: ticket.description,
      ...(ticket.release_version !== undefined ? { release_version: ticket.release_version } : {}),
    },
    triage_category: triage.category,
    severity: severity.suggested,
    requested_by: requestedBy,
  });

  // 5. Status feedback draft for current ticket state without release/verification evidence (P8-10A)
  const statusFeedback = draftStatusFeedback({
    ticket: {
      id: ticket.id,
      status: ticket.status,
      kind: ticket.kind,
      locale,
    },
  });

  const isSecurityTicket = triage.category === "security" || isSecurityBySignal;
  assertBundleInvariants({
    isSecurityTicket,
    duplicates,
    severity,
    statusFeedback,
  });

  const warnings = new Set<SupportJourneyWarning>();
  if (triage.escalate) {
    warnings.add("triage_escalated");
  }
  if (duplicates.reasons.includes("security_never_grouped")) {
    warnings.add("security_ticket_never_grouped");
  }
  if (taskDraftResult.ok) {
    for (const warning of taskDraftResult.warnings) {
      warnings.add(warning);
    }
  } else {
    warnings.add("task_draft_role_denied");
  }
  if (statusFeedback.blocked.length > 0) {
    warnings.add("status_feedback_blocked");
  }

  return SupportSuggestionBundleOutputSchema.parse({
    triage,
    duplicates,
    severity,
    task_draft: taskDraftResult.ok ? taskDraftResult.draft : null,
    task_draft_denied_reason: taskDraftResult.ok ? null : taskDraftResult.reason,
    status_feedback: statusFeedback,
    requiresHuman: true,
    warnings: [...warnings],
  });
}
