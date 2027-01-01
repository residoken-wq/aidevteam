import type { Pool } from "@aidevteam/db";
import type { ProviderSecretKekConfig } from "../config";
import type { GeminiCodingConfig, GeminiModelConfig } from "../model-config";
import { buildCodingAdapterRegistry, CodingAdapterResolver } from "./coding-adapter-resolver";
import type { GeminiClientInterface } from "./gemini-client";
import { GeminiCodingAdapter, type GeminiKeyResolver } from "./gemini-coding-adapter";
import type { ProviderAdapter } from "./provider-adapter";
import { resolveGeminiProviderAccountSecret, type ProviderSecretResolverDeps } from "./provider-secret-resolver";

/** The config slices the coding adapters need; satisfied by both AppConfig (api) and WorkerConfig. */
export interface GeminiWiringConfig {
  geminiModels?: GeminiModelConfig;
  geminiCoding?: GeminiCodingConfig;
  providerSecretKek?: ProviderSecretKekConfig;
}

export interface GeminiWiringDeps {
  /** Tests inject a fake client; production builds `RealGeminiClient` per resolved key. */
  geminiClientFactory?: (apiKey: string) => GeminiClientInterface;
  secretResolverDeps?: ProviderSecretResolverDeps;
}

/**
 * GEM-2: the org's Gemini key for one call via the ADR-015 `db:` store (google + usage_mode api + approved,
 * same org). Any failure is "no key"; the reason is not passed on so nothing about the secret leaks.
 */
export function geminiKeyResolver(pool: Pool, config: GeminiWiringConfig, deps: GeminiWiringDeps = {}): GeminiKeyResolver {
  const base = deps.secretResolverDeps;
  const resolverDeps: ProviderSecretResolverDeps | undefined =
    base?.kekStore || base?.kekConfig || base?.env || !config.providerSecretKek
      ? base
      : { ...base, kekConfig: config.providerSecretKek };
  return async (orgId, providerAccountId) => {
    const res = await resolveGeminiProviderAccountSecret(pool, orgId, providerAccountId, resolverDeps);
    return res.ok ? res.apiKey : null;
  };
}

/**
 * GEM-2 (ADR-016 §3.4): the Gemini coding adapter, or null when GEMINI_CODING_ENABLED is false (default) or the
 * instance cap is missing. Null means `google` is not registered, so a google-bound run fails closed with
 * `provider_adapter_disabled` before any network call.
 */
export function buildGeminiCodingAdapter(
  pool: Pool,
  config: GeminiWiringConfig,
  deps: GeminiWiringDeps = {},
): GeminiCodingAdapter | null {
  const coding = config.geminiCoding;
  if (!coding?.enabled || coding.monthlyBudgetUsd === null || !(coding.monthlyBudgetUsd > 0)) return null;
  return new GeminiCodingAdapter(pool, {
    resolveKey: geminiKeyResolver(pool, config, deps),
    monthlyBudgetUsd: coding.monthlyBudgetUsd,
    models: config.geminiModels,
    // Only the config-driven Gemini prices; the Anthropic table is never used for Gemini models.
    pricingTable: coding.pricingTable,
    clientFactory: deps.geminiClientFactory,
  });
}

/**
 * AGT-1 + GEM-2: the resolver the worker (local coding runner) and the worker API use. `anthropic` is always
 * registered; `google` only behind GEMINI_CODING_ENABLED, otherwise it is listed as disabled.
 */
export function createCodingAdapterResolver(
  pool: Pool,
  config: GeminiWiringConfig,
  anthropic: ProviderAdapter,
  deps: GeminiWiringDeps = {},
): CodingAdapterResolver {
  const gemini = buildGeminiCodingAdapter(pool, config, deps);
  return new CodingAdapterResolver(pool, {
    adapters: buildCodingAdapterRegistry({ anthropic, gemini }),
    disabledProviders: gemini ? [] : ["google"],
  });
}
