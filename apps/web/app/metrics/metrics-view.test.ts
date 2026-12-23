import fs from "node:fs";
import path from "node:path";
import type { RunMetricsResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ALERT_STATE_META, RunMetricsView } from "./metrics-view";

describe("RunMetricsView (P7-02)", () => {
  const viewPath = path.resolve(__dirname, "./metrics-view.tsx");
  const pagePath = path.resolve(__dirname, "./page.tsx");

  it("is strictly read-only with no forms, buttons, dangerouslySetInnerHTML, or innerHTML", () => {
    const viewCode = fs.readFileSync(viewPath, "utf-8");
    const pageCode = fs.readFileSync(pagePath, "utf-8");
    expect(viewCode).not.toContain("dangerouslySetInnerHTML");
    expect(pageCode).not.toContain("dangerouslySetInnerHTML");
    expect(viewCode).not.toContain(".innerHTML");
    expect(pageCode).not.toContain(".innerHTML");
    expect(viewCode).not.toMatch(/<form\b/i);
    expect(pageCode).not.toMatch(/<form\b/i);
    expect(viewCode).not.toMatch(/<button\b/i);
    expect(pageCode).not.toMatch(/<button\b/i);
  });

  it("renders all 4 alert states, fixed notice, truncated warning, window links, UTC+VN timestamp, and escaped DB text", () => {
    const data: RunMetricsResponse = {
      window: "24h",
      generated_at: "2026-12-06T12:00:00.000Z",
      stale_ms: 30_000,
      truncated: true,
      counts: {
        QUEUED: 2,
        RUNNING: 1,
        SUCCEEDED: 8,
        FAILED: 2,
        CANCELLED: 1,
        INTERRUPTED: 0,
      },
      failure_rate: 0.2,
      queue_wait_ms: { count: 10, p50: 150, p95: 1200, max: 3000 },
      run_duration_ms: { count: 10, p50: 2500, p95: 8000, max: 12000 },
      top_error_codes: [
        { error_code: '<script>alert("xss")</script>', count: 2 },
      ],
      backlog: {
        due: 1,
        waiting_retry: 1,
        oldest_due_queued_at: "2026-12-06T11:50:00.000Z",
      },
      stuck: {
        running_unconfirmed: 1,
        queued_over_threshold: 1,
      },
      thresholds: {
        failure_rate_above: 0.1,
        queue_wait_p95_above_ms: 5000,
        queued_max_age_ms: null,
        running_unconfirmed_above: 0,
      },
      alerts: [
        { rule: "failure_rate_above", state: "firing", value: 0.2, threshold: 0.1 },
        { rule: "queue_wait_p95_above_ms", state: "ok", value: 1200, threshold: 5000 },
        { rule: "queued_max_age_ms", state: "not_configured", value: null, threshold: null },
        { rule: "running_unconfirmed_above", state: "no_data", value: null, threshold: 0 },
      ],
    };

    const html = renderToStaticMarkup(createElement(RunMetricsView, { data }));

    expect(html).toContain('href="/metrics?window=24h"');
    expect(html).toContain('href="/metrics?window=7d"');
    expect(html).toContain("Số liệu tính lúc 2026-12-06T12:00:00.000Z");
    expect(html).toContain("UTC+7");
    expect(html).toContain('data-testid="metrics-truncated-warning"');
    expect(html).toContain("Cảnh báo chỉ hiển thị, chưa gửi thông báo.");

    // All 4 alert states rendered with exact Vietnamese labels
    expect(html).toContain('data-state="firing"');
    expect(html).toContain('data-state="ok"');
    expect(html).toContain('data-state="not_configured"');
    expect(html).toContain('data-state="no_data"');
    expect(html).toContain(ALERT_STATE_META.firing.label);
    expect(html).toContain(ALERT_STATE_META.ok.label);
    expect(html).toContain("Chưa cấu hình ngưỡng");
    expect(html).toContain("Không có dữ liệu");

    // Plain-text escaping for error_code from DB
    expect(html).not.toMatch(/<script\b/i);
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });

  it("omits truncated warning when truncated=false and renders empty top_error_codes state", () => {
    const data: RunMetricsResponse = {
      window: "7d",
      generated_at: "2026-12-06T12:00:00.000Z",
      stale_ms: 30_000,
      truncated: false,
      counts: {
        QUEUED: 0,
        RUNNING: 0,
        SUCCEEDED: 0,
        FAILED: 0,
        CANCELLED: 0,
        INTERRUPTED: 0,
      },
      failure_rate: null,
      queue_wait_ms: { count: 0, p50: null, p95: null, max: null },
      run_duration_ms: { count: 0, p50: null, p95: null, max: null },
      top_error_codes: [],
      backlog: { due: 0, waiting_retry: 0, oldest_due_queued_at: null },
      stuck: { running_unconfirmed: 0, queued_over_threshold: null },
      thresholds: {
        failure_rate_above: null,
        queue_wait_p95_above_ms: null,
        queued_max_age_ms: null,
        running_unconfirmed_above: null,
      },
      alerts: [
        { rule: "failure_rate_above", state: "not_configured", value: null, threshold: null },
        { rule: "queue_wait_p95_above_ms", state: "not_configured", value: null, threshold: null },
        { rule: "queued_max_age_ms", state: "not_configured", value: null, threshold: null },
        { rule: "running_unconfirmed_above", state: "not_configured", value: null, threshold: null },
      ],
    };

    const html = renderToStaticMarkup(createElement(RunMetricsView, { data }));
    expect(html).not.toContain('data-testid="metrics-truncated-warning"');
    expect(html).toContain('data-testid="metrics-top-errors-empty"');
  });

  it("formats generated_at using the provided org timezone", () => {
    const data: RunMetricsResponse = {
      window: "24h",
      generated_at: "2026-11-30T17:30:00.000Z",
      stale_ms: 30_000,
      truncated: false,
      counts: {
        QUEUED: 0,
        RUNNING: 0,
        SUCCEEDED: 0,
        FAILED: 0,
        CANCELLED: 0,
        INTERRUPTED: 0,
      },
      failure_rate: null,
      queue_wait_ms: { count: 0, p50: null, p95: null, max: null },
      run_duration_ms: { count: 0, p50: null, p95: null, max: null },
      top_error_codes: [],
      backlog: { due: 0, waiting_retry: 0, oldest_due_queued_at: null },
      stuck: { running_unconfirmed: 0, queued_over_threshold: null },
      thresholds: {
        failure_rate_above: null,
        queue_wait_p95_above_ms: null,
        queued_max_age_ms: null,
        running_unconfirmed_above: null,
      },
      alerts: [],
    };
    const htmlTokyo = renderToStaticMarkup(
      createElement(RunMetricsView, { data, timezone: "Asia/Tokyo" }),
    );
    expect(htmlTokyo).toContain("1/12/2026");
    expect(htmlTokyo).toContain("UTC+9)");
    expect(htmlTokyo).not.toContain("UTC+7");
  });
});
