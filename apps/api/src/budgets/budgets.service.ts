import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  evaluateBudgetMetrics,
  getCurrentMonthInTimezone,
  getMonthRangeUtc,
  OrgBudgetsResponseSchema,
  parseUsdDecimalStringToMicros,
  type AccountBudgetItem,
  type BudgetSource,
  type LicenseStatus,
  type OrgBudgetItem,
  type OrgBudgetsResponse,
  type ProviderSchema,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { z } from "zod";
import type { AppConfig } from "../config";
import { APP_CONFIG, DB_POOL } from "../tokens";

type Provider = z.infer<typeof ProviderSchema>;

interface OrgBudgetRow {
  provider: Provider;
  monthly_budget_usd_micros: string;
  updated_at: Date;
}

interface ProviderUsageAggRow {
  provider: Provider;
  used_usd_micros: string;
  reserved_usd_micros: string;
}

interface AccountRow {
  id: string;
  slug: string;
  name: string;
  provider: Provider;
  license_status: LicenseStatus;
  monthly_budget_usd: string | null;
  updated_at: Date;
}

interface AccountUsageAggRow {
  provider_account_id: string;
  used_usd_micros: string;
  reserved_usd_micros: string;
}

/**
 * Read-only monthly budget & spend summary for the active organization and its provider accounts (MO-15).
 * Tenant scope (`orgId`) comes strictly from the authenticated session; never exposes `secret_ref` or internal UUIDs.
 */
@Injectable()
export class BudgetsService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async getOrgBudgets(orgId: string, now?: Date): Promise<OrgBudgetsResponse> {
    const orgRes = await this.pool.query<{ slug: string; timezone: string; db_now: Date }>(
      "SELECT slug, timezone, now() AS db_now FROM orgs WHERE id = $1 AND archived_at IS NULL",
      [orgId],
    );
    const orgRow = orgRes.rows[0];
    if (!orgRow) {
      throw new NotFoundException();
    }

    const effectiveNow = now ?? orgRow.db_now;
    const timezone = orgRow.timezone;
    const month = getCurrentMonthInTimezone(timezone, effectiveNow);
    const range = getMonthRangeUtc(month, timezone);

    const [orgBudgetRes, orgUsageRes, accountsRes, accountUsageRes] = await Promise.all([
      this.pool.query<OrgBudgetRow>(
        `SELECT provider, monthly_budget_usd_micros::text, updated_at
           FROM org_budgets
          WHERE org_id = $1
          ORDER BY provider ASC`,
        [orgId],
      ),
      this.pool.query<ProviderUsageAggRow>(
        `SELECT provider,
                COALESCE(SUM(cost_usd_micros) FILTER (WHERE status IN ('completed', 'failed') AND cost_usd_micros IS NOT NULL), 0)::numeric(38,0)::text AS used_usd_micros,
                COALESCE(SUM(reserved_usd_micros) FILTER (WHERE status = 'reserved'), 0)::numeric(38,0)::text AS reserved_usd_micros
           FROM provider_usage
          WHERE org_id = $1
            AND created_at >= $2::timestamptz
            AND created_at < $3::timestamptz
          GROUP BY provider`,
        [orgId, range.from, range.to],
      ),
      this.pool.query<AccountRow>(
        `SELECT id, slug, name, provider, license_status, monthly_budget_usd::text, updated_at
           FROM provider_accounts
          WHERE org_id = $1 AND archived_at IS NULL
          ORDER BY provider ASC, slug ASC`,
        [orgId],
      ),
      this.pool.query<AccountUsageAggRow>(
        `SELECT provider_account_id::text AS provider_account_id,
                COALESCE(SUM(cost_usd_micros) FILTER (WHERE status IN ('completed', 'failed') AND cost_usd_micros IS NOT NULL), 0)::numeric(38,0)::text AS used_usd_micros,
                COALESCE(SUM(reserved_usd_micros) FILTER (WHERE status = 'reserved'), 0)::numeric(38,0)::text AS reserved_usd_micros
           FROM provider_usage
          WHERE org_id = $1
            AND provider_account_id IS NOT NULL
            AND created_at >= $2::timestamptz
            AND created_at < $3::timestamptz
          GROUP BY provider_account_id`,
        [orgId, range.from, range.to],
      ),
    ]);

