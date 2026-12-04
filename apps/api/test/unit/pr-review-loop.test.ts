import { describe, expect, it, vi } from "vitest";
import { PrReviewLoop } from "../../src/github/pr-review/pr-review-loop";

describe("PrReviewLoop", () => {
  it("does not start when disabled", () => {
    const service = {
      reapExpiredReviews: vi.fn(async () => 0),
      processBatch: vi.fn(async () => 0),
    };
    const loop = new PrReviewLoop(service, { enabled: false });
    expect(loop.start()).toBe(false);
    expect(loop.isRunning()).toBe(false);
    expect(service.reapExpiredReviews).not.toHaveBeenCalled();
  });

  it("reaps interrupted reviews on first tick and lease_expired on subsequent ticks", async () => {
    const calls: string[] = [];
    const service = {
      reapExpiredReviews: vi.fn(async (reason: "interrupted" | "lease_expired") => {
        calls.push(`reap:${reason}`);
        return 0;
      }),
      processBatch: vi.fn(async () => {
        calls.push("processBatch");
        return 0;
      }),
    };

    const loop = new PrReviewLoop(service, { enabled: true, intervalMs: 60_000, initialDelayMs: 60_000 });
    expect(loop.start()).toBe(true);
    await loop.runTick();
    await loop.runTick();
    const stopped = await loop.stop();

    expect(stopped.drained).toBe(true);
    expect(calls).toEqual(["reap:interrupted", "processBatch", "reap:lease_expired", "processBatch"]);
  });
});
