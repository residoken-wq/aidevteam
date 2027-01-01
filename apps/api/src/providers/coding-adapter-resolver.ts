import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { ManagerError } from "../manager/errors";
import type { CodingProposeOptions } from "./claude-coding-adapter";
import { AdapterMetadataSchema, type ProviderAdapter } from "./provider-adapter";

/**
 * Adapters keyed by `provider_accounts.provider`. AGT-1 registers only `anthropic`; GEM-1 (ADR-016 §3) adds
 * `google` here. A provider without an entry fails closed with `provider_adapter_unavailable`.
 */
export type CodingAdapterRegistry = Readonly<Partial<Record<string, ProviderAdapter>>>;

export interface CodingAdapterRegistryInput {
  /** Always present: agents without a bound account and `anthropic` accounts use it. */
  anthropic: ProviderAdapter;
  /** GEM-1: registered under `google` only when passed (GEM-2 passes it behind GEMINI_CODING_ENABLED). */
  gemini?: ProviderAdapter | null;
}

function validateCodingAdapter(expectedProvider: string, adapter: ProviderAdapter): ProviderAdapter {
  const parsed = AdapterMetadataSchema.safeParse(adapter?.metadata);
  if (!parsed.success) {
    throw new Error(
      `Invalid adapter metadata for provider "${expectedProvider}": ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    );
  }
  if (parsed.data.provider !== expectedProvider) {
    throw new Error(
      `Adapter metadata provider mismatch for slot "${expectedProvider}": got "${parsed.data.provider}"`,
    );
  }
  if (!parsed.data.capabilities.includes("propose_patch")) {
    throw new Error(
      `Adapter "${parsed.data.id}" for provider "${expectedProvider}" lacks required capability "propose_patch"`,
    );
  }
  return adapter;
}

/**
 * GEM-1: builds the provider registry. Without `gemini` the registry holds only `anthropic`, so a `google`
 * account still fails closed with `provider_adapter_unavailable` (production behaviour unchanged).
 * P4-01B: validates adapter metadata schema, registry provider match, and `propose_patch` capability at startup.
 */
export function buildCodingAdapterRegistry(input: CodingAdapterRegistryInput): CodingAdapterRegistry {
  const registry: Record<string, ProviderAdapter> = {
    anthropic: validateCodingAdapter("anthropic", input.anthropic),
  };
  if (input.gemini) {
    registry.google = validateCodingAdapter("google", input.gemini);
  }
  return Object.freeze(registry);
}

export interface CodingAdapterResolverOptions {
  adapters: CodingAdapterRegistry;
  /**
   * GEM-2: providers whose adapter exists but is switched off by configuration (e.g. `google` while
   * GEMINI_CODING_ENABLED=false). A bound account of such a provider fails with `provider_adapter_disabled`.
   */
  disabledProviders?: readonly string[];
  /** Provider used when the agent has no provider account bound (today: anthropic, the default key). */
  defaultProvider?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RunBinding {
  providerAccountId: string | null;
  model: string | null;
}

/**
 * AGT-1: picks the coding adapter from the provider of the agent's bound provider account and passes the agent's
 * model on. Accepts the same call shapes as `ClaudeCodingAdapter.proposePatch` (run id or explicit options), so
 * the local coding runner and the worker API can use it in place of the adapter.
 */
export class CodingAdapterResolver {
  private readonly adapters: CodingAdapterRegistry;
  private readonly defaultProvider: string;
  private readonly disabledProviders: ReadonlySet<string>;

  constructor(
    private readonly pool: Pool,
    options: CodingAdapterResolverOptions,
  ) {
    this.adapters = options.adapters;
    this.defaultProvider = options.defaultProvider ?? "anthropic";
    this.disabledProviders = new Set(options.disabledProviders ?? []);
  }

  async proposePatch(
    orgId: string,
    input: CodingPatchInput,
    optionsOrRunId?: string | CodingProposeOptions,
  ): Promise<CodingPatchProposal> {
    let binding: RunBinding;
    let idempotencyKey: string | null = null;
    if (typeof optionsOrRunId === "object" && optionsOrRunId !== null) {
      binding = { providerAccountId: optionsOrRunId.providerAccountId ?? null, model: optionsOrRunId.model ?? null };
      idempotencyKey = optionsOrRunId.idempotencyKey ?? null;
    } else if (typeof optionsOrRunId === "string" && UUID_RE.test(optionsOrRunId)) {
      binding = await this.runBinding(orgId, optionsOrRunId);
    } else {
      binding = { providerAccountId: null, model: null };
    }

    const adapter = await this.adapterFor(orgId, binding.providerAccountId);
    return adapter.proposePatch(orgId, input, {
      providerAccountId: binding.providerAccountId,
      model: binding.model,
      idempotencyKey,
    });
  }

  /**
   * The adapter for an agent's provider account. Fails closed, before any provider call, with
   * `provider_usage_mode_assisted` (account is `assisted`), `provider_adapter_disabled` (adapter switched off)
   * or `provider_adapter_unavailable` (no adapter for the provider).
   */
  async adapterFor(orgId: string, providerAccountId: string | null): Promise<ProviderAdapter> {
    let provider = this.defaultProvider;
    if (providerAccountId !== null) {
      const r = await this.pool.query<{ provider: string; usage_mode: string }>(
        "SELECT provider, usage_mode FROM provider_accounts WHERE id = $1 AND org_id = $2",
        [providerAccountId, orgId],
      );
      // An account that is not in this org is left to the adapter's key resolver, which rejects it
      // (provider_key_unavailable); it never selects another org's provider.
      const row = r.rows[0];
      provider = row?.provider ?? this.defaultProvider;
      if (row && row.usage_mode !== "api") {
        await writeAudit(this.pool, {
          action: "coding.provider_usage_mode_assisted",
          orgId,
          metadata: { provider, providerAccountId },
        });
        throw new ManagerError(
          "provider_usage_mode_assisted",
          "The agent's provider account is in assisted mode; the platform does not call the provider for it",
        );
      }
    }
    const adapter = Object.hasOwn(this.adapters, provider) ? this.adapters[provider] : undefined;
    if (!adapter && this.disabledProviders.has(provider)) {
      await writeAudit(this.pool, {
        action: "coding.provider_adapter_disabled",
        orgId,
        metadata: { provider, providerAccountId },
      });
      throw new ManagerError("provider_adapter_disabled", "The coding adapter for the agent's provider is switched off");
    }
    if (!adapter) {
      await writeAudit(this.pool, {
        action: "coding.provider_adapter_unavailable",
        orgId,
        metadata: { provider, providerAccountId },
      });
      throw new ManagerError(
        "provider_adapter_unavailable",
        "No coding adapter is available for the agent's provider account",
      );
    }
    return adapter;
  }

  private async runBinding(orgId: string, runId: string): Promise<RunBinding> {
    const r = await this.pool.query<{ provider_account_id: string | null; model: string | null }>(
      `SELECT a.provider_account_id, a.model
         FROM agent_runs r
         JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
         JOIN agents a ON a.id = t.agent_id AND a.org_id = t.org_id
        WHERE r.id = $1 AND r.org_id = $2`,
      [runId, orgId],
    );
    return { providerAccountId: r.rows[0]?.provider_account_id ?? null, model: r.rows[0]?.model ?? null };
  }
}
