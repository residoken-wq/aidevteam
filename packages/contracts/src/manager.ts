import { z } from "zod";
import { rejectNullBytes } from "./common";

export const ManagerPlanStepSchema = z
  .object({
    title: rejectNullBytes(z.string().max(200)),
    detail: rejectNullBytes(z.string().max(2000)),
  })
  .strict();

export const ManagerPlanSchema = z
  .object({
    summary: rejectNullBytes(z.string().max(2000)),
    steps: z.array(ManagerPlanStepSchema).min(1).max(20),
    risks: z.array(rejectNullBytes(z.string().max(500))).max(10),
    suggestedAcceptance: z.array(rejectNullBytes(z.string().max(500))).max(20),
  })
  .strict();

export const MANAGER_VERDICTS = ["suggest_approve", "suggest_changes", "needs_human"] as const;
export type ManagerVerdict = (typeof MANAGER_VERDICTS)[number];

export const ManagerReviewFindingSchema = z
  .object({
    severity: z.enum(["info", "minor", "major"]),
    text: rejectNullBytes(z.string().max(1000)),
  })
  .strict();

export const ManagerReviewSchema = z
  .object({
    verdict: z.enum(MANAGER_VERDICTS),
    findings: z.array(ManagerReviewFindingSchema).max(30),
    summary: rejectNullBytes(z.string().max(2000)),
  })
  .strict();

export type ManagerPlanStep = z.infer<typeof ManagerPlanStepSchema>;
export type ManagerPlan = z.infer<typeof ManagerPlanSchema>;
export type ManagerReviewFinding = z.infer<typeof ManagerReviewFindingSchema>;
export type ManagerReview = z.infer<typeof ManagerReviewSchema>;
