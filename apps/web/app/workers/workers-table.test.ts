import type { AgentMonitorResponse, Worker } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkersTable } from "./workers-table";

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    slug: "runner-1",
    name: "Runner 1",
    type: "remote_coding",
    workspacePath: "/srv/workers/runner-1",
    projectSlug: "demo-proj",
    enabled: true,
    description: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    archivedAt: null,
    ...overrides,
  };
}

function makeMonitor(
  workers: AgentMonitorResponse["workers"],
): AgentMonitorResponse {
  return {
    generated_at: "2026-12-17T00:00:00Z",
    stale_ms: 90000,
    live_instance_count: 1,
    workers,
    agents: [],
  };
}

describe("WorkersTable (UXR-10)", () => {
  it("renders live status badge and ConnectGuide for each worker when monitor is provided", () => {
    const html = renderToStaticMarkup(
      createElement(WorkersTable, {
        workers: [
          makeWorker({ slug: "runner-1", type: "remote_coding" }),
          makeWorker({ slug: "mock-shared", name: "Mock Shared", type: "mock", projectSlug: null }),
        ],
        tableLabel: "Danh sách worker của dự án",
        projectColumnHeader: "Phạm vi",
        projectFallback: "Dùng chung (toàn tổ chức)",
        monitor: makeMonitor([
          {
            slug: "runner-1",
            name: "Runner 1",
            status: "idle",
            disabled: false,
            running_confirmed: 0,
            running_unconfirmed: 0,
            queued: 0,
            oldest_queued_at: null,
            last_run_finished_at: null,
          },
          {
            slug: "mock-shared",
            name: "Mock Shared",
            status: "offline",
            disabled: false,
            running_confirmed: 0,
            running_unconfirmed: 0,
            queued: 0,
            oldest_queued_at: null,
            last_run_finished_at: null,
          },
        ]),
        canWrite: false,
        responsive: true,
      }),
    );

    expect(html).toContain("<th>Kết nối</th>");
    expect(html).toContain("<th>Hướng dẫn</th>");
    expect(html).toContain("<th>Phạm vi</th>");
    expect(html).toContain("Dùng chung (toàn tổ chức)");
    expect(html).toContain('data-status="idle"');
    expect(html).toContain("Online – rảnh");
    expect(html).toContain('data-status="offline"');
    expect(html).toContain("Offline");
    expect(html).toContain('data-testid="connect-guide-runner-1"');
    expect(html).toContain('data-testid="connect-guide-mock-shared"');
    expect(html).not.toContain("<th>Thao tác</th>");
  });

  it("omits live status column when monitor is null (no agent:read) while keeping ConnectGuide", () => {
    const html = renderToStaticMarkup(
      createElement(WorkersTable, {
        workers: [makeWorker({ slug: "runner-2", type: "remote_coding" })],
        tableLabel: "Danh sách worker của dự án",
        projectColumnHeader: "Phạm vi",
        projectFallback: "Dùng chung (toàn tổ chức)",
        monitor: null,
        canWrite: false,
        responsive: true,
      }),
    );

    expect(html).not.toContain("<th>Kết nối</th>");
    expect(html).not.toContain("data-status=");
    expect(html).toContain('data-testid="connect-guide-runner-2"');
  });
});
