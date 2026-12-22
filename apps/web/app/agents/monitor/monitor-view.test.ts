import fs from "node:fs";
import path from "node:path";
import type { AgentMonitorResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMonitorView, LIVE_STATUS_META } from "./monitor-view";

describe("AgentMonitorView (P7-01)", () => {
  const viewPath = path.resolve(__dirname, "./monitor-view.tsx");
  const pagePath = path.resolve(__dirname, "./page.tsx");

  it("is strictly read-only with no dangerouslySetInnerHTML, innerHTML, buttons, or forms", () => {
    const viewCode = fs.readFileSync(viewPath, "utf-8");
    const pageCode = fs.readFileSync(pagePath, "utf-8");
    expect(viewCode).not.toContain("dangerouslySetInnerHTML");
    expect(pageCode).not.toContain("dangerouslySetInnerHTML");
    expect(viewCode).not.toContain(".innerHTML");
    expect(pageCode).not.toContain(".innerHTML");
    expect(viewCode).not.toMatch(/<button\b/i);
    expect(viewCode).not.toMatch(/<form\b/i);
    expect(pageCode).not.toMatch(/<button\b/i);
    expect(pageCode).not.toMatch(/<form\b/i);
  });

  it("renders offline banner when live_instance_count is 0, badges, legend, and escaped DB text", () => {
    const data: AgentMonitorResponse = {
      generated_at: "2026-12-06T10:15:30.000Z",
      stale_ms: 30_000,
      live_instance_count: 0,
      workers: [
        {
          slug: "mock-worker-1",
          name: '<img src=x onerror="alert(1)">',
          status: "unknown",
          disabled: false,
          running_confirmed: 0,
          running_unconfirmed: 1,
          queued: 2,
          oldest_queued_at: "2026-12-06T10:10:00.000Z",
          last_run_finished_at: "2026-12-06T09:00:00.000Z",
        },
        {
          slug: "mock-worker-2",
          name: "Disabled Worker",
          status: "disabled",
          disabled: true,
          running_confirmed: 0,
          running_unconfirmed: 0,
          queued: 0,
          oldest_queued_at: null,
          last_run_finished_at: null,
        },
      ],
      agents: [
        {
          slug: "agent-dev",
          name: "Dev Agent",
          status: "offline",
          disabled: false,
          running_confirmed: 0,
          running_unconfirmed: 0,
          queued: 1,
        },
      ],
    };

    const html = renderToStaticMarkup(createElement(AgentMonitorView, { initialData: data }));

    expect(html).toContain('data-testid="monitor-offline-banner"');
    expect(html).toContain("Không có worker process nào đang chạy. Run sẽ không được xử lý.");
    expect(html).toContain("Cập nhật lúc 2026-12-06T10:15:30.000Z");
    expect(html).toContain("UTC+7");

    expect(html).not.toMatch(/<img\b/i);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");

    expect(html).toContain('data-status="unknown"');
    expect(html).toContain('data-status="disabled"');
    expect(html).toContain('data-status="offline"');

    expect(html).toContain('data-testid="monitor-status-legend"');
    for (const meta of Object.values(LIVE_STATUS_META)) {
      expect(html).toContain(meta.label);
      expect(html).toContain(meta.description);
    }
  });

  it("omits offline banner when live_instance_count > 0 and renders empty states", () => {
    const data: AgentMonitorResponse = {
      generated_at: "2026-12-06T10:15:30.000Z",
      stale_ms: 30_000,
      live_instance_count: 2,
      workers: [],
      agents: [],
    };

    const html = renderToStaticMarkup(createElement(AgentMonitorView, { initialData: data }));

    expect(html).not.toContain('data-testid="monitor-offline-banner"');
    expect(html).not.toContain("Không có worker process nào đang chạy.");
    expect(html).toContain('data-testid="monitor-workers-empty"');
    expect(html).toContain('data-testid="monitor-agents-empty"');
  });

  it("formats timestamps using the provided org timezone", () => {
    const data: AgentMonitorResponse = {
      generated_at: "2026-11-30T17:30:00.000Z",
      stale_ms: 30_000,
      live_instance_count: 1,
      workers: [],
      agents: [],
    };
    const htmlUtc = renderToStaticMarkup(
      createElement(AgentMonitorView, { initialData: data, timezone: "UTC" }),
    );
    expect(htmlUtc).toContain("30/11/2026");
    expect(htmlUtc).toContain("UTC)");
    expect(htmlUtc).not.toContain("UTC+7");
  });
});
