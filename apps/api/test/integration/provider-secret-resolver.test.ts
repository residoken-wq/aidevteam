import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { createPool, migrateUp, seed, setOrgBudget, type Pool } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeClientInterface } from "../../src/manager/claude-client";
import { ClaudeManager } from "../../src/manager/claude-manager";
import { ClaudeCodingAdapter } from "../../src/providers/claude-coding-adapter";
import {
  readAnthropicSecretRef,
  resolveCodingProviderKey,
  resolveProviderAccountSecret,
} from "../../src/providers/provider-secret-resolver";
import { CodingRunner } from "../../src/runs/coding-runner";
import { testConfig } from "../helpers";

const fakeTestKey = (suffix: string) => ["sk", "-ant-test-fake-", suffix].join("");

const baseInput = {
  taskTitle: "Refactor utils",
  taskDescription: "Update helper functions in utils.ts",
  files: [
    {
      path: "src/utils.ts",
      content: "export function greet(name: string) { return 'Hello ' + name; }",
    },
  ],
};

const validProposalJson = JSON.stringify({
  summary: "Refactored greet",
  patch: [
    "--- a/src/utils.ts",
    "+++ b/src/utils.ts",
    "@@ -1,1 +1,1 @@",
    "-export function greet(name: string) { return 'Hello ' + name; }",
    "+export function greet(name: string) { return `Hello ${name}`; }",
  ].join("\n"),
  touchedPaths: ["src/utils.ts"],
  notes: [],
});

function makeFakeClient(): ClaudeClientInterface {
  return {
    async createMessage() {
      return {
        id: "msg_resolver_test",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: validProposalJson }],
        stop_reason: "end_turn",
        usage: { input_tokens: 100, output_tokens: 50 },
      };
    },
  };
}

