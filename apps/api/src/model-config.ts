import { z } from "zod";
import { DEFAULT_PRICING_TABLE, type PricingTable } from "./manager/pricing";

/**
 * AGT-1: which Anthropic models the coding adapter and the Claude Manager may call.
 * Configuration decides the model; code holds only the fallback defaults below. Fails closed at startup when
 * the default/manager model is outside the allowlist or an allowlisted model has no price in the pricing table.
 */
export interface CodingModelConfig {
  /** Provider the allowlist applies to. Only Anthropic until GEM-1 (ADR-016) registers another adapter. */
  provider: "anthropic";
  /** Exact model ids an agent may be configured with and the coding adapter may call. */
  allowlist: string[];
  /** Model used when the agent has no model set. Always in `allowlist`. */
  defaultModel: string;
  /** Model the Claude Manager (plan, review, PR review) calls. Always in `allowlist`. */
  managerModel: string;
}

export const DEFAULT_CODING_MODEL = "claude-opus-5-5";

export const DEFAULT_CODING_MODEL_CONFIG: Readonly<CodingModelConfig> = Object.freeze({
  provider: "anthropic",
  allowlist: [DEFAULT_CODING_MODEL],
  defaultModel: DEFAULT_CODING_MODEL,
  managerModel: DEFAULT_CODING_MODEL,
});

const CODING_MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,99}$/;

const trimmedOr = (fallback: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? fallback : v.trim()));

export const codingModelEnvShape = {
  CODING_MODEL_ALLOWLIST: z
    .string()
    .optional()
    .transform((v) => {
      const list = (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      return list.length > 0 ? [...new Set(list)] : [DEFAULT_CODING_MODEL];
    }),
  CODING_DEFAULT_MODEL: trimmedOr(DEFAULT_CODING_MODEL),
  CLAUDE_MANAGER_MODEL: trimmedOr(DEFAULT_CODING_MODEL),
};

export interface CodingModelEnvInput {
  CODING_MODEL_ALLOWLIST: string[];
  CODING_DEFAULT_MODEL: string;
  CLAUDE_MANAGER_MODEL: string;
}

export function validateCodingModelEnv(
  data: CodingModelEnvInput,
  ctx: z.RefinementCtx,
  pricingTable: PricingTable = DEFAULT_PRICING_TABLE,
): void {
  if (data.CODING_MODEL_ALLOWLIST.some((m) => !CODING_MODEL_RE.test(m))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CODING_MODEL_ALLOWLIST"],
      message: "CODING_MODEL_ALLOWLIST must be comma-separated model ids (lowercase letters, digits, . and -)",
    });
    return;
  }
  const unpriced = data.CODING_MODEL_ALLOWLIST.filter((m) => !Object.hasOwn(pricingTable, m));
  if (unpriced.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["CODING_MODEL_ALLOWLIST"],
      message: `CODING_MODEL_ALLOWLIST has models without a price in the pricing table: ${unpriced.join(", ")}`,
    });
  }
  for (const key of ["CODING_DEFAULT_MODEL", "CLAUDE_MANAGER_MODEL"] as const) {
    if (!data.CODING_MODEL_ALLOWLIST.includes(data[key])) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} must be one of CODING_MODEL_ALLOWLIST`,
      });
    }
  }
}

export function buildCodingModelConfig(data: CodingModelEnvInput): CodingModelConfig {
  return {
    provider: "anthropic",
    allowlist: [...data.CODING_MODEL_ALLOWLIST],
    defaultModel: data.CODING_DEFAULT_MODEL,
    managerModel: data.CLAUDE_MANAGER_MODEL,
  };
}

/** Configured models, or the built-in defaults when a caller (tests, partial configs) passes none. */
export function resolveCodingModels(config: CodingModelConfig | undefined | null): CodingModelConfig {
  return config ?? { ...DEFAULT_CODING_MODEL_CONFIG, allowlist: [...DEFAULT_CODING_MODEL_CONFIG.allowlist] };
}

/** Exact match only: no prefix, case or alias matching. */
export function isAllowedCodingModel(config: CodingModelConfig | undefined | null, model: string): boolean {
  return resolveCodingModels(config).allowlist.includes(model);
}

/**
 * GEM-1 (ADR-016 §3): which Gemini models the Gemini coding adapter may call. Separate from the Anthropic
 * allowlist above. Empty by default: no Gemini model name is hard-coded, so every Gemini run fails with
 * `model_not_allowed` until an operator lists a model that also has a price in the pricing table.
 */
export interface GeminiModelConfig {
  provider: "google";
  /** Exact model ids a google-account agent may be configured with. Empty = no Gemini run may start. */
  allowlist: string[];
}

export const DEFAULT_GEMINI_MODEL_CONFIG: Readonly<GeminiModelConfig> = Object.freeze({
  provider: "google",
  allowlist: [],
});

export const geminiModelEnvShape = {
  GEMINI_MODEL_ALLOWLIST: z
    .string()
    .optional()
    .transform((v) => [...new Set((v ?? "").split(",").map((x) => x.trim()).filter(Boolean))]),
};

export interface GeminiModelEnvInput {
  GEMINI_MODEL_ALLOWLIST: string[];
}

/** Fails startup when a listed Gemini model is malformed or has no price in the pricing table. */
export function validateGeminiModelEnv(
  data: GeminiModelEnvInput,
  ctx: z.RefinementCtx,
  pricingTable: PricingTable = DEFAULT_PRICING_TABLE,
): void {
  if (data.GEMINI_MODEL_ALLOWLIST.some((m) => !CODING_MODEL_RE.test(m))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GEMINI_MODEL_ALLOWLIST"],
      message: "GEMINI_MODEL_ALLOWLIST must be comma-separated model ids (lowercase letters, digits, . and -)",
    });
    return;
  }
  const unpriced = data.GEMINI_MODEL_ALLOWLIST.filter((m) => !Object.hasOwn(pricingTable, m));
  if (unpriced.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["GEMINI_MODEL_ALLOWLIST"],
      message: `GEMINI_MODEL_ALLOWLIST has models without a price in the pricing table: ${unpriced.join(", ")}`,
    });
  }
}

export function buildGeminiModelConfig(data: GeminiModelEnvInput): GeminiModelConfig {
  return { provider: "google", allowlist: [...data.GEMINI_MODEL_ALLOWLIST] };
}

/** Configured Gemini models, or the empty built-in default (every run fails closed). */
export function resolveGeminiModels(config: GeminiModelConfig | undefined | null): GeminiModelConfig {
  return config ?? { ...DEFAULT_GEMINI_MODEL_CONFIG, allowlist: [] };
}
