import { SUPPORT_ANSWER_MODEL } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config";
import { loadWorkerConfig } from "../../src/worker-config";

const baseEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};

describe("Support Answer config (P8-03B)", () => {
  it("exports expected constant SUPPORT_ANSWER_MODEL", () => {
    expect(SUPPORT_ANSWER_MODEL).toBe("claude-haiku-5-5");
  });

  it("SUPPORT_ANSWER_ENABLED defaults to false and is true only for exact 'true'", () => {
    const enabledBudget = { SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "10" };
    expect(loadConfig(baseEnv).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_ENABLED: "" }).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_ENABLED: "false" }).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_ENABLED: "1" }).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_ENABLED: "TRUE" }).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_ENABLED: "true " }).supportAnswer?.enabled).toBe(false);
    expect(loadConfig({ ...baseEnv, ...enabledBudget, SUPPORT_ANSWER_ENABLED: "true" }).supportAnswer?.enabled).toBe(true);
  });

  it("SUPPORT_ANSWER_MAX_TOKENS defaults to 1024 and enforces integer 128..4096", () => {
    expect(loadConfig(baseEnv).supportAnswer?.maxTokens).toBe(1024);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MAX_TOKENS: "" }).supportAnswer?.maxTokens).toBe(1024);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MAX_TOKENS: "128" }).supportAnswer?.maxTokens).toBe(128);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MAX_TOKENS: "4096" }).supportAnswer?.maxTokens).toBe(4096);
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MAX_TOKENS: "1536" }).supportAnswer?.maxTokens).toBe(1536);

    for (const invalid of ["127", "4097", "0", "-10", "1024.5", "abc"]) {
      expect(() =>
        loadConfig({ ...baseEnv, SUPPORT_ANSWER_MAX_TOKENS: invalid }),
      ).toThrow(/SUPPORT_ANSWER_MAX_TOKENS/);
    }
  });

  it("SUPPORT_ANSWER_MONTHLY_BUDGET_USD is optional when disabled and required positive <= 10000 when enabled (SUPPORT-CAP-1)", () => {
    expect(loadConfig(baseEnv).supportAnswer?.monthlyBudgetUsd).toBeNull();
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "" }).supportAnswer?.monthlyBudgetUsd).toBeNull();
    expect(loadConfig({ ...baseEnv, SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "   " }).supportAnswer?.monthlyBudgetUsd).toBeNull();
    expect(
      loadConfig({
        ...baseEnv,
        SUPPORT_ANSWER_ENABLED: "false",
        SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "10",
      }).supportAnswer?.monthlyBudgetUsd,
    ).toBeNull();

    expect(
      loadConfig({
        ...baseEnv,
        SUPPORT_ANSWER_ENABLED: "true",
        SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "10",
      }).supportAnswer?.monthlyBudgetUsd,
    ).toBe(10);
    expect(
      loadConfig({
        ...baseEnv,
        SUPPORT_ANSWER_ENABLED: "true",
        SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "0.5",
      }).supportAnswer?.monthlyBudgetUsd,
    ).toBe(0.5);
    expect(
      loadConfig({
        ...baseEnv,
        SUPPORT_ANSWER_ENABLED: "true",
        SUPPORT_ANSWER_MONTHLY_BUDGET_USD: "10000",
      }).supportAnswer?.monthlyBudgetUsd,
    ).toBe(10000);

    for (const invalid of [undefined, "", "   ", "0", "-1", "10000.01", "10001", "abc", "Infinity", "-Infinity"]) {
      const env: Record<string, string | undefined> = {
        ...baseEnv,
        SUPPORT_ANSWER_ENABLED: "true",
      };
      if (invalid !== undefined) {
        env.SUPPORT_ANSWER_MONTHLY_BUDGET_USD = invalid;
      }
      expect(() => loadConfig(env)).toThrow(/SUPPORT_ANSWER_MONTHLY_BUDGET_USD/);
    }

    // worker-config does not read SUPPORT_ANSWER_* and must still load cleanly without it.
    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: baseEnv.DATABASE_URL,
        SUPPORT_ANSWER_ENABLED: "true",
      }),
    ).not.toThrow();
  });
});
