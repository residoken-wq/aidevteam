import { z } from "zod";
import { rejectNullBytes } from "./common";

/**
 * P4-11: AGY CLI stream-json contract schemas (mock/observation-based; official CLI docs UNVERIFIED).
 * All root event envelopes and result/init/usage objects are .strict().
 */

export const AGY_OBSERVED_PERMISSION_MODES = ["always-proceed"] as const;
export const AGY_OBSERVED_STEP_STATES = ["ACTIVE", "DONE", "ERROR"] as const;
export const AGY_OBSERVED_STEP_TYPES = [
  "user_input",
  "agent_response",
  "tool",
  "system_message",
  "checkpoint",
  "error_message",
] as const;

/**
 * CLI may add new fields or structured tool descriptors in future versions;
 * .passthrough() is allowed only at this child-object level (not at event root).
 */
export const AgyToolEntrySchema = z.union([rejectNullBytes(z.string().min(1)), z.object({}).passthrough()]);

export const AgyInitPayloadSchema = z
  .object({
    model: rejectNullBytes(z.string().min(1)),
    cwd: rejectNullBytes(z.string().min(1)),
    tools: z.array(AgyToolEntrySchema),
    permission_mode: rejectNullBytes(z.string().min(1)),
  })
  .strict();

export const AgyInitEventSchema = z
  .object({
    event: z.literal("init"),
    conversation_id: rejectNullBytes(z.string().min(1)),
    init: AgyInitPayloadSchema,
  })
  .strict();

/**
 * CLI may add new fields inside step_update in future versions;
 * .passthrough() is allowed only at this child-object level (not at event root).
 */
export const AgyStepUpdatePayloadSchema = z
  .object({
    conversation_id: rejectNullBytes(z.string().min(1)),
    step_index: z.number().int().min(0),
    state: rejectNullBytes(z.string().min(1)),
    step_type: rejectNullBytes(z.string().min(1)),
  })
  .passthrough();

export const AgyStepUpdateEventSchema = z
  .object({
    event: z.literal("step_update"),
    step_update: AgyStepUpdatePayloadSchema,
  })
  .strict();

export const AgyUsageSchema = z
  .object({
    input_tokens: z.number().int().min(0),
    output_tokens: z.number().int().min(0),
    thinking_tokens: z.number().int().min(0),
    cache_read_tokens: z.number().int().min(0),
    total_tokens: z.number().int().min(0),
  })
  .strict();

export const AgyResultPayloadSchema = z
  .object({
    conversation_id: rejectNullBytes(z.string().min(1)),
    status: rejectNullBytes(z.string().min(1)),
    response: rejectNullBytes(z.string()),
    duration_seconds: z.number().min(0),
    num_turns: z.number().int().min(0),
    usage: AgyUsageSchema,
  })
  .strict();

export const AgyResultEventSchema = z
  .object({
    event: z.literal("result"),
    result: AgyResultPayloadSchema,
  })
  .strict();

export const AgyStreamEventSchema = z.discriminatedUnion("event", [
  AgyInitEventSchema,
  AgyStepUpdateEventSchema,
  AgyResultEventSchema,
]);

export type AgyToolEntry = z.infer<typeof AgyToolEntrySchema>;
export type AgyInitPayload = z.infer<typeof AgyInitPayloadSchema>;
export type AgyInitEvent = z.infer<typeof AgyInitEventSchema>;
export type AgyStepUpdatePayload = z.infer<typeof AgyStepUpdatePayloadSchema>;
export type AgyStepUpdateEvent = z.infer<typeof AgyStepUpdateEventSchema>;
export type AgyUsage = z.infer<typeof AgyUsageSchema>;
export type AgyResultPayload = z.infer<typeof AgyResultPayloadSchema>;
export type AgyResultEvent = z.infer<typeof AgyResultEventSchema>;
export type AgyStreamEvent = z.infer<typeof AgyStreamEventSchema>;
