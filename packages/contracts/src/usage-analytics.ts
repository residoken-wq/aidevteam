import { z } from "zod";
import { isValidOrgTimezone, OrgTimezoneSchema } from "./org";

export const USAGE_TIMEZONE = "Asia/Ho_Chi_Minh" as const;
export const USAGE_COST_BASIS = "estimate_from_code_pricing_table" as const;
export const USAGE_INVOICE_STATUS = "not_imported" as const;
export const USAGE_INVOICE_NOTE =
  "Hoá đơn nhà cung cấp chưa được nhập. Mọi số tiền hiển thị chỉ là ước tính theo bảng giá trong code; đối chiếu hoá đơn thực tế trên trang quản trị của nhà cung cấp." as const;
export const USAGE_MONTH_WINDOW = 24;
export const USAGE_STATUSES = ["reserved", "completed", "failed"] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

/** Fixed UTC+7 offset for Asia/Ho_Chi_Minh (Vietnam observes no DST). */
const HO_CHI_MINH_OFFSET_MS = 7 * 60 * 60 * 1000;
const MONTH_REGEX = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Money fields are represented in integer micro-USD (1 USD = 1,000,000 micro-USD)
 * as decimal strings so values exceeding Number.MAX_SAFE_INTEGER never lose precision
 * during SQL aggregation, JSON serialization, or BigInt arithmetic.
 */
export const NonNegativeMicroUsdSchema = z
  .string()
  .regex(/^\d+$/, "micro-USD value must be a non-negative integer string");

export const SignedMicroUsdSchema = z
  .string()
  .regex(/^-?\d+$/, "micro-USD value must be an integer string");

export const UsageMonthSchema = z
  .string()
  .regex(MONTH_REGEX, "month must match YYYY-MM");

export const UsageQuerySchema = z
  .object({
    month: UsageMonthSchema.optional(),
  })
  .strict();

export type UsageQuery = z.infer<typeof UsageQuerySchema>;

export const UsageRequestsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  })
  .strict();

export type UsageRequests = z.infer<typeof UsageRequestsSchema>;

export const UsageTokensSchema = z
  .object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    cache_read_tokens: z.number().int().nonnegative(),
    cache_write_tokens: z.number().int().nonnegative(),
    rows_missing_tokens: z.number().int().nonnegative(),
  })
  .strict();

export type UsageTokens = z.infer<typeof UsageTokensSchema>;

const usageBucketMetricsShape = {
  requests: UsageRequestsSchema,
  tokens: UsageTokensSchema,
  estimated_cost_usd_micros: NonNegativeMicroUsdSchema,
  reserved_open_usd_micros: NonNegativeMicroUsdSchema,
};

export const UsageTotalsSchema = z.object(usageBucketMetricsShape).strict();
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

export const UsageByPurposeItemSchema = z
  .object({
    purpose: z.string(),
    ...usageBucketMetricsShape,
  })
  .strict();
export type UsageByPurposeItem = z.infer<typeof UsageByPurposeItemSchema>;

export const UsageByModelItemSchema = z
  .object({
    model: z.string(),
    ...usageBucketMetricsShape,
  })
  .strict();
export type UsageByModelItem = z.infer<typeof UsageByModelItemSchema>;

export const UsageDailyItemSchema = z
  .object({
    date: z.string().regex(DATE_REGEX, "date must match YYYY-MM-DD"),
    requests: UsageRequestsSchema,
    estimated_cost_usd_micros: NonNegativeMicroUsdSchema,
  })
  .strict();
export type UsageDailyItem = z.infer<typeof UsageDailyItemSchema>;

export const UsageBudgetSchema = z
  .object({
    monthly_usd: z.number().positive().nullable(),
    /**
     * The monthly cap (reserveProviderBudget) is enforced on the spend of ALL orgs together.
     * used/reserved below are this org's share only, so a per-org remaining amount cannot be
     * derived without exposing other orgs' spend: remaining_usd_micros is always null.
     */
    scope: z.literal("all_orgs"),
    used_estimated_usd_micros: NonNegativeMicroUsdSchema,
    reserved_open_usd_micros: NonNegativeMicroUsdSchema,
    remaining_usd_micros: z.null(),
  })
  .strict();
export type UsageBudget = z.infer<typeof UsageBudgetSchema>;

export const UsageInvoiceSchema = z
  .object({
    status: z.literal(USAGE_INVOICE_STATUS),
    note: z.string(),
  })
  .strict();
export type UsageInvoice = z.infer<typeof UsageInvoiceSchema>;

export const UsageRangeUtcSchema = z
  .object({
    from: z.string(),
    to: z.string(),
  })
  .strict();

