import { z } from "zod";
import { PendingReleaseItemSchema } from "./approval";
import { FIX_LOOP_ESCALATION_REASONS } from "./fix-loop";
import { TASK_STATUSES } from "./task";

export const OWNER_INBOX_MAX_ITEMS = 50;

export const OwnerInboxPullRequestItemSchema = z
  .object({
    repoId: z.number().int().positive(),
    repoFullName: z.string(),
    projectSlug: z.string(),
    number: z.number().int().positive(),
    title: z.string().max(200),
    url: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strict();
export type OwnerInboxPullRequestItem = z.infer<typeof OwnerInboxPullRequestItemSchema>;

export const OwnerInboxTaskContractItemSchema = z
  .object({
    id: z.string().uuid(),
    projectSlug: z.string(),
    projectName: z.string(),
    number: z.number().int().positive(),
    title: z.string(),
    status: z.enum(TASK_STATUSES),
    updatedAt: z.string(),
  })
  .strict();
export type OwnerInboxTaskContractItem = z.infer<typeof OwnerInboxTaskContractItemSchema>;

export const OwnerInboxEscalationItemSchema = z
  .object({
    id: z.string().uuid(),
    taskId: z.string().uuid(),
    projectSlug: z.string(),
    projectName: z.string(),
    taskNumber: z.number().int().positive(),
    taskTitle: z.string(),
    repoId: z.number().int().positive(),
    repoFullName: z.string(),
    prNumber: z.number().int().positive(),
    prUrl: z.string().nullable(),
    reason: z.enum(FIX_LOOP_ESCALATION_REASONS),
    escalatedAt: z.string(),
  })
  .strict();
export type OwnerInboxEscalationItem = z.infer<typeof OwnerInboxEscalationItemSchema>;

function makeInboxGroupSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z
    .object({
      count: z.number().int().min(0),
      items: z.array(itemSchema),
    })
    .strict();
}

export const OwnerInboxResponseSchema = z
  .object({
    totalCount: z.number().int().min(0),
    releases: makeInboxGroupSchema(PendingReleaseItemSchema),
    pullRequests: makeInboxGroupSchema(OwnerInboxPullRequestItemSchema),
    taskContracts: makeInboxGroupSchema(OwnerInboxTaskContractItemSchema),
    escalations: makeInboxGroupSchema(OwnerInboxEscalationItemSchema),
  })
  .strict();
export type OwnerInboxResponse = z.infer<typeof OwnerInboxResponseSchema>;
