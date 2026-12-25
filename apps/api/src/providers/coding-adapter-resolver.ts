import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { ManagerError } from "../manager/errors";
import type { CodingProposeOptions } from "./claude-coding-adapter";

/** What a provider-specific coding adapter must offer the resolver. `ClaudeCodingAdapter` satisfies it. */
export interface CodingAdapter {
  proposePatch(orgId: string, input: CodingPatchInput, options?: CodingProposeOptions): Promise<CodingPatchProposal>;
}

/**
 * Adapters keyed by `provider_accounts.provider`. AGT-1 registers only `anthropic`; GEM-1 (ADR-016 §3) adds
 * `google` here. A provider without an entry fails closed with `provider_adapter_unavailable`.
 */
export type CodingAdapterRegistry = Readonly<Partial<Record<string, CodingAdapter>>>;

export interface CodingAdapterRegistryInput {
  /** Always present: agents without a bound account and `anthropic` accounts use it. */
  anthropic: CodingAdapter;
  /** GEM-1: registered under `google` only when passed (GEM-2 passes it behind GEMINI_CODING_ENABLED). */
  gemini?: CodingAdapter | null;
}

/**
 * GEM-1: builds the provider registry. Without `gemini` the registry holds only `anthropic`, so a `google`
 * account still fails closed with `provider_adapter_unavailable` (production behaviour unchanged).
 */
export function buildCodingAdapterRegistry(input: CodingAdapterRegistryInput): CodingAdapterRegistry {
  const registry: Record<string, CodingAdapter> = { anthropic: input.anthropic };
  if (input.gemini) registry.google = input.gemini;
  return Object.freeze(registry);
}

export interface CodingAdapterResolverOptions {
  adapters: CodingAdapterRegistry;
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

  constructor(
    private readonly pool: Pool,
    options: CodingAdapterResolverOptions,
  ) {
    this.adapters = options.adapters;
    this.defaultProvider = options.defaultProvider ?? "anthropic";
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

  /** The adapter for an agent's provider account; throws `provider_adapter_unavailable` when none is registered. */
  async adapterFor(orgId: string, providerAccountId: string | null): Promise<CodingAdapter> {
    let provider = this.defaultProvider;
    if (providerAccountId !== null) {
      const r = await this.pool.query<{ provider: string }>(
        "SELECT provider FROM provider_accounts WHERE id = $1 AND org_id = $2",
        [providerAccountId, orgId],
      );
      // An account that is not in this org is left to the adapter's key resolver, which rejects it
      // (provider_key_unavailable); it never selects another org's provider.
      provider = r.rows[0]?.provider ?? this.defaultProvider;
    }
    const adapter = Object.hasOwn(this.adapters, provider) ? this.adapters[provider] : undefined;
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
