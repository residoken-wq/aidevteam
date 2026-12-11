import { z } from "zod";
import { rejectNullBytes, SlugSchema } from "./common";
import {
  SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS,
  SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS,
} from "./support-task-bridge";

/**
 * Contracts for human-confirmed Support Ticket -> Engineering Task creation (P8-08B).
 * Pure Zod schemas only (no `node:*` imports; safe for both browser and server bundles).
 */

const BoundedTaskTitleSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "title is required")
        .max(
          SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS,
          `title: at most ${SUPPORT_TASK_BRIDGE_TITLE_MAX_CHARS} characters`,
        ),
    ),
);

const BoundedTaskBodySchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(
      z
        .string()
        .min(1, "body is required")
        .max(
          SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS,
          `body: at most ${SUPPORT_TASK_BRIDGE_BODY_MAX_CHARS} characters`,
        ),
    ),
);

const TaskLabelSchema = rejectNullBytes(
  z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1).max(64)),
);

export const SupportTicketTaskCreateSchema = z
  .object({
    confirm: z.literal(true, { message: "confirm must be true" }),
    title: BoundedTaskTitleSchema,
    body: BoundedTaskBodySchema,
    labels: z.array(TaskLabelSchema).max(20).optional(),
  })
  .strict();

export type SupportTicketTaskCreateInput = z.input<typeof SupportTicketTaskCreateSchema>;
export type SupportTicketTaskCreate = z.infer<typeof SupportTicketTaskCreateSchema>;

export const SupportTicketLinkedTaskSchema = z
  .object({
    project_slug: SlugSchema,
    number: z.number().int().positive(),
  })
  .strict();

export type SupportTicketLinkedTask = z.infer<typeof SupportTicketLinkedTaskSchema>;

export const SupportTicketTaskCreateResponseSchema = z
  .object({
    ticket_id: z.string().uuid(),
    task: z
      .object({
        project_slug: SlugSchema,
        number: z.number().int().positive(),
        id: z.string().uuid(),
      })
      .strict(),
    created: z.boolean(),
  })
  .strict();

export type SupportTicketTaskCreateResponse = z.infer<
  typeof SupportTicketTaskCreateResponseSchema
>;
