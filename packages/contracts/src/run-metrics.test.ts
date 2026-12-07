import { describe, expect, it } from "vitest";
import {
  computeRunMetrics,
  RUN_METRICS_WINDOW_MS,
  RunMetricsResponseSchema,
  type RunAlertThresholds,
  type RunMetricRow,
} from "./run-metrics";

const NOW = new Date("2026-12-06T12:00:00.000Z");
const WINDOW_MS = RUN_METRICS_WINDOW_MS["24h"];
const STALE_MS = 30_000;

const NO_THRESHOLDS: RunAlertThresholds = {
  failureRateAbove: null,
  queueWaitP95AboveMs: null,
  queuedMaxAgeMs: null,
  runningUnconfirmedAbove: null,
};

function makeRow(overrides: Partial<RunMetricRow> = {}): RunMetricRow {
  const queued = new Date(NOW.getTime() - 60_000);
  return {
    status: "SUCCEEDED",
    queued_at: queued,
    started_at: new Date(queued.getTime() + 1_000),
    finished_at: new Date(queued.getTime() + 6_000),
    available_at: queued,
    error_code: null,
    lease_expires_at: null,
    instance: null,
    ...overrides,
  };
}

describe("computeRunMetrics (P7-02)", () => {
  it("returns null failure_rate, null latencies, and no_data/not_configured alerts when empty", () => {
    const res = computeRunMetrics([], {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });

    expect(res.window).toBe("24h");
    expect(res.counts).toEqual({
      QUEUED: 0,
      RUNNING: 0,
      SUCCEEDED: 0,
      FAILED: 0,
      CANCELLED: 0,
      INTERRUPTED: 0,
    });
    expect(res.failure_rate).toBeNull();
    expect(res.queue_wait_ms).toEqual({ count: 0, p50: null, p95: null, max: null });
    expect(res.run_duration_ms).toEqual({ count: 0, p50: null, p95: null, max: null });
    expect(res.top_error_codes).toEqual([]);
    expect(res.backlog).toEqual({ due: 0, waiting_retry: 0, oldest_due_queued_at: null });
    expect(res.stuck).toEqual({ running_unconfirmed: 0, queued_over_threshold: null });
    expect(res.alerts).toEqual([
      { rule: "failure_rate_above", state: "not_configured", value: null, threshold: null },
      { rule: "queue_wait_p95_above_ms", state: "not_configured", value: null, threshold: null },
      { rule: "queued_max_age_ms", state: "not_configured", value: null, threshold: null },
      { rule: "running_unconfirmed_above", state: "not_configured", value: null, threshold: null },
    ]);
  });

  describe("nearest-rank percentiles for 1, 2, 10, 13, and 100 elements", () => {
    it.each([
      { values: [42], expected: { count: 1, p50: 42, p95: 42, max: 42 } },
      // 13 values: p95 rank = ceil(0.95 * 13) = ceil(12.35) = 13. A rounding (not ceiling) rank would give 12.
      {
        values: Array.from({ length: 13 }, (_, i) => i + 1),
        expected: { count: 13, p50: 7, p95: 13, max: 13 },
      },
      { values: [20, 10], expected: { count: 2, p50: 10, p95: 20, max: 20 } },
      {
        values: [10, 3, 7, 1, 9, 2, 8, 4, 6, 5],
        expected: { count: 10, p50: 5, p95: 10, max: 10 },
      },
      {
        values: Array.from({ length: 100 }, (_, i) => 100 - i),
        expected: { count: 100, p50: 50, p95: 95, max: 100 },
      },
    ])("computes nearest-rank for count=$expected.count", ({ values, expected }) => {
      const rows = values.map((waitMs, idx) => {
        const queuedAt = new Date(NOW.getTime() - 120_000 - idx * 10);
        const startedAt = new Date(queuedAt.getTime() + waitMs);
        const finishedAt = new Date(startedAt.getTime() + waitMs * 2);
        return makeRow({
          queued_at: queuedAt,
          started_at: startedAt,
          finished_at: finishedAt,
          available_at: queuedAt,
        });
      });

      const res = computeRunMetrics(rows, {
        now: NOW,
        windowMs: WINDOW_MS,
        staleMs: STALE_MS,
        thresholds: NO_THRESHOLDS,
      });

      expect(res.queue_wait_ms).toEqual(expected);
      expect(res.run_duration_ms).toEqual({
        count: expected.count,
        p50: expected.p50 * 2,
        p95: expected.p95 * 2,
        max: expected.max * 2,
      });
    });
  });

  it("excludes CANCELLED and INTERRUPTED from failure_rate denominator and returns null when SUCCEEDED+FAILED=0", () => {
    const rowsOnlyCancelled = [
      makeRow({ status: "CANCELLED", started_at: null }),
      makeRow({ status: "INTERRUPTED", error_code: "worker_lost" }),
    ];
    const r1 = computeRunMetrics(rowsOnlyCancelled, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });
    expect(r1.counts.CANCELLED).toBe(1);
    expect(r1.counts.INTERRUPTED).toBe(1);
    expect(r1.failure_rate).toBeNull();
    // CANCELLED with started_at=null is excluded from run_duration_ms; INTERRUPTED with started_at is included.
    expect(r1.run_duration_ms.count).toBe(1);
    expect(r1.queue_wait_ms.count).toBe(1);

    const rowsMixed = [
      ...rowsOnlyCancelled,
      makeRow({ status: "SUCCEEDED" }),
      makeRow({ status: "SUCCEEDED" }),
      makeRow({ status: "FAILED", error_code: "runner_timeout" }),
    ];
    const r2 = computeRunMetrics(rowsMixed, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });
    expect(r2.counts.SUCCEEDED).toBe(2);
    expect(r2.counts.FAILED).toBe(1);
    expect(r2.failure_rate).toBeCloseTo(1 / 3, 10);
  });

  it("excludes runs finishing exactly at now - windowMs and includes runs finishing 1 ms later", () => {
    const exactBoundary = new Date(NOW.getTime() - WINDOW_MS);
    const justInside = new Date(NOW.getTime() - WINDOW_MS + 1);
    const oldStart = new Date(exactBoundary.getTime() - 5_000);

    const rows = [
      makeRow({
        status: "FAILED",
        queued_at: oldStart,
        started_at: exactBoundary,
        finished_at: exactBoundary,
        available_at: oldStart,
        error_code: "at_boundary",
      }),
      makeRow({
        status: "SUCCEEDED",
        queued_at: oldStart,
        started_at: justInside,
        finished_at: justInside,
        available_at: oldStart,
      }),
    ];

    const res = computeRunMetrics(rows, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });

    expect(res.counts.FAILED).toBe(0);
    expect(res.counts.SUCCEEDED).toBe(1);
    expect(res.failure_rate).toBe(0);
    expect(res.queue_wait_ms.count).toBe(1);
    expect(res.run_duration_ms.count).toBe(1);
    expect(res.top_error_codes).toEqual([]);
  });

  it("distinguishes due QUEUED backlog from waiting_retry and computes oldest_due_queued_at + queued_over_threshold", () => {
    const dueOld = new Date(NOW.getTime() - 90_000);
    const dueRecent = new Date(NOW.getTime() - 10_000);
    const retryWaiting = new Date(NOW.getTime() - 300_000);

    const rows = [
      makeRow({
        status: "QUEUED",
        queued_at: dueOld,
        started_at: null,
        finished_at: null,
        available_at: new Date(NOW.getTime() - 5_000),
      }),
      makeRow({
        status: "QUEUED",
        queued_at: dueRecent,
        started_at: null,
        finished_at: null,
        available_at: NOW,
      }),
      makeRow({
        status: "QUEUED",
        queued_at: retryWaiting,
        started_at: null,
        finished_at: null,
        available_at: new Date(NOW.getTime() + 60_000),
      }),
    ];

    const res = computeRunMetrics(rows, {
      now: NOW,
      windowMs: RUN_METRICS_WINDOW_MS["7d"],
      staleMs: STALE_MS,
      thresholds: {
        failureRateAbove: null,
        queueWaitP95AboveMs: null,
        queuedMaxAgeMs: 60_000,
        runningUnconfirmedAbove: null,
      },
    });

    expect(res.window).toBe("7d");
    expect(res.counts.QUEUED).toBe(3);
    expect(res.backlog).toEqual({
      due: 2,
      waiting_retry: 1,
      oldest_due_queued_at: dueOld.toISOString(),
    });
    expect(res.stuck.queued_over_threshold).toBe(1);
  });

  it("uses deriveLiveStatus to count running_unconfirmed when RUNNING heartbeat is stale or lease expired", () => {
    const rows = [
      makeRow({
        status: "RUNNING",
        finished_at: null,
        lease_expires_at: new Date(NOW.getTime() + 10_000),
        instance: {
          last_heartbeat_at: new Date(NOW.getTime() - 5_000),
          stopped_at: null,
        },
      }),
      makeRow({
        status: "RUNNING",
        finished_at: null,
        lease_expires_at: new Date(NOW.getTime() + 10_000),
        instance: {
          last_heartbeat_at: new Date(NOW.getTime() - STALE_MS),
          stopped_at: null,
        },
      }),
      makeRow({
        status: "RUNNING",
        finished_at: null,
        lease_expires_at: new Date(NOW.getTime()),
        instance: {
          last_heartbeat_at: new Date(NOW.getTime() - 1_000),
          stopped_at: null,
        },
      }),
    ];

    const res = computeRunMetrics(rows, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });

    expect(res.counts.RUNNING).toBe(3);
    expect(res.stuck.running_unconfirmed).toBe(2);
  });

  it("caps top_error_codes at 5 sorted by count desc then code asc", () => {
    const codes = ["e1", "e2", "e2", "e3", "e3", "e3", "e4", "e5", "e6", "e7"];
    const rows = codes.map((c) => makeRow({ status: "FAILED", error_code: c }));
    const res = computeRunMetrics(rows, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: NO_THRESHOLDS,
    });

    expect(res.top_error_codes).toEqual([
      { error_code: "e3", count: 3 },
      { error_code: "e2", count: 2 },
      { error_code: "e1", count: 1 },
      { error_code: "e4", count: 1 },
      { error_code: "e5", count: 1 },
    ]);
  });

  it("evaluates ok, firing, not_configured, and no_data alert states accurately", () => {
    // 1. All thresholds configured, no samples -> no_data for sample-based rules, ok for running_unconfirmed (0 <= 0)
    const noSamples = computeRunMetrics([], {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: {
        failureRateAbove: 0.1,
        queueWaitP95AboveMs: 5_000,
        queuedMaxAgeMs: 60_000,
        runningUnconfirmedAbove: 0,
      },
    });
    expect(noSamples.alerts).toEqual([
      { rule: "failure_rate_above", state: "no_data", value: null, threshold: 0.1 },
      { rule: "queue_wait_p95_above_ms", state: "no_data", value: null, threshold: 5_000 },
      { rule: "queued_max_age_ms", state: "no_data", value: null, threshold: 60_000 },
      { rule: "running_unconfirmed_above", state: "ok", value: 0, threshold: 0 },
    ]);

    // 2. Mix of ok and firing
    const queuedAt = new Date(NOW.getTime() - 120_000);
    const rows = [
      makeRow({
        status: "FAILED",
        queued_at: new Date(NOW.getTime() - 20_000),
        started_at: new Date(NOW.getTime() - 10_000),
        finished_at: new Date(NOW.getTime() - 5_000),
        error_code: "boom",
      }),
      makeRow({
        status: "SUCCEEDED",
        queued_at: new Date(NOW.getTime() - 20_000),
        started_at: new Date(NOW.getTime() - 18_000),
        finished_at: new Date(NOW.getTime() - 5_000),
      }),
      makeRow({
        status: "QUEUED",
        queued_at: queuedAt,
        started_at: null,
        finished_at: null,
        available_at: queuedAt,
      }),
      makeRow({
        status: "RUNNING",
        queued_at: new Date(NOW.getTime() - 5_000),
        started_at: new Date(NOW.getTime() - 4_000),
        finished_at: null,
        lease_expires_at: null,
        instance: null,
      }),
    ];

    const mixed = computeRunMetrics(rows, {
      now: NOW,
      windowMs: WINDOW_MS,
      staleMs: STALE_MS,
      thresholds: {
        failureRateAbove: 0.4, // value = 0.5 -> firing
        queueWaitP95AboveMs: 10_000, // p95 = 10_000 -> ok (not strictly above)
        queuedMaxAgeMs: 60_000, // age = 120_000 -> firing
        runningUnconfirmedAbove: 0, // value = 1 -> firing
      },
    });
    expect(mixed.alerts).toEqual([
      { rule: "failure_rate_above", state: "firing", value: 0.5, threshold: 0.4 },
      { rule: "queue_wait_p95_above_ms", state: "ok", value: 10_000, threshold: 10_000 },
      { rule: "queued_max_age_ms", state: "firing", value: 120_000, threshold: 60_000 },
      { rule: "running_unconfirmed_above", state: "firing", value: 1, threshold: 0 },
    ]);

    // Validate response schema accepts full API payload
    const parsed = RunMetricsResponseSchema.parse({
      ...mixed,
      stale_ms: STALE_MS,
      truncated: false,
    });
    expect(parsed.truncated).toBe(false);
  });
});
