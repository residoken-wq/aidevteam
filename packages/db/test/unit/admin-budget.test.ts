import { describe, expect, it } from "vitest";
import { CliUsageError, parseUsdToMicros, validateSetOrgBudgetArgs } from "../../src/admin";

describe("admin budget org validation (MO-05)", () => {
  it("parses USD strings to exact micro-USD BigInt", () => {
    expect(parseUsdToMicros("0")).toBe(0n);
    expect(parseUsdToMicros("10")).toBe(10_000_000n);
    expect(parseUsdToMicros("0.485")).toBe(485_000n);
    expect(parseUsdToMicros("12.345678")).toBe(12_345_678n);
    expect(parseUsdToMicros("1000000")).toBe(1_000_000_000_000n);
  });

  it("rejects invalid USD values", () => {
    for (const bad of ["-1", "1.1234567", "abc", "", "1000001", "NaN", "Infinity"]) {
      expect(() => parseUsdToMicros(bad)).toThrow(CliUsageError);
    }
  });

  it("validates orgSlug, provider, usd, githubUserId, and timezone", () => {
    expect(
      validateSetOrgBudgetArgs({
        orgSlug: "org-test-a",
        provider: "anthropic",
        usd: "25.5",
        githubUserId: "900000001",
        timezone: "Asia/Ho_Chi_Minh",
      }),
    ).toEqual({
      orgSlug: "org-test-a",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 25_500_000n,
      githubUserId: 900000001,
      timezone: "Asia/Ho_Chi_Minh",
    });

    expect(() =>
      validateSetOrgBudgetArgs({
        orgSlug: "BadSlug",
        provider: "anthropic",
        usd: "10",
        githubUserId: "900000001",
      }),
    ).toThrow(CliUsageError);

    expect(() =>
      validateSetOrgBudgetArgs({
        orgSlug: "org-test-a",
        provider: "bedrock",
        usd: "10",
        githubUserId: "900000001",
      }),
    ).toThrow(CliUsageError);

    expect(() =>
      validateSetOrgBudgetArgs({
        orgSlug: "org-test-a",
        provider: "anthropic",
        usd: "10",
        githubUserId: "not-a-number",
      }),
    ).toThrow(/github/i);
  });
});
