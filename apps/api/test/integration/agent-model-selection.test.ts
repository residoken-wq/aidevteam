import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ClaudeClientInterface, ClaudeMessageCreateParams } from "../../src/manager/claude-client";
import { ClaudeManager } from "../../src/manager/claude-manager";
import { ManagerError } from "../../src/manager/errors";
import { DEFAULT_PRICING_TABLE, type PricingTable } from "../../src/manager/pricing";
import type { CodingModelConfig } from "../../src/model-config";
import { ClaudeCodingAdapter, type CodingProposeOptions } from "../../src/providers/claude-coding-adapter";
import { CodingAdapterResolver } from "../../src/providers/coding-adapter-resolver";
import { buildAdapterMetadata, type ProviderAdapter } from "../../src/providers/provider-adapter";
import { RunQueue } from "../../src/runs/run-queue.service";
import { testConfig } from "../helpers";

/**
 * AGT-1: the agent's model and provider account decide the runtime; allowlist fails closed.
 * Fake data only (org-test-a from the test seed, fake keys, fake model ids).
 */
const MODEL_B = "claude-test-model-b";
const PRICING: PricingTable = {
  ...DEFAULT_PRICING_TABLE,
  [MODEL_B]: { inputPer1M: 1, outputPer1M: 5, cacheReadPer1M: 0.1, cacheWritePer1M: 1.25 },
};
const MODELS: CodingModelConfig = {
  provider: "anthropic",
  allowlist: ["claude-opus-5-5", MODEL_B],
  defaultModel: "claude-opus-5-5",
  managerModel: MODEL_B,
};
const FAKE_METADATA = buildAdapterMetadata({
  id: "fake-anthropic",
  provider: "anthropic",
  capabilities: ["propose_patch"],
  auth: { kind: "org_api_key", secretSource: "secret_ref" },
  license: { provider: "anthropic", termsUrl: "UNVERIFIED", approvedBy: "UNVERIFIED", accountBinding: "org_api_key" },
});
const fakeKey = ["sk", "-ant-", "test-", "AGT1FAKE0000000"].join("");

const input: CodingPatchInput = {
  taskTitle: "Refactor utils",
  taskDescription: "Update helper",
  files: [{ path: "src/utils.ts", content: "export const x = 1;\n" }],
};
const proposalJson = JSON.stringify({
  summary: "Bump x",
  patch: ["--- a/src/utils.ts", "+++ b/src/utils.ts", "@@ -1,1 +1,1 @@", "-export const x = 1;", "+export const x = 2;"].join("\n"),
  touchedPaths: ["src/utils.ts"],
  notes: [],
});

function capturingClient(responseText = proposalJson): { client: ClaudeClientInterface; calls: ClaudeMessageCreateParams[] } {
  const calls: ClaudeMessageCreateParams[] = [];
  return {
    calls,
    client: {
      async createMessage(params) {
        calls.push(params);
        return {
          id: `msg_${calls.length}`,
          model: params.model,
          content: [{ type: "text", text: responseText }],
          stop_reason: "end_turn",
          usage: { input_tokens: 100, output_tokens: 50 },
        };
      },
    },
  };
}

