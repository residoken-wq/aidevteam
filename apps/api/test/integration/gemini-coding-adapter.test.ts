import { createPool, migrateUp, seed, type Pool } from "@aidevteam/db";
import type { CodingPatchInput, CodingPatchProposal } from "@aidevteam/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ManagerError } from "../../src/manager/errors";
import { DEFAULT_PRICING_TABLE, type PricingTable } from "../../src/manager/pricing";
import type { GeminiModelConfig } from "../../src/model-config";
import {
  buildCodingAdapterRegistry,
  CodingAdapterResolver,
} from "../../src/providers/coding-adapter-resolver";
import { buildAdapterMetadata, type ProviderAdapter } from "../../src/providers/provider-adapter";
import type { GeminiClientInterface, GeminiGenerateRequest } from "../../src/providers/gemini-client";
import { GeminiCodingAdapter, type GeminiBudgetFns } from "../../src/providers/gemini-coding-adapter";

/**
 * GEM-1 against a real database: resolver routing for `google` accounts, audit rows without the key, and the
 * real budget path. Fake data only (org-test-a from the test seed, fake key assembled at runtime, fake model).
 */
const MODEL = "gemini-test-model";
const PRICING: PricingTable = {
  ...DEFAULT_PRICING_TABLE,
  [MODEL]: { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0.1, cacheWritePer1M: 1 },
};
const MODELS: GeminiModelConfig = { provider: "google", allowlist: [MODEL] };
const fakeKey = ["AIza", "Sy", "GEM1INTG", "0000000000000000000000"].join("");

const input: CodingPatchInput = {
  taskTitle: "Refactor utils",
  taskDescription: "Update helper",
  files: [{ path: "src/utils.ts", content: "export const x = 1;\n" }],
};
const proposal: CodingPatchProposal = {
  summary: "Bump x",
  patch: ["--- a/src/utils.ts", "+++ b/src/utils.ts", "@@ -1,1 +1,1 @@", "-export const x = 1;", "+export const x = 2;"].join("\n"),
  touchedPaths: ["src/utils.ts"],
  notes: [],
};

function capturingClient(): { client: GeminiClientInterface; calls: GeminiGenerateRequest[] } {
  const calls: GeminiGenerateRequest[] = [];
  return {
    calls,
    client: {
      async generateContent(req) {
        calls.push(req);
        return {
          text: JSON.stringify(proposal),
          responseId: `resp_${calls.length}`,
          finishReason: "STOP",
          usage: { promptTokenCount: 100, candidatesTokenCount: 50 },
        };
      },
    },
  };
}