export const UsageAnalyticsResponseSchema = z
  .object({
    basis: z.literal(USAGE_COST_BASIS),
    invoice: UsageInvoiceSchema,
    month: UsageMonthSchema,
    timezone: OrgTimezoneSchema,
    range_utc: UsageRangeUtcSchema,
    totals: UsageTotalsSchema,
    by_purpose: z.array(UsageByPurposeItemSchema),
    by_model: z.array(UsageByModelItemSchema),
    daily: z.array(UsageDailyItemSchema),
    budget: UsageBudgetSchema,
  })
  .strict();

export type UsageAnalyticsResponse = z.infer<typeof UsageAnalyticsResponseSchema>;

export interface UsageRowInput {
  model: string;
  purpose: string;
  status: UsageStatus;
  reserved_usd_micros: string | number | bigint;
  cost_usd_micros: string | number | bigint | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  created_at: Date | string;
}

function toTimestampMs(input: Date | string): number {
  const ms = input instanceof Date ? input.getTime() : Date.parse(input);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid timestamp: ${String(input)}`);
  }
  return ms;
}

function getZonedParts(
  input: Date | string,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  if (!isValidOrgTimezone(timeZone)) {
    throw new Error(`Invalid timezone: ${timeZone}`);
  }
  const date = new Date(toTimestampMs(input));
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const byType = new Map<string, string>();
  for (const part of parts) {
    byType.set(part.type, part.value);
  }
  const year = Number(byType.get("year"));
  const month = Number(byType.get("month"));
  const day = Number(byType.get("day"));
  const hour = Number(byType.get("hour"));
  const minute = Number(byType.get("minute"));
  const second = Number(byType.get("second"));
  if ([year, month, day, hour, minute, second].some(Number.isNaN)) {
    throw new Error(`Failed to format date parts in timezone: ${timeZone}`);
  }
  return { year, month, day, hour, minute, second };
}

function zonedMonthStartUtcMs(year: number, monthNumber: number, timeZone: string): number {
  const utcGuess = Date.UTC(year, monthNumber - 1, 1, 0, 0, 0, 0);
  const p1 = getZonedParts(new Date(utcGuess), timeZone);
  const offset1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second, 0) - utcGuess;
  const candidate1 = utcGuess - offset1;
  const p2 = getZonedParts(new Date(candidate1), timeZone);
  const offset2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second, 0) - candidate1;
  return utcGuess - offset2;
}

/** Format a UTC Date/ISO timestamp as YYYY-MM-DD in the given IANA timezone. */
export function toDateStringInTimezone(
  input: Date | string,
  timeZone: string = USAGE_TIMEZONE,
): string {
  if (timeZone === USAGE_TIMEZONE) {
    const vnDate = new Date(toTimestampMs(input) + HO_CHI_MINH_OFFSET_MS);
    return vnDate.toISOString().slice(0, 10);
  }
  const p = getZonedParts(input, timeZone);
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Format a UTC Date/ISO timestamp as YYYY-MM in the given IANA timezone. */
export function toMonthStringInTimezone(
  input: Date | string,
  timeZone: string = USAGE_TIMEZONE,
): string {
  return toDateStringInTimezone(input, timeZone).slice(0, 7);
}

/** Current YYYY-MM in the given IANA timezone. */
export function getCurrentMonthInTimezone(
  timeZone: string = USAGE_TIMEZONE,
  now: Date = new Date(),
): string {
  return toMonthStringInTimezone(now, timeZone);
}

/** Format a UTC Date/ISO timestamp as YYYY-MM-DD in Asia/Ho_Chi_Minh (UTC+7). */
export function toHoChiMinhDateString(input: Date | string): string {
  return toDateStringInTimezone(input, USAGE_TIMEZONE);
}

/** Format a UTC Date/ISO timestamp as YYYY-MM in Asia/Ho_Chi_Minh (UTC+7). */
export function toHoChiMinhMonthString(input: Date | string): string {
  return toMonthStringInTimezone(input, USAGE_TIMEZONE);
}

/** Current YYYY-MM in Asia/Ho_Chi_Minh. */
export function getCurrentHoChiMinhMonth(now: Date = new Date()): string {
  return getCurrentMonthInTimezone(USAGE_TIMEZONE, now);
}

function parseMonthParts(month: string): { year: number; monthNumber: number; index: number } | null {
  const match = MONTH_REGEX.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  return { year, monthNumber, index: year * 12 + (monthNumber - 1) };
}

/** Shift a YYYY-MM month string by deltaMonths. */
export function shiftUsageMonth(month: string, deltaMonths: number): string {
  const parsed = parseMonthParts(month);
  if (!parsed) {
    throw new Error(`Invalid month: ${month}`);
  }
  const shiftedIndex = parsed.index + deltaMonths;
  const year = Math.floor(shiftedIndex / 12);
  const monthNumber = ((shiftedIndex % 12) + 12) % 12 + 1;
  return `${String(year).padStart(4, "0")}-${String(monthNumber).padStart(2, "0")}`;
}

/** Compute the UTC [from, to) half-open bounds for a YYYY-MM month in the given IANA timezone. */
export function getMonthRangeUtc(
  month: string,
  timeZone: string = USAGE_TIMEZONE,
): {
  from: string;
  to: string;
  startTimestampLocal: string;
} {
  const parsed = parseMonthParts(month);
  if (!parsed) {
    throw new Error(`Invalid month: ${month}`);
  }
  const fromUtcMs =
    timeZone === USAGE_TIMEZONE
      ? Date.UTC(parsed.year, parsed.monthNumber - 1, 1, 0, 0, 0, 0) - HO_CHI_MINH_OFFSET_MS
      : zonedMonthStartUtcMs(parsed.year, parsed.monthNumber, timeZone);
  const nextYear = parsed.monthNumber === 12 ? parsed.year + 1 : parsed.year;
  const nextMonth = parsed.monthNumber === 12 ? 1 : parsed.monthNumber + 1;
  const toUtcMs =
    timeZone === USAGE_TIMEZONE
      ? Date.UTC(parsed.year, parsed.monthNumber, 1, 0, 0, 0, 0) - HO_CHI_MINH_OFFSET_MS
      : zonedMonthStartUtcMs(nextYear, nextMonth, timeZone);
  return {
    from: new Date(fromUtcMs).toISOString(),
    to: new Date(toUtcMs).toISOString(),
    startTimestampLocal: `${month}-01 00:00:00`,
  };
}

export type ResolveUsageMonthResult =
  | {
      ok: true;
      month: string;
      currentMonth: string;
      rangeUtc: { from: string; to: string };
      startTimestampLocal: string;
    }
  | {
      ok: false;
      code: "invalid_month_format" | "month_out_of_range";
      message: string;
    };

/**
 * Validate and resolve the target YYYY-MM month in Asia/Ho_Chi_Minh.
 * Defaults to the current Ho Chi Minh month when omitted; rejects malformed
 * values or months outside the rolling 24-month window [current-23, current].
 */
export function resolveUsageMonth(
  month: string | undefined,
  now: Date = new Date(),
  timeZone: string = USAGE_TIMEZONE,
): ResolveUsageMonthResult {
  const currentMonth = getCurrentMonthInTimezone(timeZone, now);
  const currentParts = parseMonthParts(currentMonth)!;
  const target = month ?? currentMonth;
  const targetParts = parseMonthParts(target);
  if (!targetParts) {
    return {
      ok: false,
      code: "invalid_month_format",
      message: "month must be in YYYY-MM format",
    };
  }
  const diff = currentParts.index - targetParts.index;
  if (diff < 0 || diff >= USAGE_MONTH_WINDOW) {
    return {
      ok: false,
      code: "month_out_of_range",
      message: `month must be within the last ${USAGE_MONTH_WINDOW} months in ${timeZone}`,
    };
  }
  const range = getMonthRangeUtc(target, timeZone);
  return {
    ok: true,
    month: target,
    currentMonth,
    rangeUtc: { from: range.from, to: range.to },
    startTimestampLocal: range.startTimestampLocal,
  };
}

function toBigInt(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new Error(`Invalid integer micro-USD value: ${value}`);
    }
    return BigInt(value);
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Invalid decimal micro-USD string: ${value}`);
  }
  return BigInt(trimmed);
}

