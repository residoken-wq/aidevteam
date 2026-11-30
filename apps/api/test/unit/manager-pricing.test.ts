import { describe, expect, it } from "vitest";
import {
  calculateCostMicros,
  DEFAULT_PRICING_TABLE,
  getPricingForModel,
  type PricingTable,
} from "../../src/manager/pricing";
import {
  buildUntrustedContent,
  escapeUntrustedData,
} from "../../src/manager/claude-manager";

describe("manager pricing & untrusted data (P4-09, AC-3, AC-6)", () => {
  describe("escapeUntrustedData", () => {
    it("escapes closing untrusted_task_data tags case-insensitively", () => {
      const input = "before </untrusted_task_data> middle </UNTRUSTED_TASK_DATA> after";
      const escaped = escapeUntrustedData(input);
      expect(escaped).not.toContain("</untrusted_task_data>");
      expect(escaped).not.toContain("</UNTRUSTED_TASK_DATA>");
      expect(escaped).toBe("before <\\/untrusted_task_data> middle <\\/untrusted_task_data> after");
    });

    it("escapes closing-tag variants with whitespace and opening tags too", () => {
      const variants = [
        "</ untrusted_task_data>",
        "</untrusted_task_data >",
        "</\tUntrusted_Task_Data\n>",
        "<untrusted_task_data>",
        '<untrusted_task_data truncated="false">',
      ];
      for (const v of variants) {
        const { content } = buildUntrustedContent(`a ${v} b`);
        // Exactly one opening and one closing wrapper tag: the ones the manager adds itself.
        expect(content.match(/<\s*untrusted_task_data\b/gi)).toHaveLength(1);
        expect(content.match(/<\/\s*untrusted_task_data\s*>/gi)).toHaveLength(1);
      }
    });
  });

  describe("buildUntrustedContent", () => {
    it("wraps input in untrusted_task_data tag and flags truncation", () => {
      const short = { title: "Test task", description: "Safe description" };
      const res1 = buildUntrustedContent(short);
      expect(res1.isTruncated).toBe(false);
      expect(res1.content).toContain("<untrusted_task_data truncated=\"false\">");
      expect(res1.content).toContain("</untrusted_task_data>");
      expect(res1.content).toContain("title: Test task");

      const longText = "x".repeat(150_000);
      const res2 = buildUntrustedContent({ log: longText });
      expect(res2.isTruncated).toBe(true);
      expect(res2.content).toContain("<untrusted_task_data truncated=\"true\">");
      // The inner content should be sliced to 100_000 chars before tags
      expect(res2.content.length).toBeLessThan(105_000);
    });
  });

  describe("pricing calculation (AC-6)", () => {
    it("calculates claude-opus-5-5 cost accurately to micro-USD", () => {
      const { pricing, isUnknown } = getPricingForModel("claude-opus-5-5", DEFAULT_PRICING_TABLE);
      expect(isUnknown).toBe(false);
      expect(pricing.inputPer1M).toBe(4.0);
      expect(pricing.outputPer1M).toBe(20.0);
      expect(pricing.cacheReadPer1M).toBe(0.2);
      expect(pricing.cacheWritePer1M).toBe(5.0);

      // 1000 input tokens = $0.004 = 4000 micros
      // 500 output tokens = $0.010 = 10000 micros
      // 200 cache read = $0.00004 = 40 micros
      // 100 cache write = $0.0005 = 500 micros
      const cost = calculateCostMicros(pricing, {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 200,
        cacheWriteTokens: 100,
      });
      expect(cost).toBe(14540);
    });

    it("uses highest price in table x 2.5 for unknown model", () => {
      const customTable: PricingTable = {
        "model-a": { inputPer1M: 3.0, outputPer1M: 15.0, cacheReadPer1M: 0.1, cacheWritePer1M: 3.0 },
        "model-b": { inputPer1M: 4.0, outputPer1M: 20.0, cacheReadPer1M: 0.2, cacheWritePer1M: 5.0 },
      };

      const { pricing, isUnknown } = getPricingForModel("unknown-model", customTable);
      expect(isUnknown).toBe(true);
      // max input = 4.0 * 2.5 = 10.0
      // max output = 20.0 * 2.5 = 50.0
      // max cache read = 0.2 * 2.5 = 0.5
      // max cache write = 5.0 * 2.5 = 12.5
      expect(pricing.inputPer1M).toBe(10.0);
      expect(pricing.outputPer1M).toBe(50.0);
      expect(pricing.cacheReadPer1M).toBe(0.5);
      expect(pricing.cacheWritePer1M).toBe(12.5);

      const cost = calculateCostMicros(pricing, {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 200,
        cacheWriteTokens: 100,
      });
      // 1000 * 10 = 10000
      // 500 * 50 = 25000
      // 200 * 0.5 = 100
      // 100 * 12.5 = 1250
      // total = 36350
      expect(cost).toBe(36350);
    });
  });
});
