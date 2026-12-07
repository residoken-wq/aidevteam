import { describe, expect, it } from "vitest";
import {
  aggregateUsageRows,
  computeUsageBudget,
  resolveUsageMonth,
  shiftUsageMonth,
  sumMicroUsd,
  toHoChiMinhDateString,
  toHoChiMinhMonthString,
  USAGE_COST_BASIS,
  USAGE_INVOICE_STATUS,
  USAGE_TIMEZONE,
  UsageAnalyticsResponseSchema,
  type UsageRowInput,
} from "./usage-analytics";

describe("usage-analytics contracts (P7-03)", () => {
  it("computes remaining_usd_micros as null when monthly_usd cap is null (never guesses)", () => {
    const budget = computeUsageBudget({
      monthlyUsd: null,
      usedEstimatedUsdMicros: "1500000",
      reservedOpenUsdMicros: "250000",
    });

    expect(budget).toEqual({
      monthly_usd: null,
      scope: "all_orgs",
      used_estimated_usd_micros: "1500000",
      reserved_open_usd_micros: "250000",
      remaining_usd_micros: null,
    });
  });

  it("never derives remaining_usd_micros from one org's share, even when the shared cap is configured", () => {
    const budget = computeUsageBudget({
      monthlyUsd: 25.5,
      usedEstimatedUsdMicros: "10000000",
      reservedOpenUsdMicros: "2500000",
    });

    expect(budget).toEqual({
      monthly_usd: 25.5,
      scope: "all_orgs",
      used_estimated_usd_micros: "10000000",
      reserved_open_usd_micros: "2500000",
      remaining_usd_micros: null,
    });
  });

  it("sums large micro-USD values above Number.MAX_SAFE_INTEGER without precision loss", () => {
    const a = "9007199254740991"; // Number.MAX_SAFE_INTEGER
    const b = "9007199254740995";
    const total = sumMicroUsd([a, b, "4"]);
    expect(total).toBe("18014398509481990");

    const rows: UsageRowInput[] = [
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "completed",
        reserved_usd_micros: "0",
        cost_usd_micros: a,
        input_tokens: 100,
        output_tokens: 50,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        created_at: "2026-12-05T10:00:00Z",
      },
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "failed",
        reserved_usd_micros: "0",
        cost_usd_micros: b,
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
        cache_write_tokens: null,
        created_at: "2026-12-05T11:00:00Z",
      },
      {
        model: "test-model-a",
        purpose: "coding_patch",
        status: "reserved",
        reserved_usd_micros: "9007199254740999",
        cost_usd_micros: null,
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
        cache_write_tokens: null,
        created_at: "2026-12-05T12:00:00Z",
      },
    ];

    const res = aggregateUsageRows(rows, { month: "2026-12", monthlyBudgetUsd: null });
    expect(res.totals.estimated_cost_usd_micros).toBe("18014398509481986");
    expect(res.totals.reserved_open_usd_micros).toBe("9007199254740999");
    expect(res.budget.remaining_usd_micros).toBeNull();
    expect(() => UsageAnalyticsResponseSchema.parse(res)).not.toThrow();
  });

  it("counts rows_missing_tokens accurately and sums only non-null token values", () => {
    const rows: UsageRowInput[] = [
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "completed",
        reserved_usd_micros: "100",
        cost_usd_micros: "90",
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_tokens: 300,
        cache_write_tokens: 50,
        created_at: "2026-12-02T03:00:00Z",
      },
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "completed",
        reserved_usd_micros: "100",
        cost_usd_micros: "80",
        input_tokens: 500,
        output_tokens: 100,
        cache_read_tokens: null,
        cache_write_tokens: null,
        created_at: "2026-12-02T04:00:00Z",
      },
      {
        model: "test-model-a",
        purpose: "manager_review",
        status: "failed",
        reserved_usd_micros: "100",
        cost_usd_micros: "0",
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
        cache_write_tokens: null,
        created_at: "2026-12-02T05:00:00Z",
      },
      {
        model: "test-model-a",
        purpose: "coding_patch",
        status: "reserved",
        reserved_usd_micros: "500",
        cost_usd_micros: null,
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
        cache_write_tokens: null,
        created_at: "2026-12-02T06:00:00Z",
      },
    ];

    const res = aggregateUsageRows(rows, { month: "2026-12", monthlyBudgetUsd: 10 });
    expect(res.totals.tokens).toEqual({
      input_tokens: 1500,
      output_tokens: 300,
      cache_read_tokens: 300,
      cache_write_tokens: 50,
      rows_missing_tokens: 2,
    });
    expect(res.totals.requests).toEqual({
      total: 4,
      reserved: 1,
      completed: 2,
      failed: 1,
    });
    expect(res.basis).toBe(USAGE_COST_BASIS);
    expect(res.invoice.status).toBe(USAGE_INVOICE_STATUS);
    expect(res.timezone).toBe(USAGE_TIMEZONE);
  });

  it("slices months by Asia/Ho_Chi_Minh: 2026-11-30T17:30:00Z belongs to 2026-12 (00:30 Dec 01 VN time)", () => {
    const boundaryDec = "2026-11-30T17:30:00Z";
    const boundaryNov = "2026-11-30T16:30:00Z";

    expect(toHoChiMinhMonthString(boundaryDec)).toBe("2026-12");
    expect(toHoChiMinhDateString(boundaryDec)).toBe("2026-12-01");
    expect(toHoChiMinhMonthString(boundaryNov)).toBe("2026-11");
    expect(toHoChiMinhDateString(boundaryNov)).toBe("2026-11-30");

    const rows: UsageRowInput[] = [
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "completed",
        reserved_usd_micros: "1000",
        cost_usd_micros: "1200",
        input_tokens: 100,
        output_tokens: 20,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        created_at: boundaryDec,
      },
      {
        model: "test-model-a",
        purpose: "manager_plan",
        status: "completed",
        reserved_usd_micros: "1000",
        cost_usd_micros: "9999",
        input_tokens: 500,
        output_tokens: 90,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        created_at: boundaryNov,
      },
    ];

    const decRes = aggregateUsageRows(rows, { month: "2026-12", monthlyBudgetUsd: null });
    expect(decRes.range_utc).toEqual({
      from: "2026-11-30T17:00:00.000Z",
      to: "2026-12-31T17:00:00.000Z",
    });
    expect(decRes.totals.requests.total).toBe(1);
    expect(decRes.totals.estimated_cost_usd_micros).toBe("1200");
    expect(decRes.daily).toEqual([
      {
        date: "2026-12-01",
        requests: { total: 1, reserved: 0, completed: 1, failed: 0 },
        estimated_cost_usd_micros: "1200",
      },
    ]);

    const novRes = aggregateUsageRows(rows, { month: "2026-11", monthlyBudgetUsd: null });
    expect(novRes.totals.requests.total).toBe(1);
    expect(novRes.totals.estimated_cost_usd_micros).toBe("9999");
  });

  it("validates month format and 24-month rolling window in Asia/Ho_Chi_Minh", () => {
    // 2026-11-30T17:30:00Z is 2026-12-01 00:30 in Asia/Ho_Chi_Minh -> current month is 2026-12
    const now = new Date("2026-11-30T17:30:00Z");

    const omitted = resolveUsageMonth(undefined, now);
    expect(omitted.ok).toBe(true);
    if (omitted.ok) {
      expect(omitted.month).toBe("2026-12");
      expect(omitted.currentMonth).toBe("2026-12");
    }

    expect(resolveUsageMonth("2025-01", now).ok).toBe(true); // 23 months back (within 24 months)
    expect(resolveUsageMonth("2024-12", now)).toMatchObject({ ok: false, code: "month_out_of_range" });
    expect(resolveUsageMonth("2027-01", now)).toMatchObject({ ok: false, code: "month_out_of_range" });
    expect(resolveUsageMonth("2026-13", now)).toMatchObject({ ok: false, code: "invalid_month_format" });
    expect(resolveUsageMonth("2026-00", now)).toMatchObject({ ok: false, code: "invalid_month_format" });
    expect(resolveUsageMonth("not-a-month", now)).toMatchObject({ ok: false, code: "invalid_month_format" });

    expect(shiftUsageMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftUsageMonth("2026-12", 1)).toBe("2027-01");
  });
});