/** Exact BigInt sum of micro-USD values, returned as a decimal integer string. */
export function sumMicroUsd(
  values: ReadonlyArray<string | number | bigint | null | undefined>,
): string {
  let acc = 0n;
  for (const v of values) {
    acc += toBigInt(v);
  }
  return acc.toString();
}

/**
 * Compute budget summary in micro-USD.
 * The cap applies to all orgs together (reserveProviderBudget filters by provider only), while
 * used/reserved are this org's share. remaining_usd_micros is therefore always null: computing it
 * from one org's share would overstate the headroom, and using all orgs' spend would leak data.
 */
export function computeUsageBudget(params: {
  monthlyUsd: number | null;
  usedEstimatedUsdMicros: string | bigint;
  reservedOpenUsdMicros: string | bigint;
}): UsageBudget {
  const used = toBigInt(params.usedEstimatedUsdMicros);
  const reserved = toBigInt(params.reservedOpenUsdMicros);
  return {
    monthly_usd: params.monthlyUsd,
    scope: "all_orgs",
    used_estimated_usd_micros: used.toString(),
    reserved_open_usd_micros: reserved.toString(),
    remaining_usd_micros: null,
  };
}

interface MutableBucket {
  requests: UsageRequests;
  tokens: UsageTokens;
  estimatedCostMicros: bigint;
  reservedOpenMicros: bigint;
}

