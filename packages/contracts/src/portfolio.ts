import { z } from "zod";
import { SlugSchema } from "./common";
import { ProjectStatsCountsSchema } from "./project";
import { RELEASE_TRAIN_STATES } from "./release-train";
import { computeRunMetrics, type RunMetricRow } from "./run-metrics";

export const PORTFOLIO_WINDOWS = ["7d", "30d"] as const;
export type PortfolioWindow = (typeof PORTFOLIO_WINDOWS)[number];

export const PORTFOLIO_WINDOW_MS: Readonly<Record<PortfolioWindow, number>> = {
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export const PORTFOLIO_MAX_PROJECTS = 20;

const ProjectFilterSchema = z.preprocess((val) => {
  if (val === undefined) return [];
  if (typeof val === "string") return [val];
  return val;
}, z.array(SlugSchema).max(PORTFOLIO_MAX_PROJECTS, `at most ${PORTFOLIO_MAX_PROJECTS} projects`));

/**
 * Query parameters for GET /portfolio (P7-04).
 * Strict schema rejects unknown keys including any org/org_id parameter; org always comes from session.
 */
export const PortfolioQuerySchema = z
  .object({
    window: z.enum(PORTFOLIO_WINDOWS).optional().default("7d"),
    project: ProjectFilterSchema.optional().default([]),
  })
  .strict();
export type PortfolioQuery = z.infer<typeof PortfolioQuerySchema>;

/** Internal web relative path only (starts with '/', never '//' or an absolute scheme). */
export const RelativeWebPathSchema = z
  .string()
  .regex(/^\/(?!\/)/, "must be a relative internal path starting with '/'");

export const PortfolioLinksSchema = z
  .object({
    project: RelativeWebPathSchema,
    tasks: RelativeWebPathSchema,
    metrics: RelativeWebPathSchema,
    approvals: RelativeWebPathSchema,
  })
  .strict();
export type PortfolioLinks = z.infer<typeof PortfolioLinksSchema>;

export const PortfolioTasksCountsSchema = ProjectStatsCountsSchema.extend({
  total: z.number().int().min(0),
}).strict();
export type PortfolioTasksCounts = z.infer<typeof PortfolioTasksCountsSchema>;

export const PortfolioRunsSchema = z
  .object({
    finished: z.number().int().min(0),
    succeeded: z.number().int().min(0),
    failed: z.number().int().min(0),
    cancelled: z.number().int().min(0),
    interrupted: z.number().int().min(0),
    failure_rate: z.number().min(0).max(1).nullable(),
    active: z
      .object({
        queued: z.number().int().min(0),
        running: z.number().int().min(0),
      })
      .strict(),
  })
  .strict();
export type PortfolioRuns = z.infer<typeof PortfolioRunsSchema>;

export const PortfolioReleasesSchema = z
  .object({
    last_train: z
      .object({
        train_date: z.string(),
        train_window: z.string(),
        state: z.enum(RELEASE_TRAIN_STATES),
      })
      .strict()
      .nullable(),
    last_manifest: z
      .object({
        digest: z.string(),
        release_version: z.string(),
        created_at: z.string(),
      })
      .strict()
      .nullable(),
    open_hotfixes: z.number().int().min(0),
    approvals_in_window: z
      .object({
        uat: z.number().int().min(0),
        production: z.number().int().min(0),
      })
      .strict(),
  })
  .strict();
export type PortfolioReleases = z.infer<typeof PortfolioReleasesSchema>;

export const PortfolioItemSchema = z
  .object({
    project: z
      .object({
        slug: SlugSchema,
        name: z.string(),
      })
      .strict(),
    tasks: PortfolioTasksCountsSchema,
    runs: PortfolioRunsSchema,
    releases: PortfolioReleasesSchema,
    links: PortfolioLinksSchema,
  })
  .strict();
export type PortfolioItem = z.infer<typeof PortfolioItemSchema>;

export const PortfolioResponseSchema = z
  .object({
    generated_at: z.string(),
    window: z.enum(PORTFOLIO_WINDOWS),
    range_utc: z
      .object({
        from: z.string(),
        to: z.string(),
      })
      .strict(),
    items: z.array(PortfolioItemSchema),
  })
  .strict();
export type PortfolioResponse = z.infer<typeof PortfolioResponseSchema>;

/**
 * Build internal relative drilldown links for a portfolio project row.
 * Never includes absolute URLs, tokens, or internal UUIDs.
 */
export function buildPortfolioLinks(projectSlug: string, window: PortfolioWindow): PortfolioLinks {
  const safeSlug = SlugSchema.parse(projectSlug);
  const metricsWindow = window === "30d" ? "7d" : window;
  return PortfolioLinksSchema.parse({
    project: `/projects/${encodeURIComponent(safeSlug)}/tasks`,
    tasks: `/tasks?project=${encodeURIComponent(safeSlug)}`,
    metrics: `/metrics?window=${metricsWindow}`,
    approvals: "/approvals",
  });
}

/**
 * Compute per-project run summary by delegating to computeRunMetrics (P7-02).
 * Never reimplements failure_rate or window boundary logic.
 */
export function computePortfolioRunSummary(
  rows: readonly RunMetricRow[],
  options: { now: Date | string; windowMs: number; staleMs?: number },
): PortfolioRuns {
  const result = computeRunMetrics(rows, {
    now: options.now,
    windowMs: options.windowMs,
    staleMs: options.staleMs ?? 30_000,
    thresholds: {},
  });

  return {
    finished:
      result.counts.SUCCEEDED +
      result.counts.FAILED +
      result.counts.CANCELLED +
      result.counts.INTERRUPTED,
    succeeded: result.counts.SUCCEEDED,
    failed: result.counts.FAILED,
    cancelled: result.counts.CANCELLED,
    interrupted: result.counts.INTERRUPTED,
    failure_rate: result.failure_rate,
    active: {
      queued: result.counts.QUEUED,
      running: result.counts.RUNNING,
    },
  };
}
