import { describe, expect, it } from "vitest";
import {
  buildPortfolioLinks,
  computePortfolioRunSummary,
  PORTFOLIO_MAX_PROJECTS,
  PORTFOLIO_WINDOW_MS,
  PortfolioLinksSchema,
  PortfolioQuerySchema,
} from "./portfolio";
import type { RunMetricRow } from "./run-metrics";

describe("PortfolioQuerySchema (P7-04)", () => {
  it("defaults window to 7d and project to []", () => {
    const parsed = PortfolioQuerySchema.parse({});
    expect(parsed).toEqual({ window: "7d", project: [] });
  });

  it("accepts 7d and 30d and normalizes single or repeated project slugs", () => {
    expect(PortfolioQuerySchema.parse({ window: "30d", project: "alpha-1" })).toEqual({
      window: "30d",
      project: ["alpha-1"],
    });
    expect(PortfolioQuerySchema.parse({ window: "7d", project: ["alpha-1", "beta-2"] })).toEqual({
      window: "7d",
      project: ["alpha-1", "beta-2"],
    });
  });

  it("rejects invalid window values (e.g. 1y, 24h, empty)", () => {
    expect(PortfolioQuerySchema.safeParse({ window: "1y" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ window: "24h" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ window: "" }).success).toBe(false);
  });

  it("rejects more than 20 project slugs", () => {
    const twenty = Array.from({ length: PORTFOLIO_MAX_PROJECTS }, (_, i) => `proj-${String(i + 1).padStart(2, "0")}`);
    expect(PortfolioQuerySchema.safeParse({ project: twenty }).success).toBe(true);

    const twentyOne = [...twenty, "proj-21"];
    expect(PortfolioQuerySchema.safeParse({ project: twentyOne }).success).toBe(false);
  });

  it("rejects malformed project slugs and unknown fields such as org_id", () => {
    expect(PortfolioQuerySchema.safeParse({ project: "Bad_Slug!" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ project: "a" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ project: "" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ org_id: "org-a" }).success).toBe(false);
    expect(PortfolioQuerySchema.safeParse({ org: "org-a" }).success).toBe(false);
  });
});

describe("computePortfolioRunSummary (P7-04)", () => {
  const now = "2026-12-07T00:00:00.000Z";
  const nowMs = Date.parse(now);

  it("returns failure_rate null and zero counts for a project with no runs", () => {
    const summary = computePortfolioRunSummary([], {
      now,
      windowMs: PORTFOLIO_WINDOW_MS["7d"],
    });
    expect(summary).toEqual({
      finished: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      interrupted: 0,
      failure_rate: null,
      active: { queued: 0, running: 0 },
    });
  });

  it("aggregates active and terminal runs within window and keeps failure_rate null when only cancelled runs exist", () => {
    const rows: RunMetricRow[] = [
      {
        status: "CANCELLED",
        queued_at: new Date(nowMs - 3600_000),
        started_at: null,
        finished_at: new Date(nowMs - 1800_000),
        available_at: new Date(nowMs - 3600_000),
        error_code: null,
        lease_expires_at: null,
        instance: null,
      },
      {
        status: "QUEUED",
        queued_at: new Date(nowMs - 600_000),
        started_at: null,
        finished_at: null,
        available_at: new Date(nowMs - 600_000),
        error_code: null,
        lease_expires_at: null,
        instance: null,
      },
      {
        status: "RUNNING",
        queued_at: new Date(nowMs - 900_000),
        started_at: new Date(nowMs - 300_000),
        finished_at: null,
        available_at: new Date(nowMs - 900_000),
        error_code: null,
        lease_expires_at: new Date(nowMs + 30_000),
        instance: null,
      },
    ];

    const summary = computePortfolioRunSummary(rows, {
      now,
      windowMs: PORTFOLIO_WINDOW_MS["7d"],
    });
    expect(summary).toEqual({
      finished: 1,
      succeeded: 0,
      failed: 0,
      cancelled: 1,
      interrupted: 0,
      failure_rate: null,
      active: { queued: 1, running: 1 },
    });
  });

  it("computes failure_rate via computeRunMetrics and excludes runs finished outside (now - windowMs, now]", () => {
    const windowMs = PORTFOLIO_WINDOW_MS["7d"];
    const rows: RunMetricRow[] = [
      {
        status: "SUCCEEDED",
        queued_at: new Date(nowMs - 3600_000),
        started_at: new Date(nowMs - 3500_000),
        finished_at: new Date(nowMs - 3000_000),
        available_at: new Date(nowMs - 3600_000),
        error_code: null,
        lease_expires_at: null,
        instance: null,
      },
      {
        status: "FAILED",
        queued_at: new Date(nowMs - 7200_000),
        started_at: new Date(nowMs - 7100_000),
        finished_at: new Date(nowMs - 7000_000),
        available_at: new Date(nowMs - 7200_000),
        error_code: "err",
        lease_expires_at: null,
        instance: null,
      },
      // Exactly at window start (half-open boundary): must be excluded
      {
        status: "FAILED",
        queued_at: new Date(nowMs - windowMs - 1000),
        started_at: new Date(nowMs - windowMs - 500),
        finished_at: new Date(nowMs - windowMs),
        available_at: new Date(nowMs - windowMs - 1000),
        error_code: "old",
        lease_expires_at: null,
        instance: null,
      },
    ];

    const summary = computePortfolioRunSummary(rows, { now, windowMs });
    expect(summary.finished).toBe(2);
    expect(summary.succeeded).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.failure_rate).toBe(0.5);
  });
});

describe("buildPortfolioLinks (P7-04)", () => {
  it("produces only valid relative internal paths starting with '/'", () => {
    const links = buildPortfolioLinks("alpha-proj", "30d");
    expect(links).toEqual({
      project: "/projects/alpha-proj/tasks",
      tasks: "/tasks?project=alpha-proj",
      metrics: "/metrics?window=7d",
      approvals: "/approvals",
    });
    for (const url of Object.values(links)) {
      expect(url.startsWith("/")).toBe(true);
      expect(url.startsWith("//")).toBe(false);
      expect(url).not.toMatch(/^https?:/i);
    }

    expect(
      PortfolioLinksSchema.safeParse({
        project: "https://evil.example.com/projects/a",
        tasks: "/tasks?project=a",
        metrics: "/metrics?window=7d",
        approvals: "/approvals",
      }).success,
    ).toBe(false);

    expect(
      PortfolioLinksSchema.safeParse({
        project: "//evil.example.com/projects/a",
        tasks: "/tasks?project=a",
        metrics: "/metrics?window=7d",
        approvals: "/approvals",
      }).success,
    ).toBe(false);
  });
});
