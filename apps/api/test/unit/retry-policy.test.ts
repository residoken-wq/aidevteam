import { describe, expect, it } from "vitest";
import {
  computeRetryDecision,
  DEFAULT_BACKOFF_DELAYS_MS,
  DEFAULT_RETRYABLE_ERROR_CODES,
  isBreakerOpen,
  isRetryableErrorCode,
} from "../../src/runs/retry-policy";

describe("AC-2 retry-policy decision table", () => {
  const retryableErrorCodes = ["timeout", "interrupted", "lease_expired"] as const;
  const nonRetryableErrorCodes = [
    "CANCELLED",
    "SUCCEEDED",
    "run_failed",
    "runner_error",
    "invalid_output",
    "some_unknown_error",
    null,
    undefined,
  ];
  const retryCounts = [0, 1, 2, 3];
  const breakerStates = [false, true];

  describe("Non-retryable error codes: always return none regardless of retryCount and breakerOpen", () => {
    for (const errorCode of nonRetryableErrorCodes) {
      for (const retryCount of retryCounts) {
        for (const breakerOpen of breakerStates) {
          it(`errorCode=${String(errorCode)}, retryCount=${retryCount}, breakerOpen=${breakerOpen} -> none`, () => {
            const result = computeRetryDecision(errorCode, retryCount, breakerOpen);
            expect(result).toEqual({ kind: "none" });
          });
        }
      }
    }
  });

  describe("Fixed results for terminal statuses SUCCEEDED and CANCELLED", () => {
    it("status=SUCCEEDED always returns none", () => {
      expect(computeRetryDecision("timeout", 0, false, { status: "SUCCEEDED" })).toEqual({ kind: "none" });
    });

    it("status=CANCELLED always returns none", () => {
      expect(computeRetryDecision("timeout", 0, false, { status: "CANCELLED" })).toEqual({ kind: "none" });
    });
  });

  describe("Retryable error codes decision table: each code x retryCount 0..3 x breakerOpen", () => {
    for (const errorCode of retryableErrorCodes) {
      for (const retryCount of retryCounts) {
        for (const breakerOpen of breakerStates) {
          it(`errorCode=${errorCode}, retryCount=${retryCount}, breakerOpen=${breakerOpen}`, () => {
            const result = computeRetryDecision(errorCode, retryCount, breakerOpen);

            if (breakerOpen) {
              // Circuit open takes precedence over normal retry or max_retries
              expect(result).toEqual({ kind: "dead_letter", reason: "circuit_open" });
            } else if (retryCount >= 3) {
              // Reached max retries (3)
              expect(result).toEqual({ kind: "dead_letter", reason: "max_retries" });
            } else {
              // Valid retry with corresponding backoff
              const expectedDelay = DEFAULT_BACKOFF_DELAYS_MS[retryCount];
              expect(result).toEqual({ kind: "retry", delayMs: expectedDelay });
            }
          });
        }
      }
    }
  });

  describe("Backoff constants: 30s, 2m, 10m", () => {
    it("matches requirement D-2026-11-30-06 [30_000, 120_000, 600_000]", () => {
      expect(DEFAULT_BACKOFF_DELAYS_MS).toEqual([30_000, 120_000, 600_000]);
    });

    it("matches requirement D-2026-11-30-05 [timeout, interrupted, lease_expired]", () => {
      expect(DEFAULT_RETRYABLE_ERROR_CODES).toEqual(["timeout", "interrupted", "lease_expired"]);
      expect(isRetryableErrorCode("timeout")).toBe(true);
      expect(isRetryableErrorCode("interrupted")).toBe(true);
      expect(isRetryableErrorCode("lease_expired")).toBe(true);
      expect(isRetryableErrorCode("runner_error")).toBe(false);
      expect(isRetryableErrorCode(null)).toBe(false);
    });
  });

  describe("Injectable config for retry policy testing", () => {
    it("allows custom backoff delays, max retries, and retryable error codes", () => {
      const customConfig = {
        maxRetries: 2,
        backoffDelaysMs: [1_000, 5_000],
        retryableErrorCodes: ["custom_transient_error"],
      };

      // Custom retryable code retry 0
      expect(
        computeRetryDecision("custom_transient_error", 0, false, { config: customConfig }),
      ).toEqual({ kind: "retry", delayMs: 1_000 });

      // Custom retryable code retry 1
      expect(
        computeRetryDecision("custom_transient_error", 1, false, { config: customConfig }),
      ).toEqual({ kind: "retry", delayMs: 5_000 });

      // Custom retryable code retry 2 (maxRetries = 2)
      expect(
        computeRetryDecision("custom_transient_error", 2, false, { config: customConfig }),
      ).toEqual({ kind: "dead_letter", reason: "max_retries" });

      // Default retryable code is now not recognized under custom config
      expect(
        computeRetryDecision("timeout", 0, false, { config: customConfig }),
      ).toEqual({ kind: "none" });
    });
  });

  describe("Circuit breaker helper isBreakerOpen", () => {
    const now = new Date("2026-11-30T12:00:00.000Z");

    it("returns false if fewer than 5 runs exist", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 1000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 2000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 3000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 4000) },
      ];
      expect(isBreakerOpen(runs, now)).toBe(false);
    });

    it("returns true when 5 most recent runs are all retryable errors within 10 minutes", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 10_000) },
        { errorCode: "interrupted", finishedAt: new Date(now.getTime() - 60_000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 120_000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 240_000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 300_000) },
      ];
      expect(isBreakerOpen(runs, now)).toBe(true);
    });

    it("returns false if one of the 5 runs is not a retryable error (e.g. SUCCEEDED / null)", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 10_000) },
        { errorCode: null, finishedAt: new Date(now.getTime() - 60_000) }, // SUCCEEDED
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 120_000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 240_000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 300_000) },
      ];
      expect(isBreakerOpen(runs, now)).toBe(false);
    });

    it("returns false if one of the 5 runs is run_failed or runner_error", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 10_000) },
        { errorCode: "run_failed", finishedAt: new Date(now.getTime() - 60_000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 120_000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 240_000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 300_000) },
      ];
      expect(isBreakerOpen(runs, now)).toBe(false);
    });

    it("returns false if the most recent run finished > 10 minutes ago (breaker auto-closes)", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 11 * 60 * 1000) },
        { errorCode: "interrupted", finishedAt: new Date(now.getTime() - 12 * 60 * 1000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 13 * 60 * 1000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 14 * 60 * 1000) },
        { errorCode: "lease_expired", finishedAt: new Date(now.getTime() - 15 * 60 * 1000) },
      ];
      expect(isBreakerOpen(runs, now)).toBe(false);
    });

    it("supports custom breaker threshold and window", () => {
      const runs = [
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 1000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 2000) },
        { errorCode: "timeout", finishedAt: new Date(now.getTime() - 3000) },
      ];
      // With threshold=3 and window=5000ms -> true
      expect(isBreakerOpen(runs, now, { thresholdCount: 3, windowMs: 5000 })).toBe(true);
      // With window=500ms -> false
      expect(isBreakerOpen(runs, now, { thresholdCount: 3, windowMs: 500 })).toBe(false);
    });
  });
});
