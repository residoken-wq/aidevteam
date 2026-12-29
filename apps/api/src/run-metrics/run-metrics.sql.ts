import {
  evaluateAlert,
  RUN_METRICS_WINDOW_MS,
  type LatencySummary,
  type PortfolioRuns,
  type RunAlert,
  type RunAlertThresholds,
  type RunMetricsResult,
  type RunMetricsWindow,
  type RunThresholds,
  type TopErrorCode,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";

export type SqlQueryable = Pick<Pool | PoolClient, "query">;

export interface QueryRunMetricsParams {
  orgId: string;
  now: Date;
  windowMs: number;
  staleMs: number;
  thresholds: RunAlertThresholds;
  window?: RunMetricsWindow;
}

interface RunMetricsAggRow {
  queued_count: number;
  running_count: number;
  succeeded_count: number;
  failed_count: number;
  cancelled_count: number;
  interrupted_count: number;
  queue_wait_count: number;
  queue_wait_p50: number | null;
  queue_wait_p95: number | null;
  queue_wait_max: number | null;
  run_duration_count: number;
  run_duration_p50: number | null;
  run_duration_p95: number | null;
  run_duration_max: number | null;
  due_count: number;
  waiting_retry_count: number;
  oldest_due_queued_at: Date | null;
  running_unconfirmed_count: number;
  queued_over_threshold_count: number;
  error_counts: TopErrorCode[] | null;
}

interface PortfolioRunAggRow {
  project_id: string;
  queued_count: number;
  running_count: number;
  succeeded_count: number;
  failed_count: number;
  cancelled_count: number;
  interrupted_count: number;
}

const EMPTY_LATENCY_SUMMARY: LatencySummary = {
  count: 0,
  p50: null,
  p95: null,
  max: null,
};

export const EMPTY_PORTFOLIO_RUNS: PortfolioRuns = {
  finished: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
  interrupted: 0,
  failure_rate: null,
  active: { queued: 0, running: 0 },
};

/**
 * Shared SQL aggregation for org-wide run metrics (used by RunMetricsService and NotificationRulesService).
 * Computes full-window counts, nearest-rank percentiles via `percentile_disc`, backlog, stuck counts,
 * and top error codes in PostgreSQL with millisecond-truncated timestamps matching `computeRunMetrics`.
 */
export async function queryRunMetrics(
  db: SqlQueryable,
  params: QueryRunMetricsParams,
): Promise<RunMetricsResult> {
  const nowMs = params.now.getTime();
  const nowDate = new Date(nowMs);
  const window: RunMetricsWindow =
    params.window ?? (params.windowMs === RUN_METRICS_WINDOW_MS["7d"] ? "7d" : "24h");

  const thresholds: RunThresholds = {
    failure_rate_above: params.thresholds.failureRateAbove ?? null,
    queue_wait_p95_above_ms: params.thresholds.queueWaitP95AboveMs ?? null,
    queued_max_age_ms: params.thresholds.queuedMaxAgeMs ?? null,
    running_unconfirmed_above: params.thresholds.runningUnconfirmedAbove ?? null,
  };

  const res = await db.query<RunMetricsAggRow>(
    `WITH classified AS (
       SELECT
         ar.status,
         ar.execution_mode,
         ar.error_code,
         date_trunc('milliseconds', ar.queued_at) AS queued_at_ms,
         date_trunc('milliseconds', ar.started_at) AS started_at_ms,
         date_trunc('milliseconds', ar.finished_at) AS finished_at_ms,
         date_trunc('milliseconds', ar.available_at) AS available_at_ms,
         date_trunc('milliseconds', ar.lease_expires_at) AS lease_expires_at_ms,
         date_trunc('milliseconds', wi.last_heartbeat_at) AS last_heartbeat_at_ms,
         wi.stopped_at,
         (
           ar.finished_at IS NOT NULL
           AND date_trunc('milliseconds', ar.finished_at) > ($2::timestamptz - ($3::bigint * interval '1 millisecond'))
           AND date_trunc('milliseconds', ar.finished_at) <= $2::timestamptz
         ) AS finished_in_window,
         (
           ar.started_at IS NOT NULL
           AND date_trunc('milliseconds', ar.started_at) > ($2::timestamptz - ($3::bigint * interval '1 millisecond'))
           AND date_trunc('milliseconds', ar.started_at) <= $2::timestamptz
         ) AS started_in_window
       FROM agent_runs ar
       LEFT JOIN worker_instances wi ON wi.id = ar.lease_owner
       WHERE ar.org_id = $1
         AND (
           ar.status IN ('QUEUED', 'RUNNING')
           OR ar.finished_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
           OR ar.started_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
         )
     ),
     agg AS (
       SELECT
         COUNT(*) FILTER (WHERE status = 'QUEUED')::int AS queued_count,
         COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running_count,
         COUNT(*) FILTER (WHERE status = 'SUCCEEDED' AND finished_in_window)::int AS succeeded_count,
         COUNT(*) FILTER (WHERE status = 'FAILED' AND finished_in_window)::int AS failed_count,
         COUNT(*) FILTER (WHERE status = 'CANCELLED' AND finished_in_window)::int AS cancelled_count,
         COUNT(*) FILTER (WHERE status = 'INTERRUPTED' AND finished_in_window)::int AS interrupted_count,

         COUNT(*) FILTER (WHERE started_in_window)::int AS queue_wait_count,
         (percentile_disc(0.5) WITHIN GROUP (
           ORDER BY GREATEST(0, (EXTRACT(EPOCH FROM (started_at_ms - queued_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE started_in_window))::double precision AS queue_wait_p50,
         (percentile_disc(0.95) WITHIN GROUP (
           ORDER BY GREATEST(0, (EXTRACT(EPOCH FROM (started_at_ms - queued_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE started_in_window))::double precision AS queue_wait_p95,
         (MAX(
           GREATEST(0, (EXTRACT(EPOCH FROM (started_at_ms - queued_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE started_in_window))::double precision AS queue_wait_max,

         COUNT(*) FILTER (WHERE finished_in_window AND started_at_ms IS NOT NULL)::int AS run_duration_count,
         (percentile_disc(0.5) WITHIN GROUP (
           ORDER BY GREATEST(0, (EXTRACT(EPOCH FROM (finished_at_ms - started_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE finished_in_window AND started_at_ms IS NOT NULL))::double precision AS run_duration_p50,
         (percentile_disc(0.95) WITHIN GROUP (
           ORDER BY GREATEST(0, (EXTRACT(EPOCH FROM (finished_at_ms - started_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE finished_in_window AND started_at_ms IS NOT NULL))::double precision AS run_duration_p95,
         (MAX(
           GREATEST(0, (EXTRACT(EPOCH FROM (finished_at_ms - started_at_ms)) * 1000)::bigint)
         ) FILTER (WHERE finished_in_window AND started_at_ms IS NOT NULL))::double precision AS run_duration_max,

         COUNT(*) FILTER (WHERE status = 'QUEUED' AND available_at_ms <= $2::timestamptz)::int AS due_count,
         COUNT(*) FILTER (WHERE status = 'QUEUED' AND available_at_ms > $2::timestamptz)::int AS waiting_retry_count,
         MIN(queued_at_ms) FILTER (WHERE status = 'QUEUED' AND available_at_ms <= $2::timestamptz) AS oldest_due_queued_at,

         COUNT(*) FILTER (
           WHERE status = 'RUNNING'
             AND execution_mode = 'worker' -- assisted runs (MO-16C) never hold a lease
             AND NOT (
               lease_expires_at_ms IS NOT NULL
               AND lease_expires_at_ms > $2::timestamptz
               AND last_heartbeat_at_ms IS NOT NULL
               AND stopped_at IS NULL
               AND last_heartbeat_at_ms > ($2::timestamptz - ($4::bigint * interval '1 millisecond'))
             )
         )::int AS running_unconfirmed_count,

         COUNT(*) FILTER (
           WHERE $5::bigint IS NOT NULL
             AND status = 'QUEUED'
             AND available_at_ms <= $2::timestamptz
             AND GREATEST(0, (EXTRACT(EPOCH FROM ($2::timestamptz - queued_at_ms)) * 1000)::bigint) > $5::bigint
         )::int AS queued_over_threshold_count
       FROM classified
     ),
     errors AS (
       SELECT error_code, COUNT(*)::int AS count
       FROM classified
       WHERE finished_in_window
         AND error_code IS NOT NULL
         AND error_code !~ '^\\s*$'
       GROUP BY error_code
     )
     SELECT
       a.*,
       COALESCE(
         (SELECT jsonb_agg(jsonb_build_object('error_code', e.error_code, 'count', e.count)) FROM errors e),
         '[]'::jsonb
       ) AS error_counts
     FROM agg a`,
    [params.orgId, nowDate, params.windowMs, params.staleMs, thresholds.queued_max_age_ms],
  );

  const row = res.rows[0];
  const counts = {
    QUEUED: row?.queued_count ?? 0,
    RUNNING: row?.running_count ?? 0,
    SUCCEEDED: row?.succeeded_count ?? 0,
    FAILED: row?.failed_count ?? 0,
    CANCELLED: row?.cancelled_count ?? 0,
    INTERRUPTED: row?.interrupted_count ?? 0,
  };

  const outcomeTotal = counts.SUCCEEDED + counts.FAILED;
  const failureRate = outcomeTotal === 0 ? null : counts.FAILED / outcomeTotal;

  const queueWaitSummary: LatencySummary =
    row && row.queue_wait_count > 0
      ? {
          count: row.queue_wait_count,
          p50: row.queue_wait_p50,
          p95: row.queue_wait_p95,
          max: row.queue_wait_max,
        }
      : { ...EMPTY_LATENCY_SUMMARY };

  const runDurationSummary: LatencySummary =
    row && row.run_duration_count > 0
      ? {
          count: row.run_duration_count,
          p50: row.run_duration_p50,
          p95: row.run_duration_p95,
          max: row.run_duration_max,
        }
      : { ...EMPTY_LATENCY_SUMMARY };

  const topErrorCodes: TopErrorCode[] = [...(row?.error_counts ?? [])]
    .sort((a, b) => b.count - a.count || a.error_code.localeCompare(b.error_code))
    .slice(0, 5);

  const oldestDueQueuedMs = row?.oldest_due_queued_at ? row.oldest_due_queued_at.getTime() : null;
  const oldestDueAgeMs = oldestDueQueuedMs !== null ? Math.max(0, nowMs - oldestDueQueuedMs) : null;
  const runningUnconfirmed = row?.running_unconfirmed_count ?? 0;
  const queuedOverThreshold =
    thresholds.queued_max_age_ms !== null ? (row?.queued_over_threshold_count ?? 0) : null;

  const alerts: RunAlert[] = [
    evaluateAlert("failure_rate_above", failureRate, thresholds.failure_rate_above),
    evaluateAlert("queue_wait_p95_above_ms", queueWaitSummary.p95, thresholds.queue_wait_p95_above_ms),
    evaluateAlert("queued_max_age_ms", oldestDueAgeMs, thresholds.queued_max_age_ms),
    evaluateAlert("running_unconfirmed_above", runningUnconfirmed, thresholds.running_unconfirmed_above),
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
      due: row?.due_count ?? 0,
      waiting_retry: row?.waiting_retry_count ?? 0,
      oldest_due_queued_at: oldestDueQueuedMs !== null ? new Date(oldestDueQueuedMs).toISOString() : null,
    },
    stuck: {
      running_unconfirmed: runningUnconfirmed,
      queued_over_threshold: queuedOverThreshold,
    },
    thresholds,
    alerts,
  };
}