describe("Provider secret_ref resolver & org isolation (MO-06: T05)", { timeout: 60_000 }, () => {
  let pool: Pool;
  let orgAId: string;
  let orgBId: string;
  const allowlistedUserId = 900000301;
  const defaultFakeKey = fakeTestKey("default-0000");

  beforeAll(async () => {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
      throw new Error("TEST_DATABASE_URL with a *_test database is required");
    }
    pool = createPool(url, { max: 15 });
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01') ON CONFLICT DO NOTHING",
      [allowlistedUserId],
    );
  });

  beforeEach(async () => {
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_enforce_mutation ON provider_usage");
    await pool.query("DROP TRIGGER IF EXISTS provider_usage_no_truncate ON provider_usage");
    await pool.query("TRUNCATE TABLE provider_usage");
    await pool.query(`
      CREATE TRIGGER provider_usage_no_truncate BEFORE TRUNCATE ON provider_usage
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
      CREATE TRIGGER provider_usage_enforce_mutation BEFORE UPDATE OR DELETE ON provider_usage
        FOR EACH ROW EXECUTE FUNCTION provider_usage_enforce_mutation();
    `);
    await pool.query("DROP TRIGGER IF EXISTS audit_events_no_truncate ON audit_events");
    await pool.query("TRUNCATE TABLE audit_events");
    await pool.query(`
      CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
    `);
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

  it("uses account secret_ref for same-org approved anthropic account and records provider_account_id", async () => {
    const orgBKey = fakeTestKey("orgb-0001");
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });
    const acctB = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-env', 'Acct B', 'anthropic', 'env:AIDEV_SECRET_ANTHROPIC_ORG_B', 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const usedKeys: string[] = [];
    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        secretResolverDeps: {
          env: { AIDEV_SECRET_ANTHROPIC_ORG_B: orgBKey },
        },
        clientFactory: (apiKey) => {
          usedKeys.push(apiKey);
          return makeFakeClient();
        },
      },
    );

    const proposal = await adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctB });
    expect(proposal.summary).toBe("Refactored greet");
    expect(usedKeys).toEqual([orgBKey]);

    const usageRows = await pool.query<{ provider_account_id: string | null }>(
      "SELECT provider_account_id FROM provider_usage WHERE org_id = $1",
      [orgBId],
    );
    expect(usageRows.rows).toEqual([{ provider_account_id: acctB }]);
  });

  it("resolves file:/run/secrets/anthropic-<name> without caching when rotated", async () => {
    const k1 = fakeTestKey("file-0001");
    const k2 = fakeTestKey("file-0002");
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });
    const acctB = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-file', 'Acct B File', 'anthropic', 'file:/run/secrets/anthropic-org-b', 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    let currentFileSecret = `${k1}\n`;
    const usedKeys: string[] = [];
    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        secretResolverDeps: {
          readFile: (p) => {
            expect(p).toBe("/run/secrets/anthropic-org-b");
            return currentFileSecret;
          },
        },
        clientFactory: (apiKey) => {
          usedKeys.push(apiKey);
          return makeFakeClient();
        },
      },
    );

    await adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctB });
    currentFileSecret = `${k2}\n`;
    await adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctB });
    expect(usedKeys).toEqual([k1, k2]);
  });

  it("fails closed when org A's account is passed on an org B run (cross-org isolation)", async () => {
    const orgAKey = fakeTestKey("orga-0001");
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });
    const acctA = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-a-only', 'Acct A', 'anthropic', 'env:AIDEV_SECRET_ANTHROPIC_ORG_A', 'approved')
         RETURNING id`,
        [orgAId],
      )
    ).rows[0]!.id;

    let clientCalled = false;
    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        secretResolverDeps: { env: { AIDEV_SECRET_ANTHROPIC_ORG_A: orgAKey } },
        clientFactory: () => {
          clientCalled = true;
          return makeFakeClient();
        },
      },
    );

    await expect(
      adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctA }),
    ).rejects.toThrowError(expect.objectContaining({ code: "provider_key_unavailable" }));

    expect(clientCalled).toBe(false);
    const usageCount = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_usage");
    expect(usageCount.rows[0]?.n).toBe(0);
  });

  it("rejects refs outside anthropic allowlist in resolver even if env/file exists", async () => {
    const acct = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-generic', 'Generic Secret', 'anthropic', 'env:AIDEV_SECRET_NOT_ANTHROPIC', 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const res = await resolveProviderAccountSecret(pool, orgBId, acct, {
      env: { AIDEV_SECRET_NOT_ANTHROPIC: fakeTestKey("generic") },
    });
    expect(res).toEqual({
      ok: false,
      code: "provider_key_unavailable",
      reason: "secret_ref_disallowed",
    });
  });

  it("returns secret_missing when secret_ref IS NULL and fails closed for non-default org (MO-06b)", async () => {
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });

    const nullAcctB = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-null', 'Null Ref B', 'anthropic', NULL, 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const res = await resolveProviderAccountSecret(pool, orgBId, nullAcctB);
    expect(res).toEqual({
      ok: false,
      code: "provider_key_unavailable",
      reason: "secret_missing",
    });

    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        clientFactory: () => {
          throw new Error("must not construct client");
        },
      },
    );
    await expect(
      adapter.proposePatch(orgBId, baseInput, { providerAccountId: nullAcctB }),
    ).rejects.toThrowError(expect.objectContaining({ code: "provider_key_unavailable" }));
  });

  it("never falls back for non-default org when account key is missing, unapproved, archived, or agent has no account", async () => {
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });

    const missingEnvAcct = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-missing', 'Missing Env', 'anthropic', 'env:AIDEV_SECRET_ANTHROPIC_MISSING_B', 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const unverifiedAcct = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-unverified', 'Unverified', 'anthropic', 'env:AIDEV_SECRET_ANTHROPIC_UNVERIFIED_B', 'unverified')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const archivedAcct = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status, archived_at)
         VALUES ($1, 'acct-b-archived', 'Archived', 'anthropic', 'env:AIDEV_SECRET_ANTHROPIC_ARCHIVED_B', 'approved', now())
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    const openaiAcct = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-openai', 'OpenAI', 'openai', 'env:AIDEV_SECRET_ANTHROPIC_OPENAI_B', 'approved')
         RETURNING id`,
        [orgBId],
      )
    ).rows[0]!.id;

    let clientCalled = false;
    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        secretResolverDeps: {
          env: {
            AIDEV_SECRET_ANTHROPIC_UNVERIFIED_B: fakeTestKey("unverified"),
            AIDEV_SECRET_ANTHROPIC_ARCHIVED_B: fakeTestKey("archived"),
            AIDEV_SECRET_ANTHROPIC_OPENAI_B: fakeTestKey("openai"),
          },
        },
        clientFactory: () => {
          clientCalled = true;
          return makeFakeClient();
        },
      },
    );

    for (const acctId of [missingEnvAcct, unverifiedAcct, archivedAcct, openaiAcct, null]) {
      await expect(
        adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctId }),
      ).rejects.toThrowError(expect.objectContaining({ code: "provider_key_unavailable" }));
    }

    expect(clientCalled).toBe(false);
    const usageCount = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM provider_usage");
    expect(usageCount.rows[0]?.n).toBe(0);
    const fallbackAudits = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'provider.key_fallback_used'",
    );
    expect(fallbackAudits.rows[0]?.n).toBe(0);
  });

  it("allows default org fallback with audit key_source=default_fallback without leaking key or secret path", async () => {
    const secretFilePath = "/run/secrets/anthropic-default-missing";
    const acctA = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-a-missing', 'Acct A Missing', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgAId, `file:${secretFilePath}`],
      )
    ).rows[0]!.id;

    let capturedLog = "";
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => {
      capturedLog += String(c);
      return true;
    }) as never);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(((c: unknown) => {
      capturedLog += String(c);
      return true;
    }) as never);

    const usedKeys: string[] = [];
    try {
      const adapter = new ClaudeCodingAdapter(
        pool,
        testConfig({
          claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
          defaultBudgetOrg: "org-test-a",
        }),
        {
          secretResolverDeps: {
            readFile: () => {
              throw new Error(`ENOENT: ${secretFilePath}`);
            },
          },
          clientFactory: (apiKey) => {
            usedKeys.push(apiKey);
            return makeFakeClient();
          },
        },
      );

      const proposal = await adapter.proposePatch(orgAId, baseInput, { providerAccountId: acctA });
      expect(proposal.summary).toBe("Refactored greet");
    } finally {
      outSpy.mockRestore();
      errSpy.mockRestore();
    }

    expect(usedKeys).toEqual([defaultFakeKey]);

    const usageRows = await pool.query<{ provider_account_id: string | null }>(
      "SELECT provider_account_id FROM provider_usage WHERE org_id = $1",
      [orgAId],
    );
    // Fallback cost is charged to default key / org budget, not the unavailable account
    expect(usageRows.rows).toEqual([{ provider_account_id: null }]);

    const audits = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
      "SELECT action, metadata FROM audit_events WHERE action = 'provider.key_fallback_used'",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]!.metadata).toMatchObject({ key_source: "default_fallback" });

    // No secret value or secret path leaked anywhere
    const allAuditsStr = JSON.stringify((await pool.query("SELECT * FROM audit_events")).rows);
    const allUsageStr = JSON.stringify((await pool.query("SELECT * FROM provider_usage")).rows);
    for (const sensitive of [defaultFakeKey, secretFilePath, "anthropic-default-missing"]) {
      expect(allAuditsStr).not.toContain(sensitive);
      expect(allUsageStr).not.toContain(sensitive);
      expect(capturedLog).not.toContain(sensitive);
    }
  });

  it("ClaudeManager restricts default key to default org only (fail closed for other orgs)", async () => {
    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });

    let clientCalled = false;
    const fakeClient: ClaudeClientInterface = {
      async createMessage() {
        clientCalled = true;
        return {
          id: "msg_mgr",
          model: "claude-opus-5-5",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                summary: "Plan",
                steps: [{ title: "S", detail: "D" }],
                risks: [],
                suggestedAcceptance: [],
              }),
            },
          ],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 10 },
        };
      },
    };

    const manager = new ClaudeManager(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      { client: fakeClient },
    );

    await expect(manager.planTask(orgBId, { title: "Org B task" })).rejects.toThrowError(
      expect.objectContaining({ code: "provider_key_unavailable" }),
    );
    expect(clientCalled).toBe(false);

    const noDefaultManager = new ClaudeManager(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: null,
      }),
      { client: fakeClient },
    );
    await expect(noDefaultManager.planTask(orgAId, { title: "Org A without defaultBudgetOrg" })).rejects.toThrowError(
      expect.objectContaining({ code: "provider_key_unavailable" }),
    );
    expect(clientCalled).toBe(false);
  });

  it("CodingRunner marks run FAILED with adapter_provider_key_unavailable when non-default org has no valid key", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mo06-coding-"));
    try {
      const repoRoot = path.join(tmp, "repos");
      const worktreeRoot = path.join(tmp, "worktrees");
      fs.mkdirSync(repoRoot, { recursive: true });
      fs.mkdirSync(worktreeRoot, { recursive: true });

      const contract: TaskContract = {
        version: 1,
        objective: "Test key failure",
        acceptanceCriteria: [{ id: "AC-1", text: "Fail closed" }],
        allowedPaths: ["src/**"],
        forbiddenPaths: [],
        testCommands: [],
        outOfScope: [],
        notes: null,
      };

      const projId = (
        await pool.query<{ id: string }>(
          "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-mo06', 'Proj MO06') RETURNING id",
          [orgBId],
        )
      ).rows[0]!.id;
      const workerId = (
        await pool.query<{ id: string }>(
          "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-mo06', 'Worker MO06', 'mock', '/srv/workers/mo06', true) RETURNING id",
          [orgBId],
        )
      ).rows[0]!.id;
      const userId = (await pool.query<{ id: string }>("SELECT id FROM users ORDER BY created_at LIMIT 1")).rows[0]!.id;
      const taskId = (
        await pool.query<{ id: string }>(
          `INSERT INTO tasks (org_id, project_id, number, title, description, contract, contract_approved_at, contract_approved_by, contract_approved_sha256)
           VALUES ($1, $2, 1, 'MO06 task', 'Desc', $3, now(), $4, $5) RETURNING id`,
          [orgBId, projId, JSON.stringify(contract), userId, canonicalContractSha256(contract)],
        )
      ).rows[0]!.id;
      const runId = (
        await pool.query<{ id: string }>(
          "INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id",
          [orgBId, taskId, workerId],
        )
      ).rows[0]!.id;

      // Create minimal git repo at <repoRoot>/org-test-b/proj-mo06
      const repoPath = path.join(repoRoot, "org-test-b", "proj-mo06");
      fs.mkdirSync(path.join(repoPath, "src"), { recursive: true });
      const { execFileSync } = await import("node:child_process");
      const git = (args: string[]) => execFileSync("git", args, { cwd: repoPath, encoding: "utf8" });
      git(["init", "-b", "main"]);
      git(["config", "user.name", "Test"]);
      git(["config", "user.email", "test@example.com"]);
      fs.writeFileSync(path.join(repoPath, "src", "utils.ts"), "export const x = 1;\n");
      git(["add", "."]);
      git(["commit", "-m", "init"]);

      const adapter = new ClaudeCodingAdapter(
        pool,
        testConfig({
          claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
          defaultBudgetOrg: "org-test-a",
        }),
        {
          clientFactory: () => {
            throw new Error("must not construct client");
          },
        },
      );
      const runner = new CodingRunner(pool, adapter, {
        repoRoot,
        worktreeRoot,
        baseRef: "main",
      });

      const out = await runner.run({ runId, attempt: 1 });
      expect(out).toEqual({
        status: "FAILED",
        summary: "adapter_provider_key_unavailable",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("never leaks fake key values or full env:/file: refs in logger or audit_events across error branches (T05)", async () => {
    const orgBKey = fakeTestKey("t05-orgb-0001");
    const disallowedKey = fakeTestKey("t05-disallowed-0002");
    const orgBEnvRef = "env:AIDEV_SECRET_ANTHROPIC_ORG_B_T05";
    const disallowedEnvRef = "env:AIDEV_SECRET_OUTSIDE_ALLOWLIST_T05";
    const disallowedFileRef = "file:/run/secrets/other-t05-fake";
    const arbitraryFileRef = "file:/etc/shadow-t05-fake";
    const missingFileB = "/run/secrets/anthropic-missing-t05-b";
    const missingFileA = "/run/secrets/anthropic-missing-t05-a";
    const missingFileBRef = `file:${missingFileB}`;
    const missingFileARef = `file:${missingFileA}`;

    await setOrgBudget(pool, {
      orgSlug: "org-test-b",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: allowlistedUserId,
    });

    const acctB = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-b-t05', 'Acct B T05', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgBId, orgBEnvRef],
      )
    ).rows[0]!.id;

    const acctDisallowedEnv = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-bad-env-t05', 'Bad Env T05', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgAId, disallowedEnvRef],
      )
    ).rows[0]!.id;

    const acctDisallowedFile = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-bad-file-t05', 'Bad File T05', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgBId, disallowedFileRef],
      )
    ).rows[0]!.id;

    const acctMissingFileB = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-missing-file-b-t05', 'Missing File B', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgBId, missingFileBRef],
      )
    ).rows[0]!.id;

    const acctMissingFileA = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, license_status)
         VALUES ($1, 'acct-missing-file-a-t05', 'Missing File A', 'anthropic', $2, 'approved')
         RETURNING id`,
        [orgAId, missingFileARef],
      )
    ).rows[0]!.id;

    let capturedLog = "";
    const appendLog = (...args: unknown[]) => {
      capturedLog += `${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`;
    };
    const logSpies = [
      vi.spyOn(Logger.prototype, "log").mockImplementation(appendLog as never),
      vi.spyOn(Logger.prototype, "warn").mockImplementation(appendLog as never),
      vi.spyOn(Logger.prototype, "error").mockImplementation(appendLog as never),
      vi.spyOn(Logger.prototype, "debug").mockImplementation(appendLog as never),
      vi.spyOn(Logger.prototype, "verbose").mockImplementation(appendLog as never),
      vi.spyOn(process.stdout, "write").mockImplementation(((c: unknown) => {
        capturedLog += String(c);
        return true;
      }) as never),
      vi.spyOn(process.stderr, "write").mockImplementation(((c: unknown) => {
        capturedLog += String(c);
        return true;
      }) as never),
    ];

    const deps = {
      env: {
        AIDEV_SECRET_ANTHROPIC_ORG_B_T05: orgBKey,
        AIDEV_SECRET_OUTSIDE_ALLOWLIST_T05: disallowedKey,
      },
      readFile: (p: string) => {
        throw new Error(`ENOENT: no such file ${p}`);
      },
    };

    const adapter = new ClaudeCodingAdapter(
      pool,
      testConfig({
        claudeManager: { enabled: true, apiKey: defaultFakeKey, monthlyBudgetUsd: 100 },
        defaultBudgetOrg: "org-test-a",
      }),
      {
        secretResolverDeps: deps,
        clientFactory: () => makeFakeClient(),
      },
    );

    const errorMessages: string[] = [];
    try {
      // 1. Org B account passed on an Org A run
      const rCrossOrg = await resolveProviderAccountSecret(pool, orgAId, acctB, deps);
      expect(rCrossOrg).toEqual({
        ok: false,
        code: "provider_key_unavailable",
        reason: "account_not_found",
      });
      await adapter.proposePatch(orgAId, baseInput, { providerAccountId: acctB });
      await expect(
        resolveCodingProviderKey(
          pool,
          { orgId: orgAId, providerAccountId: acctB, defaultApiKey: null, defaultBudgetOrg: null },
          deps,
        ),
      ).rejects.toThrowError().catch((e) => errorMessages.push(String(e)));

      // 2. Refs outside allowlist (disallowed env + disallowed file)
      const rBadEnv = await resolveProviderAccountSecret(pool, orgAId, acctDisallowedEnv, deps);
      expect(rBadEnv).toEqual({
        ok: false,
        code: "provider_key_unavailable",
        reason: "secret_ref_disallowed",
      });
      await adapter.proposePatch(orgAId, baseInput, { providerAccountId: acctDisallowedEnv });

      const rBadFile = await resolveProviderAccountSecret(pool, orgBId, acctDisallowedFile, deps);
      expect(rBadFile).toEqual({
        ok: false,
        code: "provider_key_unavailable",
        reason: "secret_ref_disallowed",
      });
      expect(readAnthropicSecretRef(arbitraryFileRef, deps)).toBeNull();
      try {
        await adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctDisallowedFile });
      } catch (e) {
        errorMessages.push(e instanceof Error ? e.message : String(e));
      }

      // 3. Missing file on both non-default org B and default org A (fallback audit)
      const rMissingB = await resolveProviderAccountSecret(pool, orgBId, acctMissingFileB, deps);
      expect(rMissingB).toEqual({
        ok: false,
        code: "provider_key_unavailable",
        reason: "secret_missing",
      });
      try {
        await adapter.proposePatch(orgBId, baseInput, { providerAccountId: acctMissingFileB });
      } catch (e) {
        errorMessages.push(e instanceof Error ? e.message : String(e));
      }
      await adapter.proposePatch(orgAId, baseInput, { providerAccountId: acctMissingFileA });
    } finally {
      for (const spy of logSpies) spy.mockRestore();
    }

    const auditsStr = JSON.stringify((await pool.query("SELECT * FROM audit_events")).rows);
    const errorsStr = errorMessages.join("\n");

    const sensitiveStrings = [
      defaultFakeKey,
      orgBKey,
      disallowedKey,
      orgBEnvRef,
      disallowedEnvRef,
      disallowedFileRef,
      arbitraryFileRef,
      missingFileBRef,
      missingFileARef,
      missingFileB,
      missingFileA,
      "/etc/shadow-t05-fake",
    ];

    for (const sensitive of sensitiveStrings) {
      expect(capturedLog).not.toContain(sensitive);
      expect(auditsStr).not.toContain(sensitive);
      expect(errorsStr).not.toContain(sensitive);
    }
  });
});
