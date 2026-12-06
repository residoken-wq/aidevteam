import {
  USAGE_COST_BASIS,
  USAGE_INVOICE_NOTE,
  USAGE_INVOICE_STATUS,
  USAGE_TIMEZONE,
  type UsageAnalyticsResponse,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMicroUsdToUsd, UsageView } from "./usage-view";

const sampleUsage: UsageAnalyticsResponse = {
  basis: USAGE_COST_BASIS,
  invoice: {
    status: USAGE_INVOICE_STATUS,
    note: USAGE_INVOICE_NOTE,
  },
  month: "2026-12",
  timezone: USAGE_TIMEZONE,
  range_utc: {
    from: "2026-11-30T17:00:00.000Z",
    to: "2026-12-31T17:00:00.000Z",
  },
  totals: {
    requests: { total: 3, reserved: 1, completed: 1, failed: 1 },
    tokens: {
      input_tokens: 1000,
      output_tokens: 250,
      cache_read_tokens: 100,
      cache_write_tokens: 25,
      rows_missing_tokens: 2,
    },
    estimated_cost_usd_micros: "15000",
    reserved_open_usd_micros: "4500",
  },
  by_purpose: [
    {
      purpose: "manager_plan",
      requests: { total: 1, reserved: 0, completed: 1, failed: 0 },
      tokens: {
        input_tokens: 1000,
        output_tokens: 250,
        cache_read_tokens: 100,
        cache_write_tokens: 25,
        rows_missing_tokens: 0,
      },
      estimated_cost_usd_micros: "12000",
      reserved_open_usd_micros: "0",
    },
  ],
  by_model: [
    {
      model: "test-model-a",
      requests: { total: 3, reserved: 1, completed: 1, failed: 1 },
      tokens: {
        input_tokens: 1000,
        output_tokens: 250,
        cache_read_tokens: 100,
        cache_write_tokens: 25,
        rows_missing_tokens: 2,
      },
      estimated_cost_usd_micros: "15000",
      reserved_open_usd_micros: "4500",
    },
  ],
  daily: [
    {
      date: "2026-12-01",
      requests: { total: 1, reserved: 0, completed: 1, failed: 0 },
      estimated_cost_usd_micros: "12000",
    },
  ],
  budget: {
    monthly_usd: null,
    scope: "all_orgs",
    used_estimated_usd_micros: "15000",
    reserved_open_usd_micros: "4500",
    remaining_usd_micros: null,
  },
};

describe("UsageView (P7-03)", () => {
  it("always renders the estimate banner, provider invoice 'Chưa nhập', and zero <form> elements", () => {
    const html = renderToStaticMarkup(
      createElement(UsageView, {
        data: sampleUsage,
        month: "2026-12",
        currentMonth: "2026-12",
        orgSlug: "org-test-a",
      }),
    );

    expect(html).toContain('data-testid="usage-estimate-banner"');
    expect(html).toContain("Số tiền là <strong>ước tính</strong> theo bảng giá trong code.");
    expect(html).toContain("Không phải hoá đơn của nhà cung cấp.");
    expect(html).toContain("Đối chiếu hoá đơn trên trang quản trị của nhà cung cấp.");
    expect(html).toContain("Hoá đơn nhà cung cấp");
    expect(html).toContain("Chưa nhập");
    expect(html).toContain("Chưa cấu hình trần");
    expect(html).toContain("làm tròn 2–4 chữ số thập phân");
    expect(html).toContain('href="/usage?month=2026-11"');
    expect(html).not.toContain("<form");
  });

  it("still renders the estimate banner and 'Chưa nhập' when user lacks permission or month is invalid", () => {
    const forbiddenHtml = renderToStaticMarkup(
      createElement(UsageView, {
        data: null,
        month: "2026-12",
        currentMonth: "2026-12",
        orgSlug: "org-test-a",
      }),
    );
    expect(forbiddenHtml).toContain("Số tiền là <strong>ước tính</strong> theo bảng giá trong code.");
    expect(forbiddenHtml).toContain("Chưa nhập");
    expect(forbiddenHtml).not.toContain("<form");

    const invalidHtml = renderToStaticMarkup(
      createElement(UsageView, {
        data: null,
        month: "2026-13",
        currentMonth: "2026-12",
        orgSlug: "org-test-a",
        invalidMonthError: "Định dạng tháng không hợp lệ (cần YYYY-MM).",
      }),
    );
    expect(invalidHtml).toContain("Số tiền là <strong>ước tính</strong> theo bảng giá trong code.");
    expect(invalidHtml).toContain("Chưa nhập");
    expect(invalidHtml).not.toContain("<form");
  });

  it("shows the shared cap and this org's share without a per-org remaining amount or progress bar", () => {
    const html = renderToStaticMarkup(
      createElement(UsageView, {
        data: {
          ...sampleUsage,
          budget: {
            monthly_usd: 25,
            scope: "all_orgs",
            used_estimated_usd_micros: "1500000",
            reserved_open_usd_micros: "250000",
            remaining_usd_micros: null,
          },
        },
        month: "2026-12",
        currentMonth: "2026-12",
        orgSlug: "org-test-a",
      }),
    );

    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain("$25.00");
    expect(html).toContain("$1.50");
    expect(html).toContain("$0.25");
    expect(html).toContain("chung cho mọi tổ chức");
    expect(html).not.toContain("Còn lại");
    expect(html).not.toContain("<form");
  });

  it("formats micro-USD values to 2-4 decimal places without BigInt precision loss", () => {
    expect(formatMicroUsdToUsd("0")).toBe("$0.00");
    expect(formatMicroUsdToUsd("15000")).toBe("$0.015");
    expect(formatMicroUsdToUsd("1234")).toBe("$0.0012");
    expect(formatMicroUsdToUsd("1500000")).toBe("$1.50");
    expect(formatMicroUsdToUsd("-500000")).toBe("-$0.50");
    expect(formatMicroUsdToUsd("9007199254740993000000")).toBe("$9,007,199,254,740,993.00");
  });
});