function createEmptyBucket(): MutableBucket {
  return {
    requests: { total: 0, reserved: 0, completed: 0, failed: 0 },
    tokens: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      rows_missing_tokens: 0,
    },
    estimatedCostMicros: 0n,
    reservedOpenMicros: 0n,
  };
}

function addRowToBucket(bucket: MutableBucket, row: UsageRowInput): void {
  bucket.requests.total += 1;
  bucket.requests[row.status] += 1;

  if (row.input_tokens === null || row.output_tokens === null) {
    bucket.tokens.rows_missing_tokens += 1;
  }
  if (row.input_tokens !== null) bucket.tokens.input_tokens += row.input_tokens;
  if (row.output_tokens !== null) bucket.tokens.output_tokens += row.output_tokens;
  if (row.cache_read_tokens !== null) bucket.tokens.cache_read_tokens += row.cache_read_tokens;
  if (row.cache_write_tokens !== null) bucket.tokens.cache_write_tokens += row.cache_write_tokens;

  if ((row.status === "completed" || row.status === "failed") && row.cost_usd_micros !== null) {
    bucket.estimatedCostMicros += toBigInt(row.cost_usd_micros);
  } else if (row.status === "reserved") {
    bucket.reservedOpenMicros += toBigInt(row.reserved_usd_micros);
  }
}

function finalizeBucket(bucket: MutableBucket): UsageTotals {
  return {
    requests: bucket.requests,
    tokens: bucket.tokens,
    estimated_cost_usd_micros: bucket.estimatedCostMicros.toString(),
    reserved_open_usd_micros: bucket.reservedOpenMicros.toString(),
  };
}

function compareBucketsDesc<T extends { estimated_cost_usd_micros: string; requests: UsageRequests }>(
  a: T,
  b: T,
  keyA: string,
  keyB: string,
): number {
  const diffCost = BigInt(b.estimated_cost_usd_micros) - BigInt(a.estimated_cost_usd_micros);
  if (diffCost !== 0n) return diffCost > 0n ? 1 : -1;
  if (b.requests.total !== a.requests.total) return b.requests.total - a.requests.total;
  return keyA.localeCompare(keyB);
}

/**
 * Pure aggregation of provider_usage rows for a given Asia/Ho_Chi_Minh month.
 * Filters rows by [range_utc.from, range_utc.to) in Asia/Ho_Chi_Minh, sums micro-USD with BigInt,
 * and returns a strict UsageAnalyticsResponse without any request_id or invoice amount fields.
 */