describe("GEM-1 GeminiCodingAdapter (database)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgId: string;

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
    await pool.query("DELETE FROM agent_runs");
    await pool.query("DELETE FROM tasks");
    await pool.query("ALTER TABLE agent_config_versions DISABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agent_config_versions");
    await pool.query("ALTER TABLE agent_config_versions ENABLE TRIGGER agent_config_versions_no_update_delete");
    await pool.query("DELETE FROM agents");
    await pool.query("DELETE FROM provider_accounts");
    await pool.query("DELETE FROM org_budgets");
  });

  afterAll(async () => {
    await pool.end();
  });

  let seq = 0;
  async function googleAccount(): Promise<string> {
    seq += 1;
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, license_status)
         VALUES ($1, $2, 'Acct google', 'google', 'approved') RETURNING id`,
        [orgId, `acct-google-gem1-${seq}`],
      )
    ).rows[0]!.id;
  }

  async function runFor(agent: { model: string | null; providerAccountId: string | null }): Promise<string> {
    seq += 1;
    const projectId = (
      await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $3) RETURNING id", [
        orgId,
        `proj-gem1-${seq}-${Date.now()}`,
        `Proj GEM1 ${seq} ${Date.now()}`,
      ])
    ).rows[0]!.id;
    const workerId = (
      await pool.query<{ id: string }>(
        "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'w-gem1-' || substr(md5(random()::text), 1, 8), 'Worker GEM1', 'mock', '/srv/workers/gem1-' || substr(md5(random()::text), 1, 8), true) RETURNING id",
        [orgId],
      )
    ).rows[0]!.id;
    const agentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO agents (org_id, slug, name, model, provider_account_id) VALUES ($1, 'agent-gem1-' || substr(md5(random()::text), 1, 8), 'Agent GEM1', $2, $3) RETURNING id",
        [orgId, agent.model, agent.providerAccountId],
      )
    ).rows[0]!.id;
    const taskId = (
      await pool.query<{ id: string }>(
        "INSERT INTO tasks (org_id, project_id, number, title, agent_id) VALUES ($1, $2, 1, 'GEM1 task', $3) RETURNING id",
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

  async function auditDump(): Promise<string> {
    const r = await pool.query<{ action: string; metadata: unknown }>(
      "SELECT action, metadata FROM audit_events WHERE org_id = $1",
      [orgId],
    );
    return JSON.stringify(r.rows);
  }

  const fakeBudget = (): GeminiBudgetFns => ({
    reserve: vi.fn(async () => ({ budgetExceeded: false, usageId: "00000000-0000-4000-8000-00000000c0de" })),
    complete: vi.fn(async () => {}),
    fail: vi.fn(async () => {}),
  });

  const anthropicNeverCalled: ProviderAdapter = {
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
    async proposePatch() {
      throw new Error("anthropic adapter must not be called for a google account");
    },
  };

  it("resolver with a registered Gemini adapter: a run whose agent is bound to a google account reaches it", async () => {
    const { client, calls } = capturingClient();
    const resolveKey = vi.fn(async () => fakeKey);
    const gemini = new GeminiCodingAdapter(pool, {
      resolveKey,
      monthlyBudgetUsd: 10,
      models: MODELS,
      pricingTable: PRICING,
      client,
      budget: fakeBudget(),
    });
    const resolver = new CodingAdapterResolver(pool, {
      adapters: buildCodingAdapterRegistry({ anthropic: anthropicNeverCalled, gemini }),
    });
    const acct = await googleAccount();
    const runId = await runFor({ model: MODEL, providerAccountId: acct });

    await expect(resolver.proposePatch(orgId, input, runId)).resolves.toEqual(proposal);
    expect(calls.map((c) => c.model)).toEqual([MODEL]);
    expect(resolveKey).toHaveBeenCalledWith(orgId, acct);
    const audits = await auditDump();
    expect(audits).toContain("coding.patch_proposed");
    expect(audits).not.toContain(fakeKey);
  });

  it("default registry (no Gemini adapter): a google account still fails with provider_adapter_unavailable", async () => {
    const resolver = new CodingAdapterResolver(pool, {
      adapters: buildCodingAdapterRegistry({ anthropic: anthropicNeverCalled }),
    });
    const acct = await googleAccount();
    const runId = await runFor({ model: MODEL, providerAccountId: acct });
    const err = await resolver.proposePatch(orgId, input, runId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManagerError);
    expect((err as ManagerError).code).toBe("provider_adapter_unavailable");
  });

  it("missing key → provider_key_unavailable; audit row has no key; no usage row", async () => {
    const { client, calls } = capturingClient();
    const gemini = new GeminiCodingAdapter(pool, {
      resolveKey: async () => {
        throw new Error(`cannot decrypt ${fakeKey}`);
      },
      monthlyBudgetUsd: 10,
      models: MODELS,
      pricingTable: PRICING,
      client,
    });
    const acct = await googleAccount();
    const before = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_usage")).rows[0]!.n;
    await expect(gemini.proposePatch(orgId, input, { providerAccountId: acct, model: MODEL })).rejects.toMatchObject({
      code: "provider_key_unavailable",
    });
    expect(calls).toHaveLength(0);
    const audits = await auditDump();
    expect(audits).toContain("coding.provider_key_unavailable");
    expect(audits).not.toContain(fakeKey);
    const after = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_usage")).rows[0]!.n;
    expect(after).toBe(before);
  });

  it("real budget: no org budget for google → budget_exceeded before any call (no DEFAULT_BUDGET_ORG fallback)", async () => {
    const { client, calls } = capturingClient();
    const gemini = new GeminiCodingAdapter(pool, {
      resolveKey: async () => fakeKey,
      monthlyBudgetUsd: 10,
      models: MODELS,
      pricingTable: PRICING,
      client,
    });
    const acct = await googleAccount();
    await expect(gemini.proposePatch(orgId, input, { providerAccountId: acct, model: MODEL })).rejects.toMatchObject({
      code: "budget_exceeded",
    });
    expect(calls).toHaveLength(0);
  });

  it("real budget with an org budget for google: GEM-2 migration lets provider_usage record the google row", async () => {
    await pool.query(
      "INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros, timezone) VALUES ($1, 'google', 5000000, 'Asia/Ho_Chi_Minh')",
      [orgId],
    );
    const { client, calls } = capturingClient();
    const gemini = new GeminiCodingAdapter(pool, {
      resolveKey: async () => fakeKey,
      monthlyBudgetUsd: 10,
      models: MODELS,
      pricingTable: PRICING,
      client,
    });
    const acct = await googleAccount();
    await expect(gemini.proposePatch(orgId, input, { providerAccountId: acct, model: MODEL })).resolves.toEqual(proposal);
    expect(calls).toHaveLength(1);
    const usage = await pool.query<{ provider: string; status: string }>(
      "SELECT provider, status FROM provider_usage WHERE provider_account_id = $1",
      [acct],
    );
    expect(usage.rows).toEqual([{ provider: "google", status: "completed" }]);
    expect(JSON.stringify(usage.rows)).not.toContain(fakeKey);
  });
});
