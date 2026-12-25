import { z } from "zod";
import { SlugSchema } from "./common";
import { OrgTimezoneSchema } from "./org";
import { LicenseStatusSchema, ProviderSchema } from "./provider-account";
import {
  NonNegativeMicroUsdSchema,
  UsageMonthSchema,
  UsageRangeUtcSchema,
} from "./usage-analytics";

export const BUDGET_ALERT_LEVELS = ["ok", "warning", "exceeded", "unconfigured"] as const;
export type BudgetAlertLevel = (typeof BUDGET_ALERT_LEVELS)[number];
export const BudgetAlertLevelSchema = z.enum(BUDGET_ALERT_LEVELS);

export const BUDGET_SOURCES = ["org_budget", "default_fallback", "usage_only"] as const;
export type BudgetSource = (typeof BUDGET_SOURCES)[number];
export const BudgetSourceSchema = z.enum(BUDGET_SOURCES);

export const OrgBudgetItemSchema = z
  .object({
    provider: ProviderSchema,
    limitUsdMicros: NonNegativeMicroUsdSchema.nullable(),
    usedUsdMicros: NonNegativeMicroUsdSchema,
    reservedUsdMicros: NonNegativeMicroUsdSchema,
    totalUsdMicros: NonNegativeMicroUsdSchema,
    remainingUsdMicros: NonNegativeMicroUsdSchema.nullable(),
    percentUsed: z.number().nonnegative().nullable(),
    alertLevel: BudgetAlertLevelSchema,
    source: BudgetSourceSchema,
    updatedAt: z.string().nullable(),
  })
  .strict();

export type OrgBudgetItem = z.infer<typeof OrgBudgetItemSchema>;

export const AccountBudgetItemSchema = z
  .object({
    slug: SlugSchema,
    name: z.string(),
    provider: ProviderSchema,
    licenseStatus: LicenseStatusSchema,
    limitUsdMicros: NonNegativeMicroUsdSchema.nullable(),
    usedUsdMicros: NonNegativeMicroUsdSchema,
    reservedUsdMicros: NonNegativeMicroUsdSchema,
    totalUsdMicros: NonNegativeMicroUsdSchema,
    remainingUsdMicros: NonNegativeMicroUsdSchema.nullable(),
    percentUsed: z.number().nonnegative().nullable(),
    alertLevel: BudgetAlertLevelSchema,
    updatedAt: z.string(),
  })
  .strict();

export type AccountBudgetItem = z.infer<typeof AccountBudgetItemSchema>;

export const OrgBudgetsResponseSchema = z
  .object({
    orgSlug: SlugSchema,
    timezone: OrgTimezoneSchema,
    month: UsageMonthSchema,
    rangeUtc: UsageRangeUtcSchema,
    generatedAt: z.string(),
    orgBudgets: z.array(OrgBudgetItemSchema),
    accountBudgets: z.array(AccountBudgetItemSchema),
  })
  .strict();

export type OrgBudgetsResponse = z.infer<typeof OrgBudgetsResponseSchema>;

/** Convert a non-negative USD decimal string (e.g. "5.000000") to integer micro-USD. */
export function parseUsdDecimalStringToMicros(raw: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error("invalid USD decimal value");
  }
  const [intPart, fracPart = ""] = trimmed.split(".");
  return BigInt(intPart!) * 1_000_000n + BigInt(fracPart.slice(0, 6).padEnd(6, "0"));
}

/**
 * Compute remaining micros, percent used (truncated to 2 decimals), and alert level
 * using exact BigInt threshold comparisons so 79.999% never rounds up to 80%.
 */
export function evaluateBudgetMetrics(params: {
  limitMicros: bigint | null;
  usedMicros: bigint;
  reservedMicros: bigint;
}): {
  totalMicros: bigint;
  remainingMicros: bigint | null;
  percentUsed: number | null;
  alertLevel: BudgetAlertLevel;
} {
  const totalMicros = params.usedMicros + params.reservedMicros;
  const limitMicros = params.limitMicros;

  if (limitMicros === null) {
    return {
      totalMicros,
      remainingMicros: null,
      percentUsed: null,
      alertLevel: "unconfigured",
    };
  }

  const remainingMicros = limitMicros > totalMicros ? limitMicros - totalMicros : 0n;

  if (limitMicros === 0n) {
    const exceeded = totalMicros > 0n;
    return {
      totalMicros,
      remainingMicros: 0n,
      percentUsed: exceeded ? 100 : 0,
      alertLevel: exceeded ? "exceeded" : "ok",
    };
  }

  const percentUsed = Number((totalMicros * 10_000n) / limitMicros) / 100;
  let alertLevel: BudgetAlertLevel = "ok";
  if (totalMicros >= limitMicros) {
    alertLevel = "exceeded";
  } else if (totalMicros * 100n >= limitMicros * 80n) {
    alertLevel = "warning";
  }

  return {
    totalMicros,
    remainingMicros,
    percentUsed,
    alertLevel,
  };
}
