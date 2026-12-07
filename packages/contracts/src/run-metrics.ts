import { z } from "zod";
import { deriveLiveStatus, type ActiveRunHeartbeatInput } from "./agent-monitor";
import { RUN_STATUSES, type RunStatus } from "./run";

export const RUN_METRICS_WINDOWS = ["24h", "7d"] as const;
export type RunMetricsWindow = (typeof RUN_METRICS_WINDOWS)[number];

export const RUN_METRICS_WINDOW_MS: Readonly<Record<RunMetricsWindow, number>> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export const RUN_ALERT_RULES = [
  "failure_rate_above",
  "queue_wait_p95_above_ms",
  "queued_max_age_ms",
  "running_unconfirmed_above",
] as const;
export type RunAlertRule = (typeof RUN_ALERT_RULES)[number];

export const RUN_ALERT_STATES = ["ok", "firing", "not_configured", "no_data"] as const;
export type RunAlertState = (typeof RUN_ALERT_STATES)[number];

export interface RunMetricRow {
  status: string;
  queued_at: Date | string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  available_at: Date | string;
  error_code: string | null;
  lease_expires_at: Date | string | null;
  instance: ActiveRunHeartbeatInput["instance"];
}

export interface RunAlertThresholds {
  failureRateAbove?: number | null;
  queueWaitP95AboveMs?: number | null;
  queuedMaxAgeMs?: number | null;
  runningUnconfirmedAbove?: number | null;
}

export interface ComputeRunMetricsOptions {
  now: Date | string;
  windowMs: number;
  staleMs: number;
  thresholds: RunAlertThresholds;
  window?: RunMetricsWindow;
}

const countsShape = Object.fromEntries(
  RUN_STATUSES.map((s) => [s, z.number().int().nonnegative()]),
) as Record<RunStatus, z.ZodNumber>;

export const LatencySummarySchema = z
  .object({
    count: z.number().int().nonnegative(),
    p50: z.number().nonnegative().nullable(),
    p95: z.number().nonnegative().nullable(),
    max: z.number().nonnegative().nullable(),
  })
  .strict();
export type LatencySummary = z.infer<typeof LatencySummarySchema>;

export const TopErrorCodeSchema = z
  .object({
    error_code: z.string(),
    count: z.number().int().positive(),
  })
  .strict();
export type TopErrorCode = z.infer<typeof TopErrorCodeSchema>;

export const RunBacklogSchema = z
  .object({
    due: z.number().int().nonnegative(),
    waiting_retry: z.number().int().nonnegative(),
    oldest_due_queued_at: z.string().nullable(),
  })
  .strict();
export type RunBacklog = z.infer<typeof RunBacklogSchema>;

