import { describe, expect, it } from "vitest";
import { evaluateBudgetMetrics, parseUsdDecimalStringToMicros } from "./budget";

describe("budget contracts helpers", () => {
  it("parses USD decimal strings into micro-USD BigInt", () => {
    expect(parseUsdDecimalStringToMicros("5")).toBe(5_000_000n);
    expect(parseUsdDecimalStringToMicros("5.25")).toBe(5_250_000n);
    expect(parseUsdDecimalStringToMicros("0.000001")).toBe(1n);
    expect(() => parseUsdDecimalStringToMicros("-1")).toThrow();
  });

  it("evaluates ok, warning (>=80%), exceeded (>=100%), and unconfigured budgets accurately", () => {
    expect(
      evaluateBudgetMetrics({
        limitMicros: null,
        usedMicros: 500_000n,
        reservedMicros: 100_000n,
      }),
    ).toEqual({
      totalMicros: 600_000n,
      remainingMicros: null,
      percentUsed: null,
      alertLevel: "unconfigured",
    });

    // 79.999% must NOT trigger warning (>= 80%)
    expect(
      evaluateBudgetMetrics({
        limitMicros: 1_000_000n,
        usedMicros: 799_990n,
        reservedMicros: 0n,
      }),
    ).toEqual({
      totalMicros: 799_990n,
      remainingMicros: 200_010n,
      percentUsed: 79.99,
      alertLevel: "ok",
    });

    // Exactly 80% triggers warning
    expect(
      evaluateBudgetMetrics({
        limitMicros: 1_000_000n,
        usedMicros: 600_000n,
        reservedMicros: 200_000n,
      }),
    ).toEqual({
      totalMicros: 800_000n,
      remainingMicros: 200_000n,
      percentUsed: 80,
      alertLevel: "warning",
    });

    // >= 100% triggers exceeded and clamps remaining to 0
    expect(
      evaluateBudgetMetrics({
        limitMicros: 1_000_000n,
        usedMicros: 900_000n,
        reservedMicros: 250_000n,
      }),
    ).toEqual({
      totalMicros: 1_150_000n,
      remainingMicros: 0n,
      percentUsed: 115,
      alertLevel: "exceeded",
    });

    // Zero budget with zero spend vs positive spend
    expect(
      evaluateBudgetMetrics({
        limitMicros: 0n,
        usedMicros: 0n,
        reservedMicros: 0n,
      }),
    ).toEqual({
      totalMicros: 0n,
      remainingMicros: 0n,
      percentUsed: 0,
      alertLevel: "ok",
    });
    expect(
      evaluateBudgetMetrics({
        limitMicros: 0n,
        usedMicros: 1n,
        reservedMicros: 0n,
      }),
    ).toEqual({
      totalMicros: 1n,
      remainingMicros: 0n,
      percentUsed: 100,
      alertLevel: "exceeded",
    });
  });
});
