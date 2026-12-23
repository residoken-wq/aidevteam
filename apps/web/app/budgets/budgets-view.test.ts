import type { OrgBudgetsResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatDateTime } from "../../lib/datetime";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));

import { BudgetsView } from "./budgets-view";

const sampleBudgets: OrgBudgetsResponse = {
  orgSlug: "alpha-org",
  timezone: "Asia/Ho_Chi_Minh",
  month: "2026-12",
  rangeUtc: {
    from: "2026-11-30T17:00:00.000Z",
    to: "2026-12-31T17:00:00.000Z",
  },
  generatedAt: "2026-12-23T10:00:00.000Z",
  orgBudgets: [
    {
      provider: "anthropic",
      limitUsdMicros: "10000000",
      usedUsdMicros: "7000000",
      reservedUsdMicros: "1500000",
      totalUsdMicros: "8500000",
      remainingUsdMicros: "1500000",
      percentUsed: 85,
      alertLevel: "warning",
      source: "org_budget",
      updatedAt: "2026-12-20T05:30:00.000Z",
    },
    {
      provider: "openai",
      limitUsdMicros: "5000000",
      usedUsdMicros: "5000000",
      reservedUsdMicros: "500000",
      totalUsdMicros: "5500000",
      remainingUsdMicros: "0",
      percentUsed: 110,
      alertLevel: "exceeded",
      source: "org_budget",
      updatedAt: "2026-12-21T08:00:00.000Z",
    },
  ],
  accountBudgets: [
    {
      slug: "claude-main",
      name: "Claude Alpha",
      provider: "anthropic",
      licenseStatus: "approved",
      limitUsdMicros: "5000000",
      usedUsdMicros: "4200000",
      reservedUsdMicros: "0",
      totalUsdMicros: "4200000",
      remainingUsdMicros: "800000",
      percentUsed: 84,
      alertLevel: "warning",
      updatedAt: "2026-12-22T01:15:00.000Z",
    },
    {
      slug: "claude-unbounded",
      name: "Claude Backup",
      provider: "anthropic",
      licenseStatus: "approved",
      limitUsdMicros: null,
      usedUsdMicros: "100000",
      reservedUsdMicros: "0",
      totalUsdMicros: "100000",
      remainingUsdMicros: null,
      percentUsed: null,
      alertLevel: "unconfigured",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
  ],
};

describe("BudgetsView (MO-15)", () => {
  it("renders read-only org and account budget tables with progress bars, >=80% and >=100% alerts, and zero forms", () => {
    const html = renderToStaticMarkup(
      createElement(BudgetsView, {
        data: sampleBudgets,
        orgSlug: "alpha-org",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    );

    expect(html).toContain('data-testid="budgets-readonly-banner"');
    expect(html).toContain("chỉ đọc");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
    expect(html).toContain('data-testid="budgets-alert-exceeded"');
    expect(html).toContain("Vượt hạn mức (≥ 100%)");
    expect(html).toContain("Cảnh báo (≥ 80%)");
    expect(html).toContain("Chưa đặt hạn mức");
    expect(html).toContain("<progress");
    expect(html).toContain("85.00%");
    expect(html).toContain("110.00%");
    expect(html).toContain("84.00%");
    expect(html).toContain("$10.00");
    expect(html).toContain("$8.50");
    expect(html).toContain("Claude Alpha");
    expect(html).toContain("claude-main");
    expect(html).toContain("Không giới hạn riêng");

    // Verify formatDateTime in org timezone (Asia/Ho_Chi_Minh = UTC+7 -> 17:00)
    const expectedGen = formatDateTime(sampleBudgets.generatedAt, "Asia/Ho_Chi_Minh");
    expect(html).toContain(expectedGen);
  });

  it("renders warning banner when highest alert is >= 80% (warning) without exceeded items", () => {
    const warningOnly: OrgBudgetsResponse = {
      ...sampleBudgets,
      orgBudgets: [sampleBudgets.orgBudgets[0]!],
      accountBudgets: [sampleBudgets.accountBudgets[0]!],
    };
    const html = renderToStaticMarkup(
      createElement(BudgetsView, {
        data: warningOnly,
        orgSlug: "alpha-org",
        timezone: "UTC",
      }),
    );

    expect(html).toContain('data-testid="budgets-alert-warning"');
    expect(html).not.toContain('data-testid="budgets-alert-exceeded"');
    expect(html).toContain(formatDateTime(warningOnly.generatedAt, "UTC"));
  });

  it("renders permission message when data is null and empty states when lists are empty", () => {
    const forbiddenHtml = renderToStaticMarkup(
      createElement(BudgetsView, {
        data: null,
        orgSlug: "alpha-org",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    );
    expect(forbiddenHtml).toContain('data-testid="budgets-forbidden"');
    expect(forbiddenHtml).toContain("provider_account:read");
    expect(forbiddenHtml).not.toContain("<form");

    const emptyHtml = renderToStaticMarkup(
      createElement(BudgetsView, {
        data: {
          ...sampleBudgets,
          orgBudgets: [],
          accountBudgets: [],
        },
        orgSlug: "alpha-org",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    );
    expect(emptyHtml).toContain('data-testid="empty-org-budgets"');
    expect(emptyHtml).toContain('data-testid="empty-account-budgets"');
  });
});
