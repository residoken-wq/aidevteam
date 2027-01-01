import type { Pool } from "@aidevteam/db";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config";
import { ManagerError } from "../../src/manager/errors";
import { DEFAULT_GEMINI_CODING_CONFIG } from "../../src/model-config";
import { buildGeminiCodingAdapter, createCodingAdapterResolver } from "../../src/providers/coding-adapters";
import { GeminiCodingAdapter } from "../../src/providers/gemini-coding-adapter";
import { buildAdapterMetadata, type ProviderAdapter } from "../../src/providers/provider-adapter";
import { loadWorkerConfig } from "../../src/worker-config";

/** GEM-2: GEMINI_CODING_ENABLED, GEMINI_MONTHLY_BUDGET_USD, GEMINI_PRICING_JSON and the adapter wiring. */
const apiEnv = {
  DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev",
  PUBLIC_BASE_URL: "https://cc.example.com",
  GITHUB_OAUTH_CLIENT_ID: "Iv1.testclientid",
  GITHUB_OAUTH_CLIENT_SECRET: "fake-client-secret-for-tests-only",
};
const workerEnv = { DATABASE_URL: "postgres://app@localhost:5432/aidevteam_dev" };
const loaders = [
  (env: Record<string, string>) => loadConfig({ ...apiEnv, ...env }),
  (env: Record<string, string>) => loadWorkerConfig({ ...workerEnv, ...env }),
];
const testPrice = JSON.stringify({
  "gemini-test-model": {
    inputPer1M: 1,
    outputPer1M: 4,
    source: "https://pricing.example.com/gemini",
    checkedAt: "2026-12-25",
  },
});

describe("GEM-2 Gemini coding config", () => {
  it("defaults: flag off, no cap, empty pricing table on api and worker", () => {
    for (const load of loaders) {
      expect(load({}).geminiCoding).toEqual({ enabled: false, monthlyBudgetUsd: null, pricingTable: {}, priceSources: {} });
    }
    expect(DEFAULT_GEMINI_CODING_CONFIG.enabled).toBe(false);
  });

  it("GEMINI_CODING_ENABLED=true needs a positive GEMINI_MONTHLY_BUDGET_USD up to 10000", () => {
    for (const load of loaders) {
      const bads: Record<string, string>[] = [{}, { GEMINI_MONTHLY_BUDGET_USD: "0" }, { GEMINI_MONTHLY_BUDGET_USD: "abc" }, { GEMINI_MONTHLY_BUDGET_USD: "10001" }];
      for (const bad of bads) {
        expect(() => load({ GEMINI_CODING_ENABLED: "true", ...bad })).toThrow(/GEMINI_MONTHLY_BUDGET_USD must be a positive number/);
      }
      expect(load({ GEMINI_CODING_ENABLED: "true", GEMINI_MONTHLY_BUDGET_USD: "25" }).geminiCoding).toMatchObject({
        enabled: true,
        monthlyBudgetUsd: 25,
      });
      // Only the exact string "true" enables it.
      expect(load({ GEMINI_CODING_ENABLED: "TRUE", GEMINI_MONTHLY_BUDGET_USD: "25" }).geminiCoding?.enabled).toBe(false);
    }
  });

  it("GEMINI_PRICING_JSON: a priced model can be allowlisted; prices keep their source and date", () => {
    for (const load of loaders) {
      const c = load({ GEMINI_PRICING_JSON: testPrice, GEMINI_MODEL_ALLOWLIST: "gemini-test-model" });
      expect(c.geminiModels?.allowlist).toEqual(["gemini-test-model"]);
      expect(c.geminiCoding?.pricingTable).toEqual({
        "gemini-test-model": { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0, cacheWritePer1M: 0 },
      });
      expect(c.geminiCoding?.priceSources).toEqual({
        "gemini-test-model": { source: "https://pricing.example.com/gemini", checkedAt: "2026-12-25" },
      });
    }
  });

  it("an allowlisted model without a Gemini price fails startup; an Anthropic price does not count", () => {
    for (const load of loaders) {
      expect(() => load({ GEMINI_MODEL_ALLOWLIST: "gemini-test-model" })).toThrow(/without a price/);
      expect(() => load({ GEMINI_MODEL_ALLOWLIST: "claude-opus-5-5" })).toThrow(/without a price.*claude-opus-5-5/);
    }
  });

  it.each([
    ["not json", "{"],
    ["array", "[]"],
    ["bad model id", JSON.stringify({ "Gemini Pro": { inputPer1M: 1, outputPer1M: 1, source: "https://x.example.com", checkedAt: "2026-12-25" } })],
    ["no source", JSON.stringify({ "gemini-test-model": { inputPer1M: 1, outputPer1M: 1, checkedAt: "2026-12-25" } })],
    ["http source", JSON.stringify({ "gemini-test-model": { inputPer1M: 1, outputPer1M: 1, source: "http://x.example.com", checkedAt: "2026-12-25" } })],
    ["bad date", JSON.stringify({ "gemini-test-model": { inputPer1M: 1, outputPer1M: 1, source: "https://x.example.com", checkedAt: "25/12/2026" } })],
    ["negative price", JSON.stringify({ "gemini-test-model": { inputPer1M: -1, outputPer1M: 1, source: "https://x.example.com", checkedAt: "2026-12-25" } })],
    ["unknown field", JSON.stringify({ "gemini-test-model": { inputPer1M: 1, outputPer1M: 1, source: "https://x.example.com", checkedAt: "2026-12-25", tier: "x" } })],
  ])("rejects an invalid GEMINI_PRICING_JSON (%s)", (_name, raw) => {
    for (const load of loaders) {
      expect(() => load({ GEMINI_PRICING_JSON: raw })).toThrow(/GEMINI_PRICING_JSON/);
    }
  });
});

