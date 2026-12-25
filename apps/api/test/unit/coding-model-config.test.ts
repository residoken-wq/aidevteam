import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadConfig } from "../../src/config";
import { DEFAULT_PRICING_TABLE } from "../../src/manager/pricing";
import {
  codingModelEnvShape,
  geminiModelEnvShape,
  isAllowedCodingModel,
  resolveCodingModels,
  resolveGeminiModels,
  validateCodingModelEnv,
  validateGeminiModelEnv,
} from "../../src/model-config";
import { loadWorkerConfig } from "../../src/worker-config";

const apiEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};
const workerEnv = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };

/** Parses with a custom pricing table so a second priced model can be tested without editing the real table. */
function parseWith(env: Record<string, string>, pricing = DEFAULT_PRICING_TABLE) {
  return z
    .object(codingModelEnvShape)
    .superRefine((d, ctx) => validateCodingModelEnv(d, ctx, pricing))
    .safeParse(env);
}

describe("AGT-1 coding model config", () => {
  it("defaults to claude-opus-5-5 for allowlist, coding default and manager", () => {
    for (const c of [loadConfig(apiEnv).codingModels, loadWorkerConfig(workerEnv).codingModels]) {
      expect(c).toEqual({
        provider: "anthropic",
        allowlist: ["claude-opus-5-5"],
        defaultModel: "claude-opus-5-5",
        managerModel: "claude-opus-5-5",
      });
    }
  });

  it("CODING_DEFAULT_MODEL outside the allowlist → startup error naming the variable", () => {
    expect(() => loadConfig({ ...apiEnv, CODING_DEFAULT_MODEL: "claude-other-1" })).toThrow(
      /CODING_DEFAULT_MODEL: CODING_DEFAULT_MODEL must be one of CODING_MODEL_ALLOWLIST/,
    );
    expect(() => loadWorkerConfig({ ...workerEnv, CODING_DEFAULT_MODEL: "claude-other-1" })).toThrow(/CODING_DEFAULT_MODEL/);
  });

  it("CLAUDE_MANAGER_MODEL outside the allowlist → startup error", () => {
    expect(() => loadConfig({ ...apiEnv, CLAUDE_MANAGER_MODEL: "claude-other-1" })).toThrow(
      /CLAUDE_MANAGER_MODEL: CLAUDE_MANAGER_MODEL must be one of CODING_MODEL_ALLOWLIST/,
    );
  });

  it("an allowlisted model without a price in the pricing table → startup error (fail closed)", () => {
    expect(() => loadConfig({ ...apiEnv, CODING_MODEL_ALLOWLIST: "claude-opus-5-5,claude-unpriced-1" })).toThrow(
      /CODING_MODEL_ALLOWLIST: .*without a price.*claude-unpriced-1/,
    );
    expect(() => loadWorkerConfig({ ...workerEnv, CODING_MODEL_ALLOWLIST: "claude-unpriced-1" })).toThrow(/without a price/);
  });

  it("rejects malformed model ids", () => {
    expect(() => loadConfig({ ...apiEnv, CODING_MODEL_ALLOWLIST: "Claude Opus" })).toThrow(/CODING_MODEL_ALLOWLIST must be comma-separated model ids/);
  });

  it("accepts a priced allowlist with a non-first default and manager model; trims and dedupes", () => {
    const pricing = { ...DEFAULT_PRICING_TABLE, "claude-test-b": { inputPer1M: 1, outputPer1M: 5, cacheReadPer1M: 0.1, cacheWritePer1M: 1 } };
    const r = parseWith(
      { CODING_MODEL_ALLOWLIST: " claude-opus-5-5 , claude-test-b,claude-test-b", CODING_DEFAULT_MODEL: "claude-test-b", CLAUDE_MANAGER_MODEL: "claude-test-b" },
      pricing,
    );
    expect(r.success).toBe(true);
    expect(r.data).toEqual({
      CODING_MODEL_ALLOWLIST: ["claude-opus-5-5", "claude-test-b"],
      CODING_DEFAULT_MODEL: "claude-test-b",
      CLAUDE_MANAGER_MODEL: "claude-test-b",
    });
  });

  it("isAllowedCodingModel is exact match only; missing config uses built-in defaults", () => {
    expect(isAllowedCodingModel(undefined, "claude-opus-5-5")).toBe(true);
    expect(isAllowedCodingModel(undefined, "CLAUDE-OPUS-5-5")).toBe(false);
    expect(isAllowedCodingModel(undefined, "claude-opus-5")).toBe(false);
    expect(resolveCodingModels(null).managerModel).toBe("claude-opus-5-5");
  });
});

describe("GEM-1 Gemini model config", () => {
  function parseGemini(env: Record<string, string>, pricing = DEFAULT_PRICING_TABLE) {
    return z
      .object(geminiModelEnvShape)
      .superRefine((d, ctx) => validateGeminiModelEnv(d, ctx, pricing))
      .safeParse(env);
  }

  it("GEMINI_MODEL_ALLOWLIST defaults to empty on api and worker; no Gemini model is hard-coded", () => {
    for (const c of [loadConfig(apiEnv).geminiModels, loadWorkerConfig(workerEnv).geminiModels]) {
      expect(c).toEqual({ provider: "google", allowlist: [] });
    }
    expect(loadConfig({ ...apiEnv, GEMINI_MODEL_ALLOWLIST: " , " }).geminiModels?.allowlist).toEqual([]);
    expect(resolveGeminiModels(undefined)).toEqual({ provider: "google", allowlist: [] });
  });

  it("an allowlisted Gemini model without a price → startup error on api and worker (fail closed)", () => {
    expect(() => loadConfig({ ...apiEnv, GEMINI_MODEL_ALLOWLIST: "gemini-test-model" })).toThrow(
      /GEMINI_MODEL_ALLOWLIST: .*without a price.*gemini-test-model/,
    );
    expect(() => loadWorkerConfig({ ...workerEnv, GEMINI_MODEL_ALLOWLIST: "gemini-test-model" })).toThrow(
      /GEMINI_MODEL_ALLOWLIST: .*without a price/,
    );
  });

  it("rejects malformed Gemini model ids", () => {
    expect(() => loadConfig({ ...apiEnv, GEMINI_MODEL_ALLOWLIST: "Gemini Pro" })).toThrow(
      /GEMINI_MODEL_ALLOWLIST must be comma-separated model ids/,
    );
  });

  it("accepts a priced Gemini model (test-only price); trims and dedupes", () => {
    const pricing = { ...DEFAULT_PRICING_TABLE, "gemini-test-model": { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0.1, cacheWritePer1M: 1 } };
    const r = parseGemini({ GEMINI_MODEL_ALLOWLIST: " gemini-test-model ,gemini-test-model" }, pricing);
    expect(r.success).toBe(true);
    expect(r.data).toEqual({ GEMINI_MODEL_ALLOWLIST: ["gemini-test-model"] });
  });

  it("the shipped pricing table holds no Gemini price (UNVERIFIED, ADR-016 §3.3)", () => {
    expect(Object.keys(DEFAULT_PRICING_TABLE).filter((m) => m.startsWith("gemini"))).toEqual([]);
  });
});
