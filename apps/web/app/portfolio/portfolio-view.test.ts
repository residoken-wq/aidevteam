import type { PortfolioResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PortfolioView } from "./portfolio-view";

const sampleData: PortfolioResponse = {
  generated_at: "2026-12-07T00:00:00.000Z",
  window: "7d",
  range_utc: {
    from: "2026-11-30T00:00:00.000Z",
    to: "2026-12-07T00:00:00.000Z",
  },
  items: [
    {
      project: { slug: "alpha-proj", name: "Alpha Project" },
      tasks: {
        BACKLOG: 1,
        TODO: 2,
        IN_PROGRESS: 3,
        IN_REVIEW: 1,
        DONE: 4,
        CANCELLED: 0,
        total: 11,
      },
      runs: {
        finished: 5,
        succeeded: 4,
        failed: 1,
        cancelled: 0,
        interrupted: 0,
        failure_rate: 0.2,
        active: { queued: 1, running: 2 },
      },
      releases: {
        last_train: { train_date: "2026-12-06", train_window: "14:00", state: "manifest_attached" },
        last_manifest: {
          digest: `sha256:${"a".repeat(64)}`,
          release_version: "0.1.2",
          created_at: "2026-12-06T12:00:00.000Z",
        },
        open_hotfixes: 1,
        approvals_in_window: { uat: 1, production: 0 },
      },
      links: {
        project: "/projects/alpha-proj/tasks",
        tasks: "/tasks?project=alpha-proj",
        metrics: "/metrics?window=7d",
        approvals: "/approvals",
      },
    },
    {
      project: { slug: "beta-proj", name: "Beta Project" },
      tasks: {
        BACKLOG: 0,
        TODO: 0,
        IN_PROGRESS: 0,
        IN_REVIEW: 0,
        DONE: 0,
        CANCELLED: 0,
        total: 0,
      },
      runs: {
        finished: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        interrupted: 0,
        failure_rate: null,
        active: { queued: 0, running: 0 },
      },
      releases: {
        last_train: null,
        last_manifest: null,
        open_hotfixes: 0,
        approvals_in_window: { uat: 0, production: 0 },
      },
      links: {
        project: "/projects/beta-proj/tasks",
        tasks: "/tasks?project=beta-proj",
        metrics: "/metrics?window=7d",
        approvals: "/approvals",
      },
    },
  ],
};

describe("PortfolioView (P7-04)", () => {
  it("renders table with drilldown links, GET filter form only, and SLA disclaimer", () => {
    const html = renderToStaticMarkup(
      createElement(PortfolioView, {
        data: sampleData,
        availableProjects: [
          { slug: "alpha-proj", name: "Alpha Project" },
          { slug: "beta-proj", name: "Beta Project" },
        ],
        selectedWindow: "7d",
        selectedProjects: ["alpha-proj"],
        orgSlug: "org-test-a",
      }),
    );

    expect(html).toContain('data-testid="portfolio-table"');
    expect(html).toContain('href="/projects/alpha-proj/tasks"');
    expect(html).toContain('href="/tasks?project=alpha-proj"');
    expect(html).toContain('href="/metrics?window=7d"');
    expect(html).toContain('href="/approvals"');

    // No POST forms; only GET filter form
    expect(html).toContain('method="get"');
    expect(html).not.toMatch(/method=["']post["']/i);

    // Mandatory SLA disclaimer and null failure_rate note
    expect(html).toContain("Số liệu đếm từ dữ liệu Control Center; không phải chỉ số SLA.");
    expect(html).toContain("chưa có run kết thúc");
    expect(html).toContain("20.0%");
  });

  it("renders permission message when data is null without POST forms", () => {
    const html = renderToStaticMarkup(
      createElement(PortfolioView, {
        data: null,
        availableProjects: [],
        selectedWindow: "7d",
        selectedProjects: [],
        orgSlug: "org-test-a",
      }),
    );

    expect(html).toContain("dashboard:read");
    expect(html).toContain("không phải chỉ số SLA");
    expect(html).not.toMatch(/method=["']post["']/i);
  });

  it("formats generated_at using the provided org timezone", () => {
    const htmlUtc = renderToStaticMarkup(
      createElement(PortfolioView, {
        data: { ...sampleData, generated_at: "2026-11-30T17:30:00.000Z" },
        availableProjects: [],
        selectedWindow: "7d",
        selectedProjects: [],
        orgSlug: "org-test-b",
        timezone: "UTC",
      }),
    );

    expect(htmlUtc).toContain("30/11/2026");
    expect(htmlUtc).toContain("UTC)");
    expect(htmlUtc).not.toContain("UTC+7");
  });
});
