import { describe, expect, it, vi } from "vitest";
import { GithubReconcileLoop } from "../../src/github/reconcile/reconcile-loop";
import type { ReconcileRunSummary } from "../../src/github/reconcile/reconcile.service";

const EMPTY_SUMMARY: ReconcileRunSummary = {
  lockAcquired: true,
  reposScanned: 0,
  reposSucceeded: 0,
  reposFailed: 0,
  pullRequestsUpserted: 0,
  checkRunsUpserted: 0,
  commitStatusesUpserted: 0,
  rateLimited: false,
  rateLimitResetAt: null,
  errorsTotal: 0,
  errorsByKind: {},
};

describe("GithubReconcileLoop", () => {
  it("does not start when enabled is false", async () => {
    const runOnce = vi.fn(async () => EMPTY_SUMMARY);
    const loop = new GithubReconcileLoop({ runOnce }, { enabled: false, intervalMs: 10 });

    expect(loop.start()).toBe(false);
    expect(loop.isRunning()).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(runOnce).not.toHaveBeenCalled();
    expect(await loop.stop()).toEqual({ drained: true });
  });

  it("waits until rateLimitResetAt (bounded by at most one extra cycle) when rate limited", async () => {
    const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
    const loop = new GithubReconcileLoop(
      { runOnce: vi.fn(async () => EMPTY_SUMMARY) },
      { enabled: true, intervalMs: 1_000, now: () => nowMs },
    );

    expect(
      loop.computeNextDelayMs({
        ...EMPTY_SUMMARY,
        rateLimited: true,
        rateLimitResetAt: new Date(nowMs + 500),
      }),
    ).toBe(1_000);

    expect(
      loop.computeNextDelayMs({
        ...EMPTY_SUMMARY,
        rateLimited: true,
        rateLimitResetAt: new Date(nowMs + 1_600),
      }),
    ).toBe(1_600);

    expect(
      loop.computeNextDelayMs({
        ...EMPTY_SUMMARY,
        rateLimited: true,
        rateLimitResetAt: new Date(nowMs + 10_000),
      }),
    ).toBe(2_000);
  });

  it("drains an in-flight tick on stop()", async () => {
    let resolveInFlight!: (s: ReconcileRunSummary) => void;
    const runOnce = vi.fn(
      () =>
        new Promise<ReconcileRunSummary>((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    const loop = new GithubReconcileLoop(
      { runOnce },
      { enabled: true, intervalMs: 50, initialDelayMs: 0, drainTimeoutMs: 1_000 },
    );
    expect(loop.start()).toBe(true);
    await new Promise((r) => setTimeout(r, 15));
    expect(runOnce).toHaveBeenCalledTimes(1);

    const stopPromise = loop.stop(1_000);
    resolveInFlight(EMPTY_SUMMARY);
    expect(await stopPromise).toEqual({ drained: true });
    expect(loop.isRunning()).toBe(false);
  });
});
