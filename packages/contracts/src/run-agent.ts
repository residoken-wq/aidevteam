import { z } from "zod";
import { rejectNullBytes } from "./common";

/**
 * SDK-2a (ADR-013 §2.5, §2.6): tool approvals and run events of `sdk_agent` runs, Control Center side.
 * The runner side (canUseTool, event emitter) is SDK-2b.
 */

const Uuid = z.string().uuid();

export const TOOL_APPROVAL_STATUSES = ["pending", "allowed", "denied", "expired"] as const;
export type ToolApprovalStatus = (typeof TOOL_APPROVAL_STATUSES)[number];

/** A pending approval not decided within 30 minutes becomes `expired`, which the agent treats as a deny. */
export const TOOL_APPROVAL_TTL_MS = 30 * 60 * 1000;
/** Longest long-poll the worker may ask for (seconds); stays below the 30 s web/API proxy timeouts. */
export const TOOL_APPROVAL_MAX_WAIT_SECONDS = 25;
export const TOOL_APPROVAL_INPUT_SUMMARY_MAX = 2000;

export const RUN_EVENT_KINDS = [
  "assistant_text",
  "tool_call",
  "tool_result",
  "approval_requested",
  "approval_decided",
  "cost",
  "turn",
  "finished",
] as const;
export type RunEventKind = (typeof RUN_EVENT_KINDS)[number];

/**
 * RUN-PROGRESS-1: coarse progress of a `remote_coding` run. The runner sends a code from this fixed list, never text,
 * and the web translates it. Milestones reuse the existing progress kind `turn` (the CHECK of migration 0058 allows no
 * new kind); the payload shape tells them apart from an agent's turn counter.
 */
export const RUN_MILESTONES = ["repo_prepared", "agent_started", "patch_ready", "tests_started", "tests_finished", "push_done"] as const;
export type RunMilestone = (typeof RUN_MILESTONES)[number];
export const RUN_MILESTONE_EVENT_KIND = "turn" satisfies RunEventKind;
/** Highest seq of a milestone, which also bounds the rows a remote_coding run can store. */
export const RUN_MILESTONE_MAX_SEQ = 20;

export const RunMilestonePayloadSchema = z.union([
  z.object({ milestone: z.enum(RUN_MILESTONES).exclude(["tests_finished"]) }).strict(),
  /** Exit code of the last test command; null when it gave none (timeout, sandbox error). */
  z.object({ milestone: z.literal("tests_finished"), exitCode: z.number().int().min(0).max(255).nullable() }).strict(),
]);
export type RunMilestonePayload = z.infer<typeof RunMilestonePayloadSchema>;

/** Stored payload limit per event (UTF-8 bytes of the redacted JSON); larger payloads are cut and flagged. */
export const RUN_EVENT_MAX_PAYLOAD_BYTES = 8 * 1024;
export const RUN_EVENT_MAX_BATCH = 100;
/** Hard cap of events per run: bounds storage per run whatever the runner sends. */
export const RUN_EVENT_MAX_PER_RUN = 5000;
export const RUN_EVENT_MAX_SEQ = 1_000_000;

const HeldRunFields = { instanceId: Uuid, claimToken: Uuid };

// ---------- Worker API ----------

export const WorkerApiToolApprovalCreateRequestSchema = z
  .object({
    ...HeldRunFields,
    tool: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_.:-]+$/, "tool: letters, digits, _ . : - only"),
    /** Redacted again and cut to 2000 characters by the server. */
    inputSummary: rejectNullBytes(z.string().max(20_000)),
    /** Reason the agent gave, if any; redacted and stored with the summary. */
    reason: rejectNullBytes(z.string().max(2000)).optional(),
  })
  .strict();

export const WorkerApiToolApprovalCreateResponseSchema = z
  .object({ id: Uuid, status: z.literal("pending"), expiresAt: z.string().datetime({ offset: true }) })
  .strict();

export const WorkerApiToolApprovalWaitQuerySchema = z
  .object({ wait: z.coerce.number().int().min(0).max(TOOL_APPROVAL_MAX_WAIT_SECONDS).default(0) })
  .strict();

export const WorkerApiToolApprovalStatusResponseSchema = z
  .object({
    id: Uuid,
    status: z.enum(TOOL_APPROVAL_STATUSES),
    decidedAt: z.string().datetime({ offset: true }).nullable(),
    note: z.string().nullable(),
  })
  .strict();

