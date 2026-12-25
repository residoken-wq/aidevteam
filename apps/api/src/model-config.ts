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

/**
 * GEM-2 (ADR-016 §3.3, §3.4): switch, instance cap and prices for the Gemini coding adapter.
 *
 * Gemini prices are UNVERIFIED, so none ship in code: `GEMINI_PRICING_JSON` is empty by default and every
 * model in GEMINI_MODEL_ALLOWLIST must have an entry there (startup error otherwise). With no price no model
 * can be allowlisted, so every Gemini run fails closed with `model_not_allowed`. Each entry must name the
 * official source it was copied from and the date it was checked, so the price stays traceable.
 */
export interface GeminiPriceSource {
  source: string;
  checkedAt: string;
}

export interface GeminiCodingConfig {
  /** GEMINI_CODING_ENABLED: register GeminiCodingAdapter for `google` accounts. Default false. */
  enabled: boolean;
  /** Instance-wide monthly cap for provider `google` (USD). Required when enabled. */
  monthlyBudgetUsd: number | null;
  /** Gemini-only pricing table; empty by default. */
  pricingTable: PricingTable;
  /** Where each price came from (model id → source URL and check date). */
  priceSources: Record<string, GeminiPriceSource>;
}

const MAX_GEMINI_MONTHLY_BUDGET_USD = 10000;

const GeminiPriceEntrySchema = z
  .object({
    inputPer1M: z.number().finite().nonnegative(),
    outputPer1M: z.number().finite().nonnegative(),
    source: z.string().trim().regex(/^https:\/\/\S{1,500}$/, "source must be an https:// URL"),
    checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "checkedAt must be YYYY-MM-DD"),
  })
  .strict();

type GeminiPricingParse = { ok: true; entries: Record<string, z.infer<typeof GeminiPriceEntrySchema>> } | { ok: false; error: string };

function parseGeminiPricing(raw: string | undefined): GeminiPricingParse {
  if (raw === undefined || raw.trim() === "") return { ok: true, entries: {} };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "GEMINI_PRICING_JSON must be valid JSON" };
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return { ok: false, error: "GEMINI_PRICING_JSON must be a JSON object keyed by model id" };
  }
  const entries: Record<string, z.infer<typeof GeminiPriceEntrySchema>> = {};
  for (const [model, value] of Object.entries(json as Record<string, unknown>)) {
    if (!CODING_MODEL_RE.test(model)) {
      return { ok: false, error: "GEMINI_PRICING_JSON keys must be model ids (lowercase letters, digits, . and -)" };
    }
    const parsed = GeminiPriceEntrySchema.safeParse(value);
    if (!parsed.success) {
      return {
        ok: false,
        error: `GEMINI_PRICING_JSON entry for ${model} must be {inputPer1M, outputPer1M, source (https URL), checkedAt (YYYY-MM-DD)}`,
      };
    }
    entries[model] = parsed.data;
  }
  return { ok: true, entries };
}

export const geminiCodingEnvShape = {
  GEMINI_CODING_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  GEMINI_MONTHLY_BUDGET_USD: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? undefined : Number(v))),
  GEMINI_PRICING_JSON: z
    .string()
    .optional()
    .transform((v) => parseGeminiPricing(v)),
};

export interface GeminiCodingEnvInput {
  GEMINI_CODING_ENABLED: boolean;
  GEMINI_MONTHLY_BUDGET_USD: number | undefined;
  GEMINI_PRICING_JSON: GeminiPricingParse;
}

/** The Gemini pricing table from the env (empty when unset or invalid; invalid also fails validation). */
export function geminiPricingTableFromEnv(data: Pick<GeminiCodingEnvInput, "GEMINI_PRICING_JSON">): PricingTable {
  if (!data.GEMINI_PRICING_JSON.ok) return {};
  return Object.fromEntries(
    Object.entries(data.GEMINI_PRICING_JSON.entries).map(([model, e]) => [
      model,
      // Cached tokens are part of promptTokenCount and the adapter does not price cache separately.
      { inputPer1M: e.inputPer1M, outputPer1M: e.outputPer1M, cacheReadPer1M: 0, cacheWritePer1M: 0 },
    ]),
  );
}

/**
 * Startup checks for the Gemini switch, cap and prices; also validates GEMINI_MODEL_ALLOWLIST against the
 * Gemini pricing table (never against the Anthropic table).
 */
export function validateGeminiCodingEnv(data: GeminiCodingEnvInput & GeminiModelEnvInput, ctx: z.RefinementCtx): void {
  if (!data.GEMINI_PRICING_JSON.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["GEMINI_PRICING_JSON"], message: data.GEMINI_PRICING_JSON.error });
  }
  validateGeminiModelEnv(data, ctx, geminiPricingTableFromEnv(data));
  if (data.GEMINI_CODING_ENABLED) {
    const b = data.GEMINI_MONTHLY_BUDGET_USD;
    if (b === undefined || !Number.isFinite(b) || b <= 0 || b > MAX_GEMINI_MONTHLY_BUDGET_USD) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GEMINI_MONTHLY_BUDGET_USD"],
        message: `GEMINI_MONTHLY_BUDGET_USD must be a positive number up to ${MAX_GEMINI_MONTHLY_BUDGET_USD} when GEMINI_CODING_ENABLED is true`,
      });
    }
  }
}

export function buildGeminiCodingConfig(data: GeminiCodingEnvInput): GeminiCodingConfig {
  const entries = data.GEMINI_PRICING_JSON.ok ? data.GEMINI_PRICING_JSON.entries : {};
  return {
    enabled: data.GEMINI_CODING_ENABLED,
    monthlyBudgetUsd: data.GEMINI_CODING_ENABLED ? (data.GEMINI_MONTHLY_BUDGET_USD ?? null) : null,
    pricingTable: geminiPricingTableFromEnv(data),
    priceSources: Object.fromEntries(
      Object.entries(entries).map(([model, e]) => [model, { source: e.source, checkedAt: e.checkedAt }]),
    ),
  };
}

/** Gemini coding stays off unless a config says otherwise. */
export const DEFAULT_GEMINI_CODING_CONFIG: Readonly<GeminiCodingConfig> = Object.freeze({
  enabled: false,
  monthlyBudgetUsd: null,
  pricingTable: {},
  priceSources: {},
});
