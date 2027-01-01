import { z } from "zod";
import { rejectNullBytes } from "./common";
import {
  DEFAULT_SUPPORT_SLA_TARGETS,
  SupportSeveritySchema,
  SupportSlaTargetSchema,
} from "./support-severity";
import { SupportTicketStatusSchema } from "./support-ticket-primitives";

/**
 * Pure deterministic support ticket SLA deadline & breach computation (TICKET-SLA-1).
 *
 * Assumptions & rules:
 * - **24/7 continuous clock:** Deadlines are calculated in continuous 24/7 wall-clock elapsed
 *   time (no business-hours calendar, weekends, or holiday pauses).
 * - **Human-confirmed SEV only:** `severity = null` yields `state: "no_severity"` with no
 *   deadlines. Suggested SEV must never be used as the authoritative severity.
 * - **Exact boundary:** Being exactly at the deadline (`actual === due` or `now === due`) is
 *   NOT overdue (`met` for completed actions; `due_soon` with 0 remaining minutes when active).
 *   1 ms past the deadline is `breached` / `overdue`.
 * - **`due_soon` threshold:** Active deadlines with remaining time `<= 25%` of the target
 *   interval (`remainingMs * 4 <= intervalMs`).
 * - **Closed tickets (`status === "closed"`):** Clock stops at `closedAt` with no new update
 *   deadline (`next_update: null`). If never responded before closing, `first_response` is `met`
 *   when `closedAt <= first_response.due_at`, otherwise `breached`.
 * - **Pure & browser-safe:** No `node:*`, network, DB, or AI imports. Display-only; never
 *   triggers notifications, status/SEV mutations, or hotfixes.
 */

const MINUTE_MS = 60_000;

export const SUPPORT_TICKET_SLA_DUE_SOON_RATIO = 0.25;

export const SUPPORT_TICKET_SLA_STATES = [
  "no_severity",
  "on_track",
  "due_soon",
  "overdue",
  "stopped",
] as const;

export type SupportTicketSlaState = (typeof SUPPORT_TICKET_SLA_STATES)[number];
export const SupportTicketSlaStateSchema = z.enum(SUPPORT_TICKET_SLA_STATES);

const SlaIsoTimestampSchema = rejectNullBytes(
  z
    .string()
    .min(1, "timestamp is required")
    .max(64, "timestamp: at most 64 characters")
    .refine((v) => Number.isFinite(Date.parse(v)), "timestamp must be a valid ISO timestamp"),
);

export const SupportTicketSlaInputSchema = z
  .object({
    severity: SupportSeveritySchema.nullable(),
    status: SupportTicketStatusSchema,
    createdAt: SlaIsoTimestampSchema,
    closedAt: SlaIsoTimestampSchema.nullable(),
    responses: z.array(SlaIsoTimestampSchema),
    now: SlaIsoTimestampSchema,
  })
  .strict();

export type SupportTicketSlaInput = z.input<typeof SupportTicketSlaInputSchema>;

export const SupportTicketSlaFirstResponseSchema = z
  .object({
    due_at: SlaIsoTimestampSchema,
    target_minutes: z.number().int().positive(),
    status: z.enum(["pending", "met", "breached"]),
    responded_at: SlaIsoTimestampSchema.nullable(),
    remaining_minutes: z.number().int().nonnegative().nullable(),
    overdue_minutes: z.number().int().positive().nullable(),
  })
  .strict();

export type SupportTicketSlaFirstResponse = z.infer<typeof SupportTicketSlaFirstResponseSchema>;

export const SupportTicketSlaNextUpdateSchema = z
  .object({
    due_at: SlaIsoTimestampSchema,
    target_minutes: z.number().int().positive(),
    status: z.enum(["pending", "breached"]),
    last_response_at: SlaIsoTimestampSchema,
    remaining_minutes: z.number().int().nonnegative().nullable(),
    overdue_minutes: z.number().int().positive().nullable(),
  })
  .strict();

