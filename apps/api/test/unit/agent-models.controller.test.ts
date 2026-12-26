import { describe, expect, it } from "vitest";
import { AgentModelsController } from "../../src/agents/agent-models.controller";
import { testConfig } from "../helpers";

describe("GEM-6 AgentModelsController", () => {
  it("flag off: returns anthropic top-level and only anthropic in byProvider (no google)", () => {
    const controller = new AgentModelsController(
      testConfig({
        codingModels: {
          provider: "anthropic",
          allowlist: ["claude-opus-5-5", "claude-test-b"],
          defaultModel: "claude-opus-5-5",
          managerModel: "claude-opus-5-5",
        },
        geminiCoding: {
          enabled: false,
          monthlyBudgetUsd: null,
          pricingTable: {},
          priceSources: {},
        },
        geminiModels: { provider: "google", allowlist: ["gemini-test-model"] },
      }),
    );

    expect(controller.list()).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5", "claude-test-b"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        {
          provider: "anthropic",
          models: ["claude-opus-5-5", "claude-test-b"],
          defaultModel: "claude-opus-5-5",
        },
      ],
    });
  });

  it("flag on + empty allowlist: includes google in byProvider with empty models and defaultModel null", () => {
    const controller = new AgentModelsController(
      testConfig({
        geminiCoding: {
          enabled: true,
          monthlyBudgetUsd: 10,
          pricingTable: {},
          priceSources: {},
        },
        geminiModels: { provider: "google", allowlist: [] },
      }),
    );

    expect(controller.list()).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        {
          provider: "anthropic",
          models: ["claude-opus-5-5"],
          defaultModel: "claude-opus-5-5",
        },
        {
          provider: "google",
          models: [],
          defaultModel: null,
        },
      ],
    });
  });

  it("flag on + priced allowlist: includes google models in byProvider with defaultModel null", () => {
    const controller = new AgentModelsController(
      testConfig({
        geminiCoding: {
          enabled: true,
          monthlyBudgetUsd: 10,
          pricingTable: {
            "gemini-test-model": { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0, cacheWritePer1M: 0 },
          },
          priceSources: {},
        },
        geminiModels: { provider: "google", allowlist: ["gemini-test-model"] },
      }),
    );

    expect(controller.list()).toEqual({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        {
          provider: "anthropic",
          models: ["claude-opus-5-5"],
          defaultModel: "claude-opus-5-5",
        },
        {
          provider: "google",
          models: ["gemini-test-model"],
          defaultModel: null,
        },
      ],
    });
  });
});