describe("AGT-1 agent model & provider selection", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgId: string;

  const config = (models: CodingModelConfig = MODELS) =>
    ({
      ...testConfig({
        claudeManager: { enabled: true, apiKey: fakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      codingModels: models,
    });

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) throw new Error("TEST_DATABASE_URL with a *_test database is required");
    pool = createPool(url, { max: 10 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });
    orgId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  });

  beforeEach(async () => {
    await pool.query("ALTER TABLE provider_usage DISABLE TRIGGER provider_usage_enforce_mutation");
    await pool.query("DELETE FROM provider_usage");
    await pool.query("ALTER TABLE provider_usage ENABLE TRIGGER provider_usage_enforce_mutation");
    await pool.query("DELETE FROM agent_runs");
    await pool.query("DELETE FROM tasks");
    await pool.query("ALTER TABLE agent_config_versions DISABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agent_config_versions");
    await pool.query("ALTER TABLE agent_config_versions ENABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agents");
    await pool.query("DELETE FROM provider_accounts");
  });

  afterAll(async () => {
    await pool.end();
  });

  async function usageModels(): Promise<string[]> {
    const r = await pool.query<{ model: string }>("SELECT model FROM provider_usage WHERE org_id = $1 ORDER BY created_at", [orgId]);
    return r.rows.map((x) => x.model);
  }
  async function auditCount(action: string): Promise<number> {
    const r = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE org_id = $1 AND action = $2", [orgId, action]);
    return r.rows[0]!.n;
  }

  let seq = 0;
  async function runFor(agent: { model: string | null; providerAccountId: string | null }): Promise<string> {
    seq += 1;
    const projectId = (
      await pool.query<{ id: string }>(
        "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $3) RETURNING id",
        [orgId, `proj-agt1-${seq}-${Date.now()}`, `Proj AGT1 ${seq} ${Date.now()}`],
      )
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'w-agt1-' || substr(md5(random()::text), 1, 8), 'Worker AGT1', 'mock', '/srv/workers/agt1-' || substr(md5(random()::text), 1, 8), true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name, model, provider_account_id) VALUES ($1, 'agent-agt1-' || substr(md5(random()::text), 1, 8), 'Agent AGT1', $2, $3) RETURNING id",
        [orgId, agent.model, agent.providerAccountId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, 1, 'AGT1 task', $3) RETURNING id",
        [orgId, projectId, agentId],
      )
    ).rows[0]!.id;
    return (
      await pool.query<{ id: string }>(
        "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
        [orgId, taskId, workerId],
      )
    ).rows[0]!.id;
  }

  async function providerAccount(provider: string): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status)
         VALUES ($1, $2, $3, $4, 'approved') RETURNING id`,
        [orgId, `acct-${provider}-agt1`, `Acct ${provider}`, provider],
      )
    ).rows[0]!.id;
  }

  describe("ClaudeCodingAdapter model choice", () => {
    it("uses the agent model given by the caller, and prices/records usage with it", async () => {
      const { client, calls } = capturingClient();
      const adapter = new ClaudeCodingAdapter(pool, config(), { client, pricingTable: PRICING });
      await adapter.proposePatch(orgId, input, { model: MODEL_B });
      expect(calls.map((c) => c.model)).toEqual([MODEL_B]);
      expect((await usageModels()).at(-1)).toBe(MODEL_B);
      expect(await auditCount("coding.unknown_model_price")).toBe(0);
    });

    it("reads the agent model from the run when called with a run id", async () => {
      const runId = await runFor({ model: MODEL_B, providerAccountId: null });
      const { client, calls } = capturingClient();
      const adapter = new ClaudeCodingAdapter(pool, config(), { client, pricingTable: PRICING });
      await adapter.proposePatch(orgId, input, runId);
      expect(calls.map((c) => c.model)).toEqual([MODEL_B]);
    });

    it("falls back to CODING_DEFAULT_MODEL when the agent model is null", async () => {
      const { client, calls } = capturingClient();
      const adapter = new ClaudeCodingAdapter(pool, config({ ...MODELS, defaultModel: MODEL_B }), { client, pricingTable: PRICING });
      await adapter.proposePatch(orgId, input, { model: null });
      const runId = await runFor({ model: null, providerAccountId: null });
      await adapter.proposePatch(orgId, input, runId);
      expect(calls.map((c) => c.model)).toEqual([MODEL_B, MODEL_B]);
    });

    it("rejects a model outside the allowlist with model_not_allowed, before any key, budget or API call", async () => {
      const { client, calls } = capturingClient();
      const adapter = new ClaudeCodingAdapter(pool, config(), { client, pricingTable: PRICING });
      const before = (await usageModels()).length;
      const err = await adapter.proposePatch(orgId, input, { model: "claude-not-allowed-1" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ManagerError);
      expect((err as ManagerError).code).toBe("model_not_allowed");
      expect(calls).toHaveLength(0);
      expect((await usageModels()).length).toBe(before);
      expect(await auditCount("coding.model_not_allowed")).toBeGreaterThan(0);

      // Same for a stored agent model that was removed from the allowlist (no silent switch to the default).
      const runId = await runFor({ model: "claude-removed-model", providerAccountId: null });
      await expect(adapter.proposePatch(orgId, input, runId)).rejects.toMatchObject({ code: "model_not_allowed" });
      expect(calls).toHaveLength(0);
    });
  });

  describe("CodingAdapterResolver (provider account → adapter)", () => {
    function recordingAdapter(provider: "anthropic" | "google" = "anthropic"): {
      adapter: ProviderAdapter;
      seen: CodingProposeOptions[];
    } {
      const seen: CodingProposeOptions[] = [];
      return {
        seen,
        adapter: {
          metadata: buildAdapterMetadata({
            id: `fake-${provider}`,
            provider,
            capabilities: ["propose_patch"],
            auth: { kind: "org_api_key", secretSource: "secret_ref" },
            license: {
              provider,
              termsUrl: "UNVERIFIED",
              approvedBy: "UNVERIFIED",
              accountBinding: "org_api_key",
            },
          }),
          async proposePatch(_orgId: string, _input: CodingPatchInput, options?: CodingProposeOptions): Promise<CodingPatchProposal> {
            seen.push(options ?? {});
            return JSON.parse(proposalJson) as CodingPatchProposal;
          },
        },
      };
    }

    it("no provider account → default (anthropic) adapter, with the agent model passed on", async () => {
      const anthropic = recordingAdapter();
      const resolver = new CodingAdapterResolver(pool, { adapters: { anthropic: anthropic.adapter } });
      const runId = await runFor({ model: MODEL_B, providerAccountId: null });
      await resolver.proposePatch(orgId, input, runId);
      expect(anthropic.seen).toEqual([{ providerAccountId: null, model: MODEL_B, idempotencyKey: null }]);
    });

    it("anthropic account → ClaudeCodingAdapter path", async () => {
      const anthropic = recordingAdapter();
      const resolver = new CodingAdapterResolver(pool, { adapters: { anthropic: anthropic.adapter } });
      const acct = await providerAccount("anthropic");
      await resolver.proposePatch(orgId, input, { providerAccountId: acct, model: null, idempotencyKey: "k1" });
      expect(anthropic.seen).toEqual([{ providerAccountId: acct, model: null, idempotencyKey: "k1" }]);
    });

    it("google account → provider_adapter_unavailable; no adapter is called (fail closed until GEM-1)", async () => {
      const anthropic = recordingAdapter();
      const resolver = new CodingAdapterResolver(pool, { adapters: { anthropic: anthropic.adapter } });
      const acct = await providerAccount("google");
      const runId = await runFor({ model: null, providerAccountId: acct });
      const err = await resolver.proposePatch(orgId, input, runId).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ManagerError);
      expect((err as ManagerError).code).toBe("provider_adapter_unavailable");
      await expect(resolver.proposePatch(orgId, input, { providerAccountId: acct })).rejects.toMatchObject({
        code: "provider_adapter_unavailable",
      });
      expect(anthropic.seen).toHaveLength(0);
      expect(await auditCount("coding.provider_adapter_unavailable")).toBeGreaterThanOrEqual(2);
    });

    it("a registered google adapter would be used for a google account (GEM-1 seam)", async () => {
      const anthropic = recordingAdapter("anthropic");
      const google = recordingAdapter("google");
      const resolver = new CodingAdapterResolver(pool, { adapters: { anthropic: anthropic.adapter, google: google.adapter } });
      const acct = await providerAccount("google");
      await resolver.proposePatch(orgId, input, { providerAccountId: acct });
      expect(google.seen).toHaveLength(1);
      expect(anthropic.seen).toHaveLength(0);
    });

    it("end to end with ClaudeCodingAdapter: run with a non-allowlisted model fails with model_not_allowed", async () => {
      const { client, calls } = capturingClient();
      const resolver = new CodingAdapterResolver(pool, {
        adapters: { anthropic: new ClaudeCodingAdapter(pool, config(), { client, pricingTable: PRICING }) },
      });
      const runId = await runFor({ model: "claude-removed-model", providerAccountId: null });
      await expect(resolver.proposePatch(orgId, input, runId)).rejects.toMatchObject({ code: "model_not_allowed" });
      expect(calls).toHaveLength(0);
    });
  });

  describe("ClaudeManager model", () => {
    it("uses CLAUDE_MANAGER_MODEL from config", async () => {
      const plan = JSON.stringify({ summary: "Plan", steps: [{ title: "S1", detail: "D1" }], risks: [], suggestedAcceptance: [] });
      const { client, calls } = capturingClient(plan);
      const manager = new ClaudeManager(pool, config(), { client, pricingTable: PRICING });
      await manager.planTask(orgId, { title: "T", description: "D" });
      expect(calls.map((c) => c.model)).toEqual([MODEL_B]);
    });

    it("defaults to claude-opus-5-5 when no model config is given", async () => {
      const plan = JSON.stringify({ summary: "Plan", steps: [{ title: "S1", detail: "D1" }], risks: [], suggestedAcceptance: [] });
      const { client, calls } = capturingClient(plan);
      const manager = new ClaudeManager(pool, { ...config(), codingModels: undefined }, { client });
      await manager.planTask(orgId, { title: "T", description: "D" });
      expect(calls.map((c) => c.model)).toEqual(["claude-opus-5-5"]);
    });
  });

  describe("P2-05C: CodingAdapterResolver & ClaudeCodingAdapter use recorded agent config version", () => {
    const KEY_1_ENV = "AIDEV_SECRET_ANTHROPIC_P205C_1";
    const KEY_2_ENV = "AIDEV_SECRET_ANTHROPIC_P205C_2";
    const fakeKey1 = ["sk", "-ant-test-", "p205c-acct-1"].join("");
    const fakeKey2 = ["sk", "-ant-test-", "p205c-acct-2"].join("");

    async function insertAnthropicAccount(slug: string, envName: string, usageMode: "api" | "assisted" = "api"): Promise<string> {
      return (
        await pool.query<{ id: string }>(
          `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, usage_mode)
           VALUES ($1, $2, $3, 'anthropic', $4, 'approved', $5) RETURNING id`,
          [orgId, slug, `Acct ${slug}`, `env:${envName}`, usageMode],
        )
      ).rows[0]!.id;
    }

    async function setupClaimableAgent(initial: { model: string | null; providerAccountId: string | null }) {
      const projectId = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $3) RETURNING id",
          [orgId, `proj-p205c-${++seq}`, `Proj P2-05C ${seq}`],
        )
      ).rows[0]!.id;
      const workerId = (
        await pool.query<{ id: string }>(
          "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, $2, 'Worker P2-05C', 'mock', $3, true) RETURNING id",
          [orgId, `w-p205c-${seq}`, `/srv/workers/p205c-${seq}`],
        )
      ).rows[0]!.id;
      const agentId = (
        await pool.query<{ id: string }>(
          "INSERT INTO agents (org_id, slug, name, model, provider_account_id) VALUES ($1, $2, 'Agent P2-05C', $3, $4) RETURNING id",
          [orgId, `agent-p205c-${seq}`, initial.model, initial.providerAccountId],
        )
      ).rows[0]!.id;
      const queue = new RunQueue(pool);

      const enqueueAndClaim = async (num: number): Promise<string> => {
        const taskId = (
          await pool.query<{ id: string }>(
            "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, $3, 'P2-05C task', $4) RETURNING id",
            [orgId, projectId, num, agentId],
          )
        ).rows[0]!.id;
        const runId = (
          await pool.query<{ id: string }>(
            "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
            [orgId, taskId, workerId],
          )
        ).rows[0]!.id;
        const claimed = await queue.claim();
        expect(claimed?.id).toBe(runId);
        return runId;
      };

      return { agentId, projectId, workerId, enqueueAndClaim, queue };
    }

    it("uses the recorded version's model and provider_account_id in CodingAdapterResolver and ClaudeCodingAdapter after agent edits, and new runs use the new config", async () => {
      const acct1 = await insertAnthropicAccount("p205c-a1", KEY_1_ENV);
      const acct2 = await insertAnthropicAccount("p205c-a2", KEY_2_ENV);
      const { agentId, enqueueAndClaim } = await setupClaimableAgent({ model: MODEL_B, providerAccountId: acct1 });

      const run1Id = await enqueueAndClaim(1);

      // Edit agent AFTER claim: change both model and provider_account_id
      await pool.query(
        "UPDATE agents SET model = 'claude-opus-5-5', provider_account_id = $2, updated_at = now() WHERE id = $1",
        [agentId, acct2],
      );

      // 1. CodingAdapterResolver (runBinding) must still see v1: (acct1, MODEL_B)
      const seen: CodingProposeOptions[] = [];
      const resolver = new CodingAdapterResolver(pool, {
        adapters: {
          anthropic: {
            metadata: FAKE_METADATA,
            async proposePatch(_orgId, _input, options) {
              seen.push(options ?? {});
              return JSON.parse(proposalJson) as CodingPatchProposal;
            },
          },
        },
      });
      await resolver.proposePatch(orgId, input, run1Id);
      expect(seen).toEqual([{ providerAccountId: acct1, model: MODEL_B, idempotencyKey: null }]);

      // 2. ClaudeCodingAdapter (string runId branch) must still use v1: (acct1 -> fakeKey1, MODEL_B)
      const seenKeys: string[] = [];
      const { client, calls } = capturingClient();
      const claude = new ClaudeCodingAdapter(pool, config(), {
        clientFactory: (apiKey) => {
          seenKeys.push(apiKey);
          return client;
        },
        pricingTable: PRICING,
        secretResolverDeps: { env: { [KEY_1_ENV]: fakeKey1, [KEY_2_ENV]: fakeKey2 } },
      });
      await claude.proposePatch(orgId, input, run1Id);
      expect(calls.map((c) => c.model)).toEqual([MODEL_B]);
      expect(seenKeys).toEqual([fakeKey1]);
      const usage1 = await pool.query<{ provider_account_id: string | null; model: string }>(
        "SELECT provider_account_id, model FROM provider_usage WHERE org_id = $1 ORDER BY created_at DESC LIMIT 1",
        [orgId],
      );
      expect(usage1.rows[0]).toEqual({ provider_account_id: acct1, model: MODEL_B });

      // 3. New run claimed after agent edit uses v2: (acct2 -> fakeKey2, claude-opus-5-5)
      const run2Id = await enqueueAndClaim(2);
      await resolver.proposePatch(orgId, input, run2Id);
      expect(seen[1]).toEqual({ providerAccountId: acct2, model: "claude-opus-5-5", idempotencyKey: null });

      await claude.proposePatch(orgId, input, run2Id);
      expect(calls[1]!.model).toBe("claude-opus-5-5");
      expect(seenKeys[1]).toBe(fakeKey2);
    });

    it("preserves NULL model and NULL provider_account_id from recorded version even when agent is later bound (no COALESCE fallback)", async () => {
      const acct2 = await insertAnthropicAccount("p205c-null-a2", KEY_2_ENV);
      const { agentId, enqueueAndClaim } = await setupClaimableAgent({ model: null, providerAccountId: null });

      const runId = await enqueueAndClaim(1);

      // Edit agent AFTER claim to bind model + provider_account_id
      await pool.query(
        "UPDATE agents SET model = $2, provider_account_id = $3, updated_at = now() WHERE id = $1",
        [agentId, MODEL_B, acct2],
      );

      // 1. CodingAdapterResolver must receive (null, null)
      const seen: CodingProposeOptions[] = [];
      const resolver = new CodingAdapterResolver(pool, {
        adapters: {
          anthropic: {
            metadata: FAKE_METADATA,
            async proposePatch(_orgId, _input, options) {
              seen.push(options ?? {});
              return JSON.parse(proposalJson) as CodingPatchProposal;
            },
          },
        },
      });
      await resolver.proposePatch(orgId, input, runId);
      expect(seen).toEqual([{ providerAccountId: null, model: null, idempotencyKey: null }]);

      // 2. ClaudeCodingAdapter must use defaultModel (claude-opus-5-5) and default fakeKey (not fakeKey2 / acct2)
      const seenKeys: string[] = [];
      const { client, calls } = capturingClient();
      const claude = new ClaudeCodingAdapter(pool, config(), {
        clientFactory: (apiKey) => {
          seenKeys.push(apiKey);
          return client;
        },
        pricingTable: PRICING,
        secretResolverDeps: { env: { [KEY_2_ENV]: fakeKey2 } },
      });
      await claude.proposePatch(orgId, input, runId);
      expect(calls.map((c) => c.model)).toEqual(["claude-opus-5-5"]);
      expect(seenKeys).toEqual([fakeKey]);
      const usage = await pool.query<{ provider_account_id: string | null; model: string }>(
        "SELECT provider_account_id, model FROM provider_usage WHERE org_id = $1 ORDER BY created_at DESC LIMIT 1",
        [orgId],
      );
      expect(usage.rows[0]).toEqual({ provider_account_id: null, model: "claude-opus-5-5" });
    });

    it("falls back to reading the live agent row for legacy runs without agent_config_version_id", async () => {
      const acct1 = await insertAnthropicAccount("p205c-legacy-a1", KEY_1_ENV);
      const runId = await runFor({ model: MODEL_B, providerAccountId: acct1 });
      const ver = await pool.query<{ agent_config_version_id: string | null }>(
        "SELECT agent_config_version_id FROM agent_runs WHERE id = $1",
        [runId],
      );
      expect(ver.rows[0]!.agent_config_version_id).toBeNull();

      const seen: CodingProposeOptions[] = [];
      const resolver = new CodingAdapterResolver(pool, {
        adapters: {
          anthropic: {
            metadata: FAKE_METADATA,
            async proposePatch(_orgId, _input, options) {
              seen.push(options ?? {});
              return JSON.parse(proposalJson) as CodingPatchProposal;
            },
          },
        },
      });
      await resolver.proposePatch(orgId, input, runId);
      expect(seen).toEqual([{ providerAccountId: acct1, model: MODEL_B, idempotencyKey: null }]);

      const seenKeys: string[] = [];
      const { client, calls } = capturingClient();
      const claude = new ClaudeCodingAdapter(pool, config(), {
        clientFactory: (apiKey) => {
          seenKeys.push(apiKey);
          return client;
        },
        pricingTable: PRICING,
        secretResolverDeps: { env: { [KEY_1_ENV]: fakeKey1 } },
      });
      await claude.proposePatch(orgId, input, runId);
      expect(calls.map((c) => c.model)).toEqual([MODEL_B]);
      expect(seenKeys).toEqual([fakeKey1]);
    });

    it("still rejects immediately when the recorded provider account is switched to assisted after claim", async () => {
      const acct1 = await insertAnthropicAccount("p205c-assist-a1", KEY_1_ENV);
      const acct2 = await insertAnthropicAccount("p205c-assist-a2", KEY_2_ENV);
      const { agentId, enqueueAndClaim } = await setupClaimableAgent({ model: MODEL_B, providerAccountId: acct1 });

      const runId = await enqueueAndClaim(1);

      // Move agent to acct2 (still api), and switch recorded acct1 to assisted
      await pool.query("UPDATE agents SET provider_account_id = $2, updated_at = now() WHERE id = $1", [agentId, acct2]);
      await pool.query("UPDATE provider_accounts SET usage_mode = 'assisted' WHERE id = $1", [acct1]);

      const { client, calls } = capturingClient();
      const claudeNoFallback = new ClaudeCodingAdapter(
        pool,
        {
          ...testConfig({
            claudeManager: { enabled: true, apiKey: null, monthlyBudgetUsd: 100 },
            defaultBudgetOrg: "org-test-a",
          }),
          codingModels: MODELS,
        },
        {
          clientFactory: () => client,
          pricingTable: PRICING,
          secretResolverDeps: { env: { [KEY_1_ENV]: fakeKey1, [KEY_2_ENV]: fakeKey2 } },
        },
      );
      const resolver = new CodingAdapterResolver(pool, { adapters: { anthropic: claudeNoFallback } });

      await expect(resolver.proposePatch(orgId, input, runId)).rejects.toMatchObject({
        code: "provider_usage_mode_assisted",
      });
      await expect(claudeNoFallback.proposePatch(orgId, input, runId)).rejects.toMatchObject({
        code: "provider_key_unavailable",
      });
      expect(calls).toHaveLength(0);
    });
  });
});