export type SupportTicketSlaNextUpdate = z.infer<typeof SupportTicketSlaNextUpdateSchema>;

export const SupportTicketSlaSchema = z
  .object({
    state: SupportTicketSlaStateSchema,
    severity: SupportSeveritySchema.nullable(),
    targets: SupportSlaTargetSchema.nullable(),
    first_response: SupportTicketSlaFirstResponseSchema.nullable(),
    next_update: SupportTicketSlaNextUpdateSchema.nullable(),
    active_due_at: SlaIsoTimestampSchema.nullable(),
    remaining_minutes: z.number().int().nonnegative().nullable(),
    overdue_minutes: z.number().int().positive().nullable(),
    clock_stopped_at: SlaIsoTimestampSchema.nullable(),
    evaluated_at: SlaIsoTimestampSchema,
    continuous_24x7: z.literal(true),
  })
  .strict();

export type SupportTicketSla = z.infer<typeof SupportTicketSlaSchema>;

function toIsoUtc(ms: number): string {
  return new Date(ms).toISOString();
}

function toOverdueMinutes(overdueMs: number): number {
  return Math.ceil(overdueMs / MINUTE_MS);
}

function toRemainingMinutes(remainingMs: number): number {
  return Math.floor(remainingMs / MINUTE_MS);
}

function isDueSoon(remainingMs: number, intervalMs: number): boolean {
  // Exact integer comparison avoids floating-point drift at the 25% boundary.
  return remainingMs * 4 <= intervalMs;
}

/**
 * Computes deterministic SLA state, deadlines, met/breached status, and remaining/overdue
 * minutes for a support ticket using continuous 24/7 elapsed time.
 */
