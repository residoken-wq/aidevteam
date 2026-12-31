import { Logger } from "@nestjs/common";
import { AuditSealError, type AuditSealResult } from "@aidevteam/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuditSealLoop } from "../../src/runs/audit-seal-loop";

const result: AuditSealResult = { status: "ok", seals: 1, rows: 3, more: false };

describe("AuditSealLoop (P1-08D)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits for the initial delay, runs on every interval and stops", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValue(result);
    const loop = new AuditSealLoop(run, { intervalMs: 1000, initialDelayMs: 500 });
    expect(loop.start()).toBe(true);
    expect(loop.start()).toBe(false);
    await vi.advanceTimersByTimeAsync(499);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1001);
    expect(run).toHaveBeenCalledTimes(2);
    await loop.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("never runs two at once and aborts the run in flight when stopping", async () => {
    let signal: AbortSignal | undefined;
    const run = vi.fn(
      (s: AbortSignal) =>
        new Promise<AuditSealResult>((resolve) => {
          signal = s;
          s.addEventListener("abort", () => resolve({ ...result, more: true }));
        }),
    );
    const loop = new AuditSealLoop(run, { intervalMs: 1000 });
    const a = loop.runTick();
    const b = loop.runTick();
    expect(run).toHaveBeenCalledTimes(1);
    expect(signal!.aborted).toBe(false);
    expect(await loop.stop()).toEqual({ drained: true });
    expect((await a)!.more).toBe(true);
    expect(await b).toBe(await a);
  });

  it("survives a failed run and logs codes only", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error("row content Test 01"))
      .mockRejectedValueOnce(new AuditSealError("DATABASE_ERROR", "code=57P01"))
      .mockResolvedValue(result);
    const loop = new AuditSealLoop(run, { intervalMs: 1000 });
    expect(await loop.runTick()).toBeNull();
    expect(await loop.runTick()).toBeNull();
    expect(await loop.runTick()).toBe(result);
    expect(error.mock.calls.map((c) => c[0])).toEqual([
      "audit seal run failed: unexpected error",
      "audit seal run failed: DATABASE_ERROR: code=57P01",
    ]);
    await loop.stop();
  });
});