export const WorkerApiRunEventSchema = z
  .object({
    seq: z.number().int().min(1).max(RUN_EVENT_MAX_SEQ),
    kind: z.enum(RUN_EVENT_KINDS),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export const WorkerApiRunEventsRequestSchema = z
  .object({
    ...HeldRunFields,
    events: z
      .array(WorkerApiRunEventSchema)
      .min(1)
      .max(RUN_EVENT_MAX_BATCH)
      .refine((evs) => evs.every((e, i) => i === 0 || e.seq > evs[i - 1]!.seq), "events: seq must be strictly increasing"),
  })
  .strict();

/** The only events accepted for a `remote_coding` run (checked after WorkerApiRunEventsRequestSchema). */
export const WorkerApiMilestoneEventsSchema = z.array(
  z
    .object({
      seq: z.number().int().min(1).max(RUN_MILESTONE_MAX_SEQ),
      kind: z.literal(RUN_MILESTONE_EVENT_KIND),
      payload: RunMilestonePayloadSchema,
    })
    .strict(),
);

export const WorkerApiRunEventsResponseSchema = z
  .object({
    accepted: z.number().int().min(0),
    duplicates: z.number().int().min(0),
    truncated: z.number().int().min(0),
  })
  .strict();

// ---------- User-facing API ----------

export const RunToolApprovalSchema = z
  .object({
    id: Uuid,
    runId: Uuid,
    projectSlug: z.string(),
    taskNumber: z.number().int().positive(),
    tool: z.string(),
    inputSummary: z.string(),
    status: z.enum(TOOL_APPROVAL_STATUSES),
    requestedAt: z.string(),
    expiresAt: z.string(),
    decidedByGithubUserId: z.number().int().positive().nullable(),
    decidedAt: z.string().nullable(),
    note: z.string().nullable(),
  })
  .strict();
export type RunToolApproval = z.infer<typeof RunToolApprovalSchema>;

export const RunToolApprovalsResponseSchema = z.object({ items: z.array(RunToolApprovalSchema) }).strict();
export type RunToolApprovalsResponse = z.infer<typeof RunToolApprovalsResponseSchema>;

export const ToolApprovalDecisionRequestSchema = z
  .object({
    decision: z.enum(["allow", "deny"]),
    note: rejectNullBytes(z.string().trim().max(500)).optional(),
  })
  .strict();
export type ToolApprovalDecisionRequest = z.infer<typeof ToolApprovalDecisionRequestSchema>;

export const RunEventSchema = z
  .object({
    seq: z.number().int().positive(),
    kind: z.enum(RUN_EVENT_KINDS),
    payload: z.record(z.string(), z.unknown()),
    truncated: z.boolean(),
    createdAt: z.string(),
  })
  .strict();
export type RunEvent = z.infer<typeof RunEventSchema>;

export const RunEventsQuerySchema = z
  .object({
    after: z.coerce.number().int().min(0).max(RUN_EVENT_MAX_SEQ).default(0),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .strict();

export const RunEventsStreamQuerySchema = z
  .object({ after: z.coerce.number().int().min(0).max(RUN_EVENT_MAX_SEQ).default(0) })
  .strict();

export const RunEventsResponseSchema = z
  .object({
    /** Worker type of the run; the web shows the agent timeline for `sdk_agent` and milestones for `remote_coding`. */
    workerType: z.string(),
    items: z.array(RunEventSchema),
    /** Pass as `after` for the next page; equals the request's `after` when there is nothing new. */
    nextAfter: z.number().int().min(0),
  })
  .strict();
export type RunEventsResponse = z.infer<typeof RunEventsResponseSchema>;

/**
 * Payload shapes the web reads for the cost and turn counters (SDK-2b must emit them this way). Other kinds are shown
 * as a short text preview and need no fixed shape.
 */
export const RunEventCostPayloadSchema = z.object({ totalUsdMicros: z.number().int().min(0) }).passthrough();
export const RunEventTurnPayloadSchema = z
  .object({ turn: z.number().int().min(0), maxTurns: z.number().int().positive().optional() })
  .passthrough();

export type WorkerApiToolApprovalCreateRequest = z.infer<typeof WorkerApiToolApprovalCreateRequestSchema>;
export type WorkerApiToolApprovalCreateResponse = z.infer<typeof WorkerApiToolApprovalCreateResponseSchema>;
export type WorkerApiToolApprovalStatusResponse = z.infer<typeof WorkerApiToolApprovalStatusResponseSchema>;
export type WorkerApiRunEventsRequest = z.infer<typeof WorkerApiRunEventsRequestSchema>;
export type WorkerApiRunEventsResponse = z.infer<typeof WorkerApiRunEventsResponseSchema>;
