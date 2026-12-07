import { Inject, Injectable } from "@nestjs/common";
import {
  computeRunMetrics,
  RUN_METRICS_WINDOW_MS,
  RunMetricsResponseSchema,
  type RunMetricRow,
  type RunMetricsResponse,
  type RunMetricsWindow,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { DEFAULT_WORKER_LEASE_MS, type AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";

export const DEFAULT_RUN_METRICS_ROW_LIMIT = 10_000;

interface RunMetricsDbRow {
  status: string;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  available_at: Date;
  error_code: string | null;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

@Injectable()
export class RunMetricsService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getRunMetrics(orgId: string, window: RunMetricsWindow): Promise<RunMetricsResponse> {
    const staleMs = this.config.agentMonitorStaleMs ?? DEFAULT_WORKER_LEASE_MS;
    const rowLimit = this.config.runMetricsRowLimit ?? DEFAULT_RUN_METRICS_ROW_LIMIT;
    const windowMs = RUN_METRICS_WINDOW_MS[window];

    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    const now = nowRes.rows[0]!.now;

    const rowsRes = await this.pool.query<RunMetricsDbRow>(
      `SELECT ar.status,
              ar.queued_at,
              ar.started_at,
              ar.finished_at,
              ar.available_at,
              ar.error_code,
              ar.lease_expires_at,
              wi.last_heartbeat_at,
              wi.stopped_at
         FROM agent_runs ar
         LEFT JOIN worker_instances wi ON wi.id = ar.lease_owner
        WHERE ar.org_id = $1
          AND (
            ar.status IN ('QUEUED', 'RUNNING')
            OR ar.finished_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
            OR ar.started_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
          )
        ORDER BY CASE WHEN ar.status IN ('QUEUED', 'RUNNING') THEN 0 ELSE 1 END,
                 COALESCE(ar.finished_at, ar.started_at, ar.queued_at) DESC,
                 ar.id DESC
        LIMIT $4`,
      [orgId, now, windowMs, rowLimit + 1],
    );

    const truncated = rowsRes.rows.length > rowLimit;
    const boundedRows = truncated ? rowsRes.rows.slice(0, rowLimit) : rowsRes.rows;

    const mappedRows: RunMetricRow[] = boundedRows.map((r) => ({
      status: r.status,
      queued_at: r.queued_at,
      started_at: r.started_at,
      finished_at: r.finished_at,
      available_at: r.available_at,
      error_code: r.error_code,
      lease_expires_at: r.lease_expires_at,
      instance:
        r.last_heartbeat_at !== null
          ? {
              last_heartbeat_at: r.last_heartbeat_at,
              stopped_at: r.stopped_at,
            }
          : null,
    }));

    const thresholds = this.config.runMetricsAlerts ?? {
      failureRateAbove: null,
      queueWaitP95AboveMs: null,
      queuedMaxAgeMs: null,
      runningUnconfirmedAbove: null,
    };

    const result = computeRunMetrics(mappedRows, {
      now,
      windowMs,
      staleMs,
      thresholds,
      window,
    });

    return RunMetricsResponseSchema.parse({
      ...result,
      stale_ms: staleMs,
      truncated,
    });
  }
}
