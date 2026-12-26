import { Inject, Injectable } from "@nestjs/common";
import {
  buildUsageResponseFromAggregates,
  USAGE_TIMEZONE,
  type UsageAnalyticsResponse,
  type UsageByModelItem,
  type UsageByPurposeItem,
  type UsageDailyItem,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";

interface BucketRowBase {
  total_requests: number;
  reserved_requests: number;
  completed_requests: number;
  failed_requests: number;
  input_tokens: string;
  output_tokens: string;
  cache_read_tokens: string;
  cache_write_tokens: string;
  rows_missing_tokens: number;
  estimated_cost_usd_micros: string;
  reserved_open_usd_micros: string;
}

interface PurposeRow extends BucketRowBase {
  purpose: string;
}

interface ModelRow extends BucketRowBase {
  model: string;
}

interface DailyRow {
  date: string;
  total_requests: number;
  reserved_requests: number;
  completed_requests: number;
  failed_requests: number;
  estimated_cost_usd_micros: string;
}

const MONTH_FILTER_SQL = `
  WHERE org_id = $1
    AND created_at >= ($2::timestamp AT TIME ZONE $3)
    AND created_at < (($2::timestamp + interval '1 month') AT TIME ZONE $3)
`;

const BUCKET_SELECT_SQL = `
  COUNT(*)::int AS total_requests,
  COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_requests,
  COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_requests,
  COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_requests,
  COALESCE(SUM(input_tokens), 0)::text AS input_tokens,
  COALESCE(SUM(output_tokens), 0)::text AS output_tokens,
  COALESCE(SUM(cache_read_tokens), 0)::text AS cache_read_tokens,
  COALESCE(SUM(cache_write_tokens), 0)::text AS cache_write_tokens,
  COUNT(*) FILTER (WHERE input_tokens IS NULL OR output_tokens IS NULL)::int AS rows_missing_tokens,
  COALESCE(SUM(cost_usd_micros) FILTER (WHERE status IN ('completed', 'failed') AND cost_usd_micros IS NOT NULL), 0)::numeric(38,0)::text AS estimated_cost_usd_micros,
  COALESCE(SUM(reserved_usd_micros) FILTER (WHERE status = 'reserved'), 0)::numeric(38,0)::text AS reserved_open_usd_micros
`;

function mapBucketMetrics(row: BucketRowBase) {
  return {
    requests: {
      total: row.total_requests,
      reserved: row.reserved_requests,
      completed: row.completed_requests,
      failed: row.failed_requests,
    },
    tokens: {
      input_tokens: Number(row.input_tokens),
      output_tokens: Number(row.output_tokens),
      cache_read_tokens: Number(row.cache_read_tokens),
      cache_write_tokens: Number(row.cache_write_tokens),
      rows_missing_tokens: row.rows_missing_tokens,
    },
    estimated_cost_usd_micros: row.estimated_cost_usd_micros,
    reserved_open_usd_micros: row.reserved_open_usd_micros,
  };
}

/**
 * Read-only usage & estimated cost analytics service (P7-03).
 * Never queries provider APIs, never imports invoices, never selects request_id,
 * and scopes all queries by session org_id and the org's configured timezone.
 */
@Injectable()
export class UsageAnalyticsService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getOrgTimezone(orgId: string): Promise<string> {
    const res = await this.pool.query<{ timezone: string }>(
      "SELECT timezone FROM orgs WHERE id = $1 AND archived_at IS NULL",
      [orgId],
    );
    return res.rows[0]?.timezone ?? USAGE_TIMEZONE;
  }

  async getOrgTimezoneAndNow(orgId: string): Promise<{ timezone: string; now: Date }> {
    const res = await this.pool.query<{ timezone: string; now: Date }>(
      "SELECT timezone, now() AS now FROM orgs WHERE id = $1 AND archived_at IS NULL",
      [orgId],
    );
    if (res.rows[0]) {
      return { timezone: res.rows[0].timezone, now: res.rows[0].now };
    }
    const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
    return { timezone: USAGE_TIMEZONE, now: nowRes.rows[0]!.now };
  }

  async getMonthlyUsage(params: {
    orgId: string;
    month: string;
    timezone: string;
    rangeUtc: { from: string; to: string };
    startTimestampLocal: string;
  }): Promise<UsageAnalyticsResponse> {
    const queryParams = [params.orgId, params.startTimestampLocal, params.timezone];

    const [purposeRes, modelRes, dailyRes] = await Promise.all([
      this.pool.query<PurposeRow>(
        `SELECT purpose, ${BUCKET_SELECT_SQL}
           FROM provider_usage
           ${MONTH_FILTER_SQL}
          GROUP BY purpose`,
        queryParams,
      ),
      this.pool.query<ModelRow>(
        `SELECT model, ${BUCKET_SELECT_SQL}
           FROM provider_usage
           ${MONTH_FILTER_SQL}
          GROUP BY model`,
        queryParams,
      ),
      this.pool.query<DailyRow>(
        `SELECT
           to_char((created_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS date,
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_requests,
           COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_requests,
           COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_requests,
           COALESCE(SUM(cost_usd_micros) FILTER (WHERE status IN ('completed', 'failed') AND cost_usd_micros IS NOT NULL), 0)::numeric(38,0)::text AS estimated_cost_usd_micros
           FROM provider_usage
           ${MONTH_FILTER_SQL}
          GROUP BY to_char((created_at AT TIME ZONE $3)::date, 'YYYY-MM-DD')
          ORDER BY date ASC`,
        queryParams,
      ),
    ]);

    const byPurpose: UsageByPurposeItem[] = purposeRes.rows.map((row) => ({
      purpose: row.purpose,
      ...mapBucketMetrics(row),
    }));

    const byModel: UsageByModelItem[] = modelRes.rows.map((row) => ({
      model: row.model,
      ...mapBucketMetrics(row),
    }));

    const daily: UsageDailyItem[] = dailyRes.rows.map((row) => ({
      date: row.date,
      requests: {
        total: row.total_requests,
        reserved: row.reserved_requests,
        completed: row.completed_requests,
        failed: row.failed_requests,
      },
      estimated_cost_usd_micros: row.estimated_cost_usd_micros,
    }));

    return buildUsageResponseFromAggregates({
      month: params.month,
      timezone: params.timezone,
      rangeUtc: params.rangeUtc,
      monthlyBudgetUsd: this.config.claudeManager.monthlyBudgetUsd,
      byPurpose,
      byModel,
      daily,
    });
  }
}