    const usageByProvider = new Map<Provider, { used: bigint; reserved: bigint }>();
    for (const row of orgUsageRes.rows) {
      usageByProvider.set(row.provider, {
        used: BigInt(row.used_usd_micros),
        reserved: BigInt(row.reserved_usd_micros),
      });
    }

    const orgBudgetEntries = new Map<
      Provider,
      { limitMicros: bigint | null; source: BudgetSource; updatedAt: string | null }
    >();
    for (const row of orgBudgetRes.rows) {
      orgBudgetEntries.set(row.provider, {
        limitMicros: BigInt(row.monthly_budget_usd_micros),
        source: "org_budget",
        updatedAt: row.updated_at.toISOString(),
      });
    }

    if (
      !orgBudgetEntries.has("anthropic") &&
      this.config.defaultBudgetOrg &&
      orgRow.slug === this.config.defaultBudgetOrg &&
      this.config.claudeManager.monthlyBudgetUsd !== null
    ) {
      orgBudgetEntries.set("anthropic", {
        limitMicros: BigInt(Math.round(this.config.claudeManager.monthlyBudgetUsd * 1_000_000)),
        source: "default_fallback",
        updatedAt: null,
      });
    }

    for (const provider of usageByProvider.keys()) {
      if (!orgBudgetEntries.has(provider)) {
        orgBudgetEntries.set(provider, {
          limitMicros: null,
          source: "usage_only",
          updatedAt: null,
        });
      }
    }

    const orgBudgets: OrgBudgetItem[] = [...orgBudgetEntries.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([provider, cfg]) => {
        const usage = usageByProvider.get(provider) ?? { used: 0n, reserved: 0n };
        const metrics = evaluateBudgetMetrics({
          limitMicros: cfg.limitMicros,
          usedMicros: usage.used,
          reservedMicros: usage.reserved,
        });
        return {
          provider,
          limitUsdMicros: cfg.limitMicros !== null ? cfg.limitMicros.toString() : null,
          usedUsdMicros: usage.used.toString(),
          reservedUsdMicros: usage.reserved.toString(),
          totalUsdMicros: metrics.totalMicros.toString(),
          remainingUsdMicros: metrics.remainingMicros !== null ? metrics.remainingMicros.toString() : null,
          percentUsed: metrics.percentUsed,
          alertLevel: metrics.alertLevel,
          source: cfg.source,
          updatedAt: cfg.updatedAt,
        };
      });

    const usageByAccountId = new Map<string, { used: bigint; reserved: bigint }>();
    for (const row of accountUsageRes.rows) {
      usageByAccountId.set(row.provider_account_id, {
        used: BigInt(row.used_usd_micros),
        reserved: BigInt(row.reserved_usd_micros),
      });
    }

    const accountBudgets: AccountBudgetItem[] = accountsRes.rows.map((acct) => {
      const limitMicros =
        acct.monthly_budget_usd !== null ? parseUsdDecimalStringToMicros(acct.monthly_budget_usd) : null;
      const usage = usageByAccountId.get(acct.id) ?? { used: 0n, reserved: 0n };
      const metrics = evaluateBudgetMetrics({
        limitMicros,
        usedMicros: usage.used,
        reservedMicros: usage.reserved,
      });
      return {
        slug: acct.slug,
        name: acct.name,
        provider: acct.provider,
        licenseStatus: acct.license_status,
        limitUsdMicros: limitMicros !== null ? limitMicros.toString() : null,
        usedUsdMicros: usage.used.toString(),
        reservedUsdMicros: usage.reserved.toString(),
        totalUsdMicros: metrics.totalMicros.toString(),
        remainingUsdMicros: metrics.remainingMicros !== null ? metrics.remainingMicros.toString() : null,
        percentUsed: metrics.percentUsed,
        alertLevel: metrics.alertLevel,
        updatedAt: acct.updated_at.toISOString(),
      };
    });

    return OrgBudgetsResponseSchema.parse({
      orgSlug: orgRow.slug,
      timezone,
      month,
      rangeUtc: { from: range.from, to: range.to },
      generatedAt: effectiveNow.toISOString(),
      orgBudgets,
      accountBudgets,
    });
  }
}