export function computeTicketSla(input: SupportTicketSlaInput): SupportTicketSla {
  const parsed = SupportTicketSlaInputSchema.parse(input);
  const nowMs = Date.parse(parsed.now);
  const createdMs = Date.parse(parsed.createdAt);
  const closedMs = parsed.closedAt !== null ? Date.parse(parsed.closedAt) : null;
  const isClosed = parsed.status === "closed";

  if (parsed.severity === null) {
    return SupportTicketSlaSchema.parse({
      state: "no_severity",
      severity: null,
      targets: null,
      first_response: null,
      next_update: null,
      active_due_at: null,
      remaining_minutes: null,
      overdue_minutes: null,
      clock_stopped_at: isClosed && closedMs !== null ? toIsoUtc(closedMs) : null,
      evaluated_at: toIsoUtc(nowMs),
      continuous_24x7: true,
    });
  }

  const targets = { ...DEFAULT_SUPPORT_SLA_TARGETS[parsed.severity] };
  const firstIntervalMs = targets.first_response_minutes * MINUTE_MS;
  const updateIntervalMs = targets.update_interval_minutes * MINUTE_MS;
  const firstDueMs = createdMs + firstIntervalMs;

  const effectiveCloseMs = isClosed ? (closedMs ?? nowMs) : null;

  // The clock stops at closing: a message published later (such as the "closed" notice) is not a response.
  const sortedResponseMs = parsed.responses
    .map((ts) => Date.parse(ts))
    .filter((ms) => effectiveCloseMs === null || ms <= effectiveCloseMs)
    .sort((a, b) => a - b);
  const firstRespMs = sortedResponseMs.length > 0 ? sortedResponseMs[0]! : null;
  const lastRespMs = sortedResponseMs.length > 0 ? sortedResponseMs[sortedResponseMs.length - 1]! : null;

  let firstResponse: SupportTicketSlaFirstResponse;
  if (firstRespMs !== null) {
    const overdueMs = firstRespMs - firstDueMs;
    firstResponse = {
      due_at: toIsoUtc(firstDueMs),
      target_minutes: targets.first_response_minutes,
      status: overdueMs > 0 ? "breached" : "met",
      responded_at: toIsoUtc(firstRespMs),
      remaining_minutes: null,
      overdue_minutes: overdueMs > 0 ? toOverdueMinutes(overdueMs) : null,
    };
  } else if (effectiveCloseMs !== null) {
    const overdueMs = effectiveCloseMs - firstDueMs;
    firstResponse = {
      due_at: toIsoUtc(firstDueMs),
      target_minutes: targets.first_response_minutes,
      status: overdueMs > 0 ? "breached" : "met",
      responded_at: null,
      remaining_minutes: null,
      overdue_minutes: overdueMs > 0 ? toOverdueMinutes(overdueMs) : null,
    };
  } else {
    const diffMs = firstDueMs - nowMs;
    if (diffMs < 0) {
      firstResponse = {
        due_at: toIsoUtc(firstDueMs),
        target_minutes: targets.first_response_minutes,
        status: "breached",
        responded_at: null,
        remaining_minutes: null,
        overdue_minutes: toOverdueMinutes(-diffMs),
      };
    } else {
      firstResponse = {
        due_at: toIsoUtc(firstDueMs),
        target_minutes: targets.first_response_minutes,
        status: "pending",
        responded_at: null,
        remaining_minutes: toRemainingMinutes(diffMs),
        overdue_minutes: null,
      };
    }
  }

  if (effectiveCloseMs !== null) {
    return SupportTicketSlaSchema.parse({
      state: "stopped",
      severity: parsed.severity,
      targets,
      first_response: firstResponse,
      next_update: null,
      active_due_at: null,
      remaining_minutes: null,
      overdue_minutes: null,
      clock_stopped_at: toIsoUtc(effectiveCloseMs),
      evaluated_at: toIsoUtc(nowMs),
      continuous_24x7: true,
    });
  }

  if (lastRespMs === null) {
    const diffMs = firstDueMs - nowMs;
    const state: SupportTicketSlaState =
      diffMs < 0 ? "overdue" : isDueSoon(diffMs, firstIntervalMs) ? "due_soon" : "on_track";
    return SupportTicketSlaSchema.parse({
      state,
      severity: parsed.severity,
      targets,
      first_response: firstResponse,
      next_update: null,
      active_due_at: toIsoUtc(firstDueMs),
      remaining_minutes: diffMs >= 0 ? toRemainingMinutes(diffMs) : null,
      overdue_minutes: diffMs < 0 ? toOverdueMinutes(-diffMs) : null,
      clock_stopped_at: null,
      evaluated_at: toIsoUtc(nowMs),
      continuous_24x7: true,
    });
  }

  const nextDueMs = lastRespMs + updateIntervalMs;
  const updateDiffMs = nextDueMs - nowMs;
  const nextUpdate: SupportTicketSlaNextUpdate =
    updateDiffMs < 0
      ? {
          due_at: toIsoUtc(nextDueMs),
          target_minutes: targets.update_interval_minutes,
          status: "breached",
          last_response_at: toIsoUtc(lastRespMs),
          remaining_minutes: null,
          overdue_minutes: toOverdueMinutes(-updateDiffMs),
        }
      : {
          due_at: toIsoUtc(nextDueMs),
          target_minutes: targets.update_interval_minutes,
          status: "pending",
          last_response_at: toIsoUtc(lastRespMs),
          remaining_minutes: toRemainingMinutes(updateDiffMs),
          overdue_minutes: null,
        };

  const state: SupportTicketSlaState =
    updateDiffMs < 0 ? "overdue" : isDueSoon(updateDiffMs, updateIntervalMs) ? "due_soon" : "on_track";

  return SupportTicketSlaSchema.parse({
    state,
    severity: parsed.severity,
    targets,
    first_response: firstResponse,
    next_update: nextUpdate,
    active_due_at: toIsoUtc(nextDueMs),
    remaining_minutes: updateDiffMs >= 0 ? toRemainingMinutes(updateDiffMs) : null,
    overdue_minutes: updateDiffMs < 0 ? toOverdueMinutes(-updateDiffMs) : null,
    clock_stopped_at: null,
    evaluated_at: toIsoUtc(nowMs),
    continuous_24x7: true,
  });
}
