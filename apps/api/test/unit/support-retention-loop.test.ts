import type { SupportRetentionResult } from "@aidevteam/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SupportRetentionLoop } from "../../src/support/retention/support-retention-loop";

const result: SupportRetentionResult = {
  dryRun: false,
  cutoff: "2026-09-13T00:00:00.000Z",
  total: { tickets: 1, ticketTaskLinks: 0, ticketHotfixLinks: 0, severityDecisions: 0, fixVerifications: 0, messages: 2, conversations: 1 },
  byOrg: {},
};

describe("SupportRetentionLoop (D-3)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the initial delay, then runs on every interval", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(result);
    const loop = new SupportRetentionLoop(run, { intervalMs: 1000, initialDelayMs: 500 });
    expect(loop.start()).toBe(true);
    expect(loop.start()).toBe(false);

    await vi.advanceTimersByTimeAsync(499);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);

    await loop.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("keeps running after a failed run and never runs two at once", async () => {
    vi.useFakeTimers();
    let resolveFirst: (r: SupportRetentionResult) => void = () => {};
    const run = vi
      .fn()
      .mockImplementationOnce(() => new Promise<SupportRetentionResult>((r) => (resolveFirst = r)))
      .mockRejectedValueOnce(new Error("db down postgres://user:pw@host/db"))
      .mockResolvedValue(result);
    const loop = new SupportRetentionLoop(run, { intervalMs: 1000, initialDelayMs: 0 });

    const a = loop.runTick();
    const b = loop.runTick();
    expect(run).toHaveBeenCalledTimes(1);
    resolveFirst(result);
    expect(await a).toBe(result);
    expect(await b).toBe(result);

    expect(await loop.runTick()).toBeNull();
    expect(await loop.runTick()).toBe(result);
    expect(run).toHaveBeenCalledTimes(3);
    await loop.stop();
  });
});