export const RunStuckSchema = z
  .object({
    running_unconfirmed: z.number().int().nonnegative(),
    queued_over_threshold: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type RunStuck = z.infer<typeof RunStuckSchema>;

export const RunThresholdsSchema = z
  .object({
    failure_rate_above: z.number().min(0).max(1).nullable(),
    queue_wait_p95_above_ms: z.number().int().nonnegative().nullable(),
    queued_max_age_ms: z.number().int().nonnegative().nullable(),
    running_unconfirmed_above: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type RunThresholds = z.infer<typeof RunThresholdsSchema>;

export const RunAlertSchema = z
  .object({
    rule: z.enum(RUN_ALERT_RULES),
    state: z.enum(RUN_ALERT_STATES),
    value: z.number().nullable(),
    threshold: z.number().nullable(),
  })
  .strict();
export type RunAlert = z.infer<typeof RunAlertSchema>;

export const RunMetricsResultSchema = z
  .object({
    window: z.enum(RUN_METRICS_WINDOWS),
    generated_at: z.string(),
    counts: z.object(countsShape).strict(),
    failure_rate: z.number().min(0).max(1).nullable(),
    queue_wait_ms: LatencySummarySchema,
    run_duration_ms: LatencySummarySchema,
    top_error_codes: z.array(TopErrorCodeSchema).max(5),
    backlog: RunBacklogSchema,
    stuck: RunStuckSchema,
    thresholds: RunThresholdsSchema,
    alerts: z.array(RunAlertSchema),
  })
  .strict();
export type RunMetricsResult = z.infer<typeof RunMetricsResultSchema>;

export const RunMetricsResponseSchema = RunMetricsResultSchema.extend({
  stale_ms: z.number().int().positive(),
  truncated: z.boolean(),
}).strict();
export type RunMetricsResponse = z.infer<typeof RunMetricsResponseSchema>;

export const RunMetricsQuerySchema = z
  .object({
    window: z.enum(RUN_METRICS_WINDOWS).optional().default("24h"),
  })
  .strict();
export type RunMetricsQuery = z.infer<typeof RunMetricsQuerySchema>;

function toEpochMs(value: Date | string | null | undefined): number {
  if (value === null || value === undefined) return NaN;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * Nearest-rank percentile on a non-empty ascending sorted array:
 * ordinal rank = ceil((P / 100) * N), 0-based index = clamp(rank - 1, 0, N - 1).
 */
export function nearestRankPercentile(sorted: readonly number[], percentile: number): number {
  const rank = Math.ceil((percentile / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx]!;
}

export function computeLatencySummary(values: readonly number[]): LatencySummary {
  if (values.length === 0) {
    return { count: 0, p50: null, p95: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: nearestRankPercentile(sorted, 50),
    p95: nearestRankPercentile(sorted, 95),
    max: sorted[sorted.length - 1]!,
  };
}

export function evaluateAlert(rule: RunAlertRule, value: number | null, threshold: number | null): RunAlert {
  if (threshold === null) {
    return { rule, state: "not_configured", value: null, threshold: null };
  }
  if (value === null) {
    return { rule, state: "no_data", value: null, threshold };
  }
  return {
    rule,
    state: value > threshold ? "firing" : "ok",
    value,
    threshold,
  };
}

/**
 * Pure execution metrics & display-only alert evaluation for agent_runs (P7-02).
 * Never invents default thresholds: null thresholds produce `not_configured`, and null values produce `no_data`.
 */
export function computeRunMetrics(
  rows: readonly RunMetricRow[],
  options: ComputeRunMetricsOptions,
): RunMetricsResult {
  const nowMs = toEpochMs(options.now);
  const nowDate = new Date(nowMs);
  const windowStartMs = nowMs - options.windowMs;
  const window: RunMetricsWindow =
    options.window ?? (options.windowMs === RUN_METRICS_WINDOW_MS["7d"] ? "7d" : "24h");

  const thresholds: RunThresholds = {
    failure_rate_above: options.thresholds.failureRateAbove ?? null,
    queue_wait_p95_above_ms: options.thresholds.queueWaitP95AboveMs ?? null,
    queued_max_age_ms: options.thresholds.queuedMaxAgeMs ?? null,
    running_unconfirmed_above: options.thresholds.runningUnconfirmedAbove ?? null,
  };

  const counts = Object.fromEntries(RUN_STATUSES.map((s) => [s, 0])) as Record<RunStatus, number>;
  const queueWaits: number[] = [];
  const runDurations: number[] = [];
  const errorCounts = new Map<string, number>();

  let dueCount = 0;
  let waitingRetryCount = 0;
  let oldestDueQueuedMs: number | null = null;
  let queuedOverThreshold = thresholds.queued_max_age_ms !== null ? 0 : null;

  const runningForLiveCheck: ActiveRunHeartbeatInput[] = [];

  for (const row of rows) {
    const queuedMs = toEpochMs(row.queued_at);
    const startedMs = toEpochMs(row.started_at);
    const finishedMs = toEpochMs(row.finished_at);
    const availableMs = toEpochMs(row.available_at);

    const finishedInWindow =
      Number.isFinite(finishedMs) && finishedMs > windowStartMs && finishedMs <= nowMs;
    const startedInWindow =
      Number.isFinite(startedMs) && startedMs > windowStartMs && startedMs <= nowMs;

    if (row.status === "QUEUED") {
      counts.QUEUED += 1;
      const isDue = Number.isFinite(availableMs) ? availableMs <= nowMs : true;
      if (isDue) {
        dueCount += 1;
        if (Number.isFinite(queuedMs)) {
          if (oldestDueQueuedMs === null || queuedMs < oldestDueQueuedMs) {
            oldestDueQueuedMs = queuedMs;
          }
          if (
            thresholds.queued_max_age_ms !== null &&
            queuedOverThreshold !== null &&
            Math.max(0, nowMs - queuedMs) > thresholds.queued_max_age_ms
          ) {
            queuedOverThreshold += 1;
          }
        }
      } else {
        waitingRetryCount += 1;
      }
    } else if (row.status === "RUNNING") {
      counts.RUNNING += 1;
      runningForLiveCheck.push({
        status: row.status,
        lease_expires_at: row.lease_expires_at,
        instance: row.instance,
      });
    } else if (finishedInWindow && row.status in counts) {
      counts[row.status as RunStatus] += 1;
    }

    if (startedInWindow && Number.isFinite(queuedMs)) {
      queueWaits.push(Math.max(0, startedMs - queuedMs));
    }

    if (finishedInWindow && Number.isFinite(startedMs)) {
      runDurations.push(Math.max(0, finishedMs - startedMs));
    }

    if (finishedInWindow && row.error_code !== null && row.error_code.trim() !== "") {
      errorCounts.set(row.error_code, (errorCounts.get(row.error_code) ?? 0) + 1);
    }
  }

  const outcomeTotal = counts.SUCCEEDED + counts.FAILED;
  const failureRate = outcomeTotal === 0 ? null : counts.FAILED / outcomeTotal;

  const queueWaitSummary = computeLatencySummary(queueWaits);
  const runDurationSummary = computeLatencySummary(runDurations);

  const topErrorCodes: TopErrorCode[] = Array.from(errorCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([error_code, count]) => ({ error_code, count }));

  const live = deriveLiveStatus({
    runs: runningForLiveCheck,
    enabled: true,
    archived: false,
    liveInstanceCount: 0,
    now: nowDate,
    staleMs: options.staleMs,
  });

  const oldestDueAgeMs =
    oldestDueQueuedMs !== null ? Math.max(0, nowMs - oldestDueQueuedMs) : null;

  const alerts: RunAlert[] = [
    evaluateAlert("failure_rate_above", failureRate, thresholds.failure_rate_above),
    evaluateAlert("queue_wait_p95_above_ms", queueWaitSummary.p95, thresholds.queue_wait_p95_above_ms),
    evaluateAlert("queued_max_age_ms", oldestDueAgeMs, thresholds.queued_max_age_ms),
    evaluateAlert(
      "running_unconfirmed_above",
      live.running_unconfirmed,
      thresholds.running_unconfirmed_above,
    ),
  ];

  return {
    window,
    generated_at: nowDate.toISOString(),
    counts,
    failure_rate: failureRate,
    queue_wait_ms: queueWaitSummary,
    run_duration_ms: runDurationSummary,
    top_error_codes: topErrorCodes,
    backlog: {
      due: dueCount,
      waiting_retry: waitingRetryCount,
      oldest_due_queued_at: oldestDueQueuedMs !== null ? new Date(oldestDueQueuedMs).toISOString() : null,
    },
    stuck: {
      running_unconfirmed: live.running_unconfirmed,
      queued_over_threshold: queuedOverThreshold,
    },
    thresholds,
    alerts,
  };
}