/**
 * Per-project SQL aggregation for PortfolioService, replacing raw row fetching and in-Node counting.
 */
export async function queryPortfolioRunSummaries(
  db: SqlQueryable,
  params: { orgId: string; projectIds: readonly string[]; now: Date; windowMs: number },
): Promise<Map<string, PortfolioRuns>> {
  const res = await db.query<PortfolioRunAggRow>(
    `SELECT t.project_id,
            COUNT(*) FILTER (WHERE ar.status = 'QUEUED')::int AS queued_count,
            COUNT(*) FILTER (WHERE ar.status = 'RUNNING')::int AS running_count,
            COUNT(*) FILTER (
              WHERE ar.status = 'SUCCEEDED'
                AND ar.finished_at IS NOT NULL
                AND date_trunc('milliseconds', ar.finished_at) > $3::timestamptz - ($4::bigint * interval '1 millisecond')
                AND date_trunc('milliseconds', ar.finished_at) <= $3::timestamptz
            )::int AS succeeded_count,
            COUNT(*) FILTER (
              WHERE ar.status = 'FAILED'
                AND ar.finished_at IS NOT NULL
                AND date_trunc('milliseconds', ar.finished_at) > $3::timestamptz - ($4::bigint * interval '1 millisecond')
                AND date_trunc('milliseconds', ar.finished_at) <= $3::timestamptz
            )::int AS failed_count,
            COUNT(*) FILTER (
              WHERE ar.status = 'CANCELLED'
                AND ar.finished_at IS NOT NULL
                AND date_trunc('milliseconds', ar.finished_at) > $3::timestamptz - ($4::bigint * interval '1 millisecond')
                AND date_trunc('milliseconds', ar.finished_at) <= $3::timestamptz
            )::int AS cancelled_count,
            COUNT(*) FILTER (
              WHERE ar.status = 'INTERRUPTED'
                AND ar.finished_at IS NOT NULL
                AND date_trunc('milliseconds', ar.finished_at) > $3::timestamptz - ($4::bigint * interval '1 millisecond')
                AND date_trunc('milliseconds', ar.finished_at) <= $3::timestamptz
            )::int AS interrupted_count
       FROM agent_runs ar
       JOIN tasks t
         ON t.id = ar.task_id
        AND t.org_id = ar.org_id
      WHERE ar.org_id = $1
        AND t.project_id = ANY($2::uuid[])
        AND (
          ar.status IN ('QUEUED', 'RUNNING')
          OR (
            ar.finished_at > $3::timestamptz - ($4::bigint * interval '1 millisecond')
            AND ar.finished_at <= $3::timestamptz + interval '1 millisecond'
          )
        )
      GROUP BY t.project_id`,
    [params.orgId, params.projectIds, params.now, params.windowMs],
  );

  const byProject = new Map<string, PortfolioRuns>();
  for (const r of res.rows) {
    const succeeded = r.succeeded_count;
    const failed = r.failed_count;
    const cancelled = r.cancelled_count;
    const interrupted = r.interrupted_count;
    const outcomeTotal = succeeded + failed;
    byProject.set(r.project_id, {
      finished: succeeded + failed + cancelled + interrupted,
      succeeded,
      failed,
      cancelled,
      interrupted,
      failure_rate: outcomeTotal === 0 ? null : failed / outcomeTotal,
      active: {
        queued: r.queued_count,
        running: r.running_count,
      },
    });
  }
  return byProject;
}