export function aggregateUsageRows(
  rows: readonly UsageRowInput[],
  options: { month: string; monthlyBudgetUsd: number | null; timezone?: string },
): UsageAnalyticsResponse {
  const timezone = options.timezone ?? USAGE_TIMEZONE;
  const range = getMonthRangeUtc(options.month, timezone);
  const fromMs = Date.parse(range.from);
  const toMs = Date.parse(range.to);

  const totalsBucket = createEmptyBucket();
  const purposeMap = new Map<string, MutableBucket>();
  const modelMap = new Map<string, MutableBucket>();
  const dailyMap = new Map<string, { requests: UsageRequests; estimatedCostMicros: bigint }>();

  for (const row of rows) {
    const ms = toTimestampMs(row.created_at);
    if (ms < fromMs || ms >= toMs) continue;

    addRowToBucket(totalsBucket, row);

    let pBucket = purposeMap.get(row.purpose);
    if (!pBucket) {
      pBucket = createEmptyBucket();
      purposeMap.set(row.purpose, pBucket);
    }
    addRowToBucket(pBucket, row);

    let mBucket = modelMap.get(row.model);
    if (!mBucket) {
      mBucket = createEmptyBucket();
      modelMap.set(row.model, mBucket);
    }
    addRowToBucket(mBucket, row);

    const dateStr = toDateStringInTimezone(row.created_at, timezone);
    let dBucket = dailyMap.get(dateStr);
    if (!dBucket) {
      dBucket = {
        requests: { total: 0, reserved: 0, completed: 0, failed: 0 },
        estimatedCostMicros: 0n,
      };
      dailyMap.set(dateStr, dBucket);
    }
    dBucket.requests.total += 1;
    dBucket.requests[row.status] += 1;
    if ((row.status === "completed" || row.status === "failed") && row.cost_usd_micros !== null) {
      dBucket.estimatedCostMicros += toBigInt(row.cost_usd_micros);
    }
  }

  const totals = finalizeBucket(totalsBucket);
  const byPurpose = [...purposeMap.entries()]
    .map(([purpose, b]) => ({ purpose, ...finalizeBucket(b) }))
    .sort((a, b) => compareBucketsDesc(a, b, a.purpose, b.purpose));

  const byModel = [...modelMap.entries()]
    .map(([model, b]) => ({ model, ...finalizeBucket(b) }))
    .sort((a, b) => compareBucketsDesc(a, b, a.model, b.model));

  const daily = [...dailyMap.entries()]
    .sort(([d1], [d2]) => d1.localeCompare(d2))
    .map(([date, b]) => ({
      date,
      requests: b.requests,
      estimated_cost_usd_micros: b.estimatedCostMicros.toString(),
    }));

  return UsageAnalyticsResponseSchema.parse({
    basis: USAGE_COST_BASIS,
    invoice: {
      status: USAGE_INVOICE_STATUS,
      note: USAGE_INVOICE_NOTE,
    },
    month: options.month,
    timezone,
    range_utc: { from: range.from, to: range.to },
    totals,
    by_purpose: byPurpose,
    by_model: byModel,
    daily,
    budget: computeUsageBudget({
      monthlyUsd: options.monthlyBudgetUsd,
      usedEstimatedUsdMicros: totals.estimated_cost_usd_micros,
      reservedOpenUsdMicros: totals.reserved_open_usd_micros,
    }),
  });
}

/**
 * Combine pre-aggregated SQL buckets (by_purpose, by_model, daily) into a validated
 * UsageAnalyticsResponse using BigInt arithmetic for totals and budget.
 */
export function buildUsageResponseFromAggregates(params: {
  month: string;
  timezone?: string;
  rangeUtc: { from: string; to: string };
  monthlyBudgetUsd: number | null;
  byPurpose: UsageByPurposeItem[];
  byModel: UsageByModelItem[];
  daily: UsageDailyItem[];
}): UsageAnalyticsResponse {
  const totalRequests: UsageRequests = { total: 0, reserved: 0, completed: 0, failed: 0 };
  const totalTokens: UsageTokens = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    rows_missing_tokens: 0,
  };
  let estimatedCostMicros = 0n;
  let reservedOpenMicros = 0n;

  for (const item of params.byPurpose) {
    totalRequests.total += item.requests.total;
    totalRequests.reserved += item.requests.reserved;
    totalRequests.completed += item.requests.completed;
    totalRequests.failed += item.requests.failed;

    totalTokens.input_tokens += item.tokens.input_tokens;
    totalTokens.output_tokens += item.tokens.output_tokens;
    totalTokens.cache_read_tokens += item.tokens.cache_read_tokens;
    totalTokens.cache_write_tokens += item.tokens.cache_write_tokens;
    totalTokens.rows_missing_tokens += item.tokens.rows_missing_tokens;

    estimatedCostMicros += toBigInt(item.estimated_cost_usd_micros);
    reservedOpenMicros += toBigInt(item.reserved_open_usd_micros);
  }

  const byPurpose = [...params.byPurpose].sort((a, b) =>
    compareBucketsDesc(a, b, a.purpose, b.purpose),
  );
  const byModel = [...params.byModel].sort((a, b) =>
    compareBucketsDesc(a, b, a.model, b.model),
  );
  const daily = [...params.daily].sort((a, b) => a.date.localeCompare(b.date));

  const totals: UsageTotals = {
    requests: totalRequests,
    tokens: totalTokens,
    estimated_cost_usd_micros: estimatedCostMicros.toString(),
    reserved_open_usd_micros: reservedOpenMicros.toString(),
  };

  return UsageAnalyticsResponseSchema.parse({
    basis: USAGE_COST_BASIS,
    invoice: {
      status: USAGE_INVOICE_STATUS,
      note: USAGE_INVOICE_NOTE,
    },
    month: params.month,
    timezone: params.timezone ?? USAGE_TIMEZONE,
    range_utc: params.rangeUtc,
    totals,
    by_purpose: byPurpose,
    by_model: byModel,
    daily,
    budget: computeUsageBudget({
      monthlyUsd: params.monthlyBudgetUsd,
      usedEstimatedUsdMicros: totals.estimated_cost_usd_micros,
      reservedOpenUsdMicros: totals.reserved_open_usd_micros,
    }),
  });
}
