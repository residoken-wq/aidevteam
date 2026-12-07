import { Inject, Injectable } from "@nestjs/common";
import {
  RUN_METRICS_WINDOW_MS,
  RunMetricsResponseSchema,
  type RunMetricsResponse,
  type RunMetricsWindow,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { DEFAULT_WORKER_LEASE_MS, type AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { queryRunMetrics } from "./run-metrics.sql";

export const DEFAULT_RUN_METRICS_ROW_LIMIT = 10_000;

@Injectable()
export class RunMetricsService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getRunMetrics(orgId: string, window: RunMetricsWindow): Promise<RunMetricsResponse> {
    const staleMs = this.config.agentMonitorStaleMs ?? DEFAULT_WORKER_LEASE_MS;
    const windowMs = RUN_METRICS_WINDOW_MS[window];

    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    const now = nowRes.rows[0]!.now;

    const thresholds = this.config.runMetricsAlerts ?? {
      failureRateAbove: null,
      queueWaitP95AboveMs: null,
      queuedMaxAgeMs: null,
      runningUnconfirmedAbove: null,
    };

    const result = await queryRunMetrics(this.pool, {
      orgId,
      now,
      windowMs,
      staleMs,
      thresholds,
      window,
    });

    return RunMetricsResponseSchema.parse({
      ...result,
      stale_ms: staleMs,
      truncated: false,
    });
  }
}
