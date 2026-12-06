import { z } from "zod";
import { SlugSchema } from "./common";

export const LIVE_STATUSES = ["disabled", "running", "unknown", "queued", "offline", "idle"] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

export interface ActiveRunHeartbeatInput {
  status: string;
  lease_expires_at: Date | string | null;
  instance: {
    last_heartbeat_at: Date | string;
    stopped_at: Date | string | null;
  } | null;
}

export interface DeriveLiveStatusInput {
  runs: readonly ActiveRunHeartbeatInput[];
  enabled: boolean;
  archived: boolean;
  liveInstanceCount: number;
  now: Date;
  staleMs: number;
}

export interface DeriveLiveStatusResult {
  status: LiveStatus;
  disabled: boolean;
  running_confirmed: number;
  running_unconfirmed: number;
  queued: number;
}

function toEpochMs(value: Date | string | null | undefined): number {
  if (value === null || value === undefined) return NaN;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function isRunningRunConfirmed(
  run: ActiveRunHeartbeatInput,
  nowMs: number,
  staleCutoffMs: number,
): boolean {
  const leaseExpiresMs = toEpochMs(run.lease_expires_at);
  if (!Number.isFinite(leaseExpiresMs) || leaseExpiresMs <= nowMs) {
    return false;
  }
  if (!run.instance || run.instance.stopped_at !== null) {
    return false;
  }
  const heartbeatMs = toEpochMs(run.instance.last_heartbeat_at);
  if (!Number.isFinite(heartbeatMs) || heartbeatMs <= staleCutoffMs) {
    return false;
  }
  return true;
}

/**
 * Pure state-derivation for Agent Monitor (P7-01).
 * Never infers `running` from DB `agent_runs.status` alone: requires an unexpired lease
 * held by an unstopped worker instance with a fresh heartbeat (> now - staleMs).
 */
export function deriveLiveStatus(input: DeriveLiveStatusInput): DeriveLiveStatusResult {
  const nowMs = toEpochMs(input.now);
  const staleCutoffMs = Number.isFinite(nowMs) && Number.isFinite(input.staleMs) ? nowMs - input.staleMs : NaN;
  const disabled = !input.enabled || input.archived;

  let runningConfirmed = 0;
  let runningUnconfirmed = 0;
  let queued = 0;

  for (const run of input.runs) {
    if (run.status === "QUEUED") {
      queued += 1;
    } else if (run.status === "RUNNING") {
      if (isRunningRunConfirmed(run, nowMs, staleCutoffMs)) {
        runningConfirmed += 1;
      } else {
        runningUnconfirmed += 1;
      }
    }
  }

  let status: LiveStatus;
  if (runningConfirmed >= 1) {
    status = "running";
  } else if (runningUnconfirmed >= 1) {
    status = "unknown";
  } else if (queued >= 1) {
    status = input.liveInstanceCount > 0 ? "queued" : "offline";
  } else if (disabled) {
    status = "disabled";
  } else if (input.liveInstanceCount <= 0) {
    status = "offline";
  } else {
    status = "idle";
  }

  return {
    status,
    disabled,
    running_confirmed: runningConfirmed,
    running_unconfirmed: runningUnconfirmed,
    queued,
  };
}

export const AgentMonitorWorkerSchema = z
  .object({
    slug: SlugSchema,
    name: z.string(),
    status: z.enum(LIVE_STATUSES),
    disabled: z.boolean(),
    running_confirmed: z.number().int().nonnegative(),
    running_unconfirmed: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    oldest_queued_at: z.string().nullable(),
    last_run_finished_at: z.string().nullable(),
  })
  .strict();
export type AgentMonitorWorker = z.infer<typeof AgentMonitorWorkerSchema>;

export const AgentMonitorAgentSchema = z
  .object({
    slug: SlugSchema,
    name: z.string(),
    status: z.enum(LIVE_STATUSES),
    disabled: z.boolean(),
    running_confirmed: z.number().int().nonnegative(),
    running_unconfirmed: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
  })
  .strict();
export type AgentMonitorAgent = z.infer<typeof AgentMonitorAgentSchema>;

export const AgentMonitorResponseSchema = z
  .object({
    generated_at: z.string(),
    stale_ms: z.number().int().positive(),
    live_instance_count: z.number().int().nonnegative(),
    workers: z.array(AgentMonitorWorkerSchema),
    agents: z.array(AgentMonitorAgentSchema),
  })
  .strict();
export type AgentMonitorResponse = z.infer<typeof AgentMonitorResponseSchema>;