describe("GEM-2 adapter wiring", () => {
  const pool = { query: vi.fn() } as unknown as Pool;
  const anthropic: ProviderAdapter = {
    metadata: buildAdapterMetadata({
      id: "fake-anthropic",
      provider: "anthropic",
      capabilities: ["propose_patch"],
      auth: { kind: "org_api_key", secretSource: "secret_ref" },
      license: {
        provider: "anthropic",
        termsUrl: "UNVERIFIED",
        approvedBy: "UNVERIFIED",
        accountBinding: "org_api_key",
      },
    }),
    proposePatch: vi.fn(),
  };
  const enabled = { enabled: true, monthlyBudgetUsd: 10, pricingTable: {}, priceSources: {} };

  it("buildGeminiCodingAdapter: null unless the flag is on and the cap is set", () => {
    expect(buildGeminiCodingAdapter(pool, {})).toBeNull();
    expect(buildGeminiCodingAdapter(pool, { geminiCoding: DEFAULT_GEMINI_CODING_CONFIG })).toBeNull();
    expect(buildGeminiCodingAdapter(pool, { geminiCoding: { ...enabled, monthlyBudgetUsd: null } })).toBeNull();
    expect(buildGeminiCodingAdapter(pool, { geminiCoding: { ...enabled, monthlyBudgetUsd: 0 } })).toBeNull();
    expect(buildGeminiCodingAdapter(pool, { geminiCoding: enabled })).toBeInstanceOf(GeminiCodingAdapter);
  });

  it("flag off: google is listed as disabled → provider_adapter_disabled; anthropic still resolves", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith("SELECT provider, usage_mode")) return { rows: [{ provider: "google", usage_mode: "api" }] };
      return { rows: [], rowCount: 1 };
    });
    const fakePool = { query } as unknown as Pool;
    const resolver = createCodingAdapterResolver(fakePool, { geminiCoding: DEFAULT_GEMINI_CODING_CONFIG }, anthropic);
    const err = await resolver.adapterFor("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManagerError);
    expect((err as ManagerError).code).toBe("provider_adapter_disabled");
    await expect(resolver.adapterFor("00000000-0000-4000-8000-000000000001", null)).resolves.toBe(anthropic);
  });

  it("flag on: google resolves to the Gemini adapter", async () => {
    const query = vi.fn(async () => ({ rows: [{ provider: "google", usage_mode: "api" }] }));
    const resolver = createCodingAdapterResolver({ query } as unknown as Pool, { geminiCoding: enabled }, anthropic);
    await expect(
      resolver.adapterFor("00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"),
    ).resolves.toBeInstanceOf(GeminiCodingAdapter);
  });
});
