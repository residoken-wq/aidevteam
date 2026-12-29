/**
 * Bảng giá Anthropic, bản lưu 03/11/2026.
 * Đơn vị: USD / 1M token.
 */
export interface ModelPricing {
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number;
  cacheWritePer1M: number;
}

export type PricingTable = Record<string, ModelPricing>;

// Nguồn: bảng giá Anthropic, bản lưu 03/11/2026
export const DEFAULT_PRICING_TABLE: PricingTable = {
  "claude-opus-5-5": {
    inputPer1M: 4.0,
    outputPer1M: 20.0,
    cacheReadPer1M: 0.2,
    cacheWritePer1M: 5.0,
  },
  // P9-01 (D-2026-12-29-09): giá Haiku 5.5 cho prompt ≤ 100.000 token, theo
  // https://platform.claude.com/docs/en/about-claude/pricing (đọc 29/12/2026). Prompt > 100.000 token có
  // giá cao hơn (input 0.50, output 2.50); adapter tài liệu cắt dữ liệu ở 80.000 ký tự nên luôn dưới ngưỡng.
  "claude-haiku-5-5": {
    inputPer1M: 0.1,
    outputPer1M: 0.5,
    cacheReadPer1M: 0.01,
    cacheWritePer1M: 0.125,
  },
};

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
}

/**
 * Model không có trong bảng thì tính theo giá cao nhất trong bảng nhân 2.5
 * và ghi audit manager.unknown_model_price. Cách tính này phòng trường hợp
 * fallback sang model đắt hơn.
 */
export function getPricingForModel(
  model: string,
  table: PricingTable = DEFAULT_PRICING_TABLE,
): { pricing: ModelPricing; isUnknown: boolean } {
  const found = table[model];
  if (found) {
    return { pricing: found, isUnknown: false };
  }

  const entries = Object.values(table);
  const maxInput = entries.length > 0 ? Math.max(...entries.map((e) => e.inputPer1M)) : 4.0;
  const maxOutput = entries.length > 0 ? Math.max(...entries.map((e) => e.outputPer1M)) : 20.0;
  const maxCacheRead = entries.length > 0 ? Math.max(...entries.map((e) => e.cacheReadPer1M)) : 0.2;
  const maxCacheWrite = entries.length > 0 ? Math.max(...entries.map((e) => e.cacheWritePer1M)) : 5.0;

  return {
    pricing: {
      inputPer1M: maxInput * 2.5,
      outputPer1M: maxOutput * 2.5,
      cacheReadPer1M: maxCacheRead * 2.5,
      cacheWritePer1M: maxCacheWrite * 2.5,
    },
    isUnknown: true,
  };
}

/**
 * Tính chi phí bằng micro-USD (1 USD = 1,000,000 micro-USD).
 * 1 USD / 1M token = 1 micro-USD / 1 token.
 */
export function calculateCostMicros(
  pricing: ModelPricing,
  usage: TokenUsage,
): number {
  const inputCost = usage.inputTokens * pricing.inputPer1M;
  const outputCost = usage.outputTokens * pricing.outputPer1M;
  const cacheReadCost = (usage.cacheReadTokens ?? 0) * pricing.cacheReadPer1M;
  const cacheWriteCost = (usage.cacheWriteTokens ?? 0) * pricing.cacheWritePer1M;

  return Math.round(inputCost + outputCost + cacheReadCost + cacheWriteCost);
}
