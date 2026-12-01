import { describe, expect, it, vi } from "vitest";
import { GithubSyncLoop } from "../../src/github/sync/sync-loop";
import type { SyncBatchSummary } from "../../src/github/sync/sync.service";

const EMPTY_SUMMARY: SyncBatchSummary = { processed: 0, done: 0, skipped: 0, failed: 0, retried: 0 };

describe("GithubSyncLoop (AC-8 & graceful shutdown)", () => {
  it("does not start when enabled is false", async () => {
    const processBatch = vi.fn(async () => EMPTY_SUMMARY);
    const loop = new GithubSyncLoop({ processBatch }, { enabled: false, intervalMs: 10 });

    expect(loop.start()).toBe(false);
    expect(loop.isRunning()).toBe(false);

    await new Promise((r) => setTimeout(r, 35));
    expect(processBatch).not.toHaveBeenCalled();
    expect(await loop.stop()).toEqual({ drained: true });
  });

  it("runs periodically and waits for in-flight batch on stop()", async () => {
    let resolveInFlight!: (v: SyncBatchSummary) => void;
    let calls = 0;
    const processBatch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Promise<SyncBatchSummary>((resolve) => {
          resolveInFlight = resolve;
        });
      }
      return EMPTY_SUMMARY;
    });

    const loop = new GithubSyncLoop(
      { processBatch },
      { enabled: true, intervalMs: 20, initialDelayMs: 0, drainTimeoutMs: 1000 },
    );
    expect(loop.start()).toBe(true);
    expect(loop.isRunning()).toBe(true);

    // Wait a tick so the first runTick() enters inFlight
    await new Promise((r) => setTimeout(r, 15));
    expect(processBatch).toHaveBeenCalledTimes(1);

    let stopResolved = false;
    const stopPromise = loop.stop(1000).then((res) => {
      stopResolved = true;
      return res;
    });

    await new Promise((r) => setTimeout(r, 15));
    expect(stopResolved).toBe(false);

    resolveInFlight(EMPTY_SUMMARY);
    expect(await stopPromise).toEqual({ drained: true });
    expect(loop.isRunning()).toBe(false);
  });

  it("returns drained: false when stop() drain timeout expires", async () => {
    const processBatch = vi.fn(() => new Promise<SyncBatchSummary>(() => undefined));
    const loop = new GithubSyncLoop({ processBatch }, { enabled: true, initialDelayMs: 0 });
    loop.start();

    await new Promise((r) => setTimeout(r, 10));
    const res = await loop.stop(25);
    expect(res).toEqual({ drained: false });
  });
});
