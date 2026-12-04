import { z } from "zod";
import type { PrReviewStatus, PrReviewVerdict } from "./pr-review";
import type { RunStatus } from "./run";

export const FIX_LOOP_STATUSES = [
  "idle",
  "ready",
  "fixing",
  "awaiting_review",
  "passed",
  "blocked",
  "needs_human",
] as const;
export type FixLoopStatus = (typeof FIX_LOOP_STATUSES)[number];

export const FIX_LOOP_ESCALATION_REASONS = ["max_attempts", "review_inconclusive"] as const;
export type FixLoopEscalationReason = (typeof FIX_LOOP_ESCALATION_REASONS)[number];

export const FixLoopStateSchema = z
  .object({
    status: z.enum(FIX_LOOP_STATUSES),
    attemptsUsed: z.number().int().min(0),
    maxAttempts: z.number().int().min(1).max(3),
    canRequestFix: z.boolean(),
    reason: z.enum(FIX_LOOP_ESCALATION_REASONS).nullable(),
  })
  .strict();
export type FixLoopState = z.infer<typeof FixLoopStateSchema>;

export const TaskPrFixLoopSchema = z
  .object({
    repoId: z.number().int().positive(),
    prNumber: z.number().int().positive(),
    latestReviewId: z.string().uuid().nullable(),
    activeFixRunId: z.string().uuid().nullable().optional(),
    fixLoop: FixLoopStateSchema,
  })
  .strict();
export type TaskPrFixLoop = z.infer<typeof TaskPrFixLoopSchema>;

export interface FixLoopReviewInput {
  id?: string | null;
  status: PrReviewStatus;
  verdict: PrReviewVerdict | null;
  stale: boolean;
}

export interface FixLoopActiveRunInput {
  id?: string | null;
  status: RunStatus;
  fixReviewId?: string | null;
}

export interface DeriveFixLoopStateInput {
  latestReview: FixLoopReviewInput | null | undefined;
  attemptsUsed: number;
  maxAttempts: number;
  activeFixRun?: FixLoopActiveRunInput | null | undefined;
}

/**
 * Pure state machine derivation for the PR review -> fix loop (P5-08).
 * `canRequestFix` is true strictly when status === "ready".
 */
export function deriveFixLoopState(input: DeriveFixLoopStateInput): FixLoopState {
  const attemptsUsed = Math.max(0, Math.floor(input.attemptsUsed));
  const maxAttempts = input.maxAttempts;
  const latestReview = input.latestReview ?? null;
  const activeFixRun = input.activeFixRun ?? null;

  if (activeFixRun && (activeFixRun.status === "QUEUED" || activeFixRun.status === "RUNNING")) {
    return {
      status: "fixing",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  if (!latestReview) {
    return {
      status: "idle",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  if (latestReview.status === "queued" || latestReview.status === "running") {
    return {
      status: "awaiting_review",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  const activeMatchesLatestReview =
    !activeFixRun?.fixReviewId ||
    !latestReview.id ||
    activeFixRun.fixReviewId === latestReview.id;
  if (activeFixRun && activeFixRun.status === "SUCCEEDED" && activeMatchesLatestReview) {
    return {
      status: "awaiting_review",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  if (latestReview.status === "failed") {
    return {
      status: "idle",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  if (latestReview.verdict === "PASS") {
    return {
      status: latestReview.stale ? "awaiting_review" : "passed",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: null,
    };
  }

  if (latestReview.verdict === "INCONCLUSIVE") {
    return {
      status: "needs_human",
      attemptsUsed,
      maxAttempts,
      canRequestFix: false,
      reason: "review_inconclusive",
    };
  }

  if (latestReview.verdict === "CHANGES_REQUIRED") {
    if (attemptsUsed >= maxAttempts) {
      return {
        status: "blocked",
        attemptsUsed,
        maxAttempts,
        canRequestFix: false,
        reason: "max_attempts",
      };
    }
    if (latestReview.stale) {
      return {
        status: "awaiting_review",
        attemptsUsed,
        maxAttempts,
        canRequestFix: false,
        reason: null,
      };
    }
    return {
      status: "ready",
      attemptsUsed,
      maxAttempts,
      canRequestFix: true,
      reason: null,
    };
  }

  return {
    status: "idle",
    attemptsUsed,
    maxAttempts,
    canRequestFix: false,
    reason: null,
  };
}
