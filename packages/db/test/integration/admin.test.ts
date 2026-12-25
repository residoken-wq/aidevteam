import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clearProviderAccountSecretRef,
  createOrg,
  grantPlatformAdmin,
  grantRole,
  linkProjectRepo,
  listBindings,
  listOrgBudgets,
  listPlatformAdmins,
  listProjectRepos,
  revokePlatformAdmin,
  revokeRole,
  setOrgBudget,
  setOrgTimezone,
  setProviderAccountSecretRef,
  setProviderAccountUsageMode,
  showOrgTimezone,
  unlinkProjectRepo,
} from "../../src/admin";
import { addToAllowlist } from "../../src/allowlist";
import { migrateUp } from "../../src/migrate";
import { resetSchema, testPool } from "./helpers";

let pool: Pool;
beforeAll(async () => {
  pool = testPool();
  await resetSchema(pool);
  await migrateUp(pool);
  await createOrg(pool, "org-admin-test", "Org Admin Test");
  await addToAllowlist(pool, 900000020, "fake");
});
afterAll(() => pool?.end());

describe("operator administration", () => {
  it("grants a known role once, audited", async () => {
    expect(await grantRole(pool, 900000020, "org-admin-test", "maintainer")).toBe(true);
    expect(await grantRole(pool, 900000020, "org-admin-test", "maintainer")).toBe(false);
    expect(await listBindings(pool, "org-admin-test")).toEqual([{ githubUserId: 900000020, githubLogin: null, role: "maintainer" }]);
    const a = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'admin.role_granted'");
    expect(a.rows[0].n).toBe(1);
  });

  it("rejects unknown roles, unknown orgs and users not on the allowlist", async () => {
    await expect(grantRole(pool, 900000020, "org-admin-test", "superuser")).rejects.toThrow(/unknown role/);
    await expect(grantRole(pool, 900000020, "no-such-org", "viewer")).rejects.toThrow(/org not found/);
    await expect(grantRole(pool, 900000021, "org-admin-test", "viewer")).rejects.toThrow(/allowlist/);
  });

  it("revokes and audits", async () => {
    expect(await revokeRole(pool, 900000020, "org-admin-test", "maintainer")).toBe(true);
    expect(await revokeRole(pool, 900000020, "org-admin-test", "maintainer")).toBe(false);
    expect(await listBindings(pool, "org-admin-test")).toEqual([]);
    const a = await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'admin.role_revoked'");
    expect(a.rows[0].n).toBe(1);
  });

  it("validates org slugs", async () => {
    await expect(createOrg(pool, "Bad Slug", "x")).rejects.toThrow(/slug/);
  });
});

describe("platform administrators (P2-03)", () => {
  it("grants once to an allowlisted user, audited, and revokes", async () => {
    expect(await grantPlatformAdmin(pool, 900000020, "ops on-call")).toBe(true);
    expect(await grantPlatformAdmin(pool, 900000020)).toBe(false);
    expect(await listPlatformAdmins(pool)).toEqual([{ githubUserId: 900000020, note: "ops on-call" }]);
    expect(await revokePlatformAdmin(pool, 900000020)).toBe(true);
    expect(await revokePlatformAdmin(pool, 900000020)).toBe(false);
    expect(await listPlatformAdmins(pool)).toEqual([]);
    const a = await pool.query("SELECT action FROM audit_events WHERE action LIKE 'admin.platform_admin_%' ORDER BY id");
    expect(a.rows.map((x) => x.action)).toEqual(["admin.platform_admin_granted", "admin.platform_admin_revoked"]);
  });

  it("refuses users who are not on the allowlist", async () => {
    await expect(grantPlatformAdmin(pool, 900000029)).rejects.toThrow(/allowlist/);
    expect(await listPlatformAdmins(pool)).toEqual([]);
  });
});

describe("AC-7 project repository admin commands (P5-03)", () => {
  it("links, lists, unlinks, and re-links repos with audit events and cross-project/cross-org guards", async () => {
    const orgA = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-admin-test'");
    const orgAId = orgA.rows[0]!.id;
    const orgBId = await createOrg(pool, "org-repo-b", "Org Repo B");

    await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-a1', 'Proj A1')", [orgAId]);
    await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-a2', 'Proj A2')", [orgAId]);
    await pool.query("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-b1', 'Proj B1')", [orgBId]);

    await pool.query(
      "INSERT INTO github_repositories (id, full_name) VALUES (700001, 'example-org/example-repo')",
    );

    // Reject unknown repo
    await expect(linkProjectRepo(pool, "org-admin-test", "proj-a1", "example-org/missing")).rejects.toThrow(
      /github_repositories/,
    );

    // Reject project not belonging to org
    await expect(linkProjectRepo(pool, "org-admin-test", "proj-b1", "example-org/example-repo")).rejects.toThrow(
      /project not found in org/,
    );

    // Link succeeds and is idempotent on same project
    expect(await linkProjectRepo(pool, "org-admin-test", "proj-a1", "example-org/example-repo")).toBe(true);
    expect(await linkProjectRepo(pool, "org-admin-test", "proj-a1", "example-org/example-repo")).toBe(false);

    // Same repo cannot be linked to another project in the SAME org
    await expect(linkProjectRepo(pool, "org-admin-test", "proj-a2", "example-org/example-repo")).rejects.toThrow(
      /already linked/,
    );

    // Same repo cannot be linked to a project in ANOTHER org (UXR-13 cross-org CLI guard)
    await expect(linkProjectRepo(pool, "org-repo-b", "proj-b1", "example-org/example-repo")).rejects.toThrow(
      /another org/,
    );

    // List writes audit and returns linked repo
    const listed = await listProjectRepos(pool, "org-admin-test");
    expect(listed).toHaveLength(1);
    expect(listed[0]!.projectSlug).toBe("proj-a1");
    expect(listed[0]!.repoId).toBe(700001);
    expect(listed[0]!.fullName).toBe("example-org/example-repo");

    // Unlink works, and then linking to another project in the same org succeeds
    expect(await unlinkProjectRepo(pool, "org-admin-test", "proj-a1", "example-org/example-repo")).toBe(true);
    expect(await unlinkProjectRepo(pool, "org-admin-test", "proj-a1", "example-org/example-repo")).toBe(false);
    expect(await linkProjectRepo(pool, "org-admin-test", "proj-a2", "example-org/example-repo")).toBe(true);

    const audits = await pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE action LIKE 'admin.repo_%' ORDER BY id",
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      "admin.repo_linked",
      "admin.repo_listed",
      "admin.repo_unlinked",
      "admin.repo_linked",
    ]);
  });
});

describe("org budget admin commands (MO-05)", () => {
  it("sets, updates, and lists org_budgets with allowlist enforcement and audit events", async () => {
    // User not on allowlist -> rejected
    await expect(
      setOrgBudget(pool, {
        orgSlug: "org-admin-test",
        provider: "anthropic",
        monthlyBudgetUsdMicros: 50_000_000n,
        githubUserId: 900000099,
      }),
    ).rejects.toThrow(/allowlist/);

    // Unknown org -> rejected
    await expect(
      setOrgBudget(pool, {
        orgSlug: "no-such-org",
        provider: "anthropic",
        monthlyBudgetUsdMicros: 50_000_000n,
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/org not found/);

    // Unknown timezone -> rejected
    await expect(
      setOrgBudget(pool, {
        orgSlug: "org-admin-test",
        provider: "anthropic",
        monthlyBudgetUsdMicros: 50_000_000n,
        githubUserId: 900000020,
        timezone: "Mars/Olympus_Mons",
      }),
    ).rejects.toThrow(/timezone/);

    const created = await setOrgBudget(pool, {
      orgSlug: "org-admin-test",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 50_000_000n,
      githubUserId: 900000020,
      timezone: "UTC",
    });
    expect(created.monthlyBudgetUsdMicros).toBe("50000000");
    expect(created.timezone).toBe("UTC");
    expect(created.updatedByGithubUserId).toBe(900000020);

    // Updating without timezone preserves existing custom timezone
    const updated = await setOrgBudget(pool, {
      orgSlug: "org-admin-test",
      provider: "anthropic",
      monthlyBudgetUsdMicros: 75_500_000n,
      githubUserId: 900000020,
    });
    expect(updated.monthlyBudgetUsdMicros).toBe("75500000");
    expect(updated.timezone).toBe("UTC");

    const listed = await listOrgBudgets(pool, "org-admin-test");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      orgSlug: "org-admin-test",
      provider: "anthropic",
      monthlyBudgetUsdMicros: "75500000",
      timezone: "UTC",
      updatedByGithubUserId: 900000020,
    });

    const allListed = await listOrgBudgets(pool);
    expect(allListed.length).toBeGreaterThanOrEqual(1);

    const audits = await pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE action LIKE 'admin.org_budget_%' ORDER BY id",
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      "admin.org_budget_set",
      "admin.org_budget_set",
      "admin.org_budget_listed",
      "admin.org_budget_listed",
    ]);
  });
});

describe("provider secret-ref admin commands (MO-06b)", () => {
  it("sets and clears secret_ref with allowlist, uniqueness, anthropic prefix enforcement, and audit without ref", async () => {
    const alphaId = await createOrg(pool, "alpha-test", "Alpha Test");
    const betaId = await createOrg(pool, "beta-test", "Beta Test");

    const alphaAnthropicId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider)
         VALUES ($1, 'claude-alpha', 'Claude Alpha', 'anthropic')
         RETURNING id`,
        [alphaId],
      )
    ).rows[0]!.id;

    const alphaOpenaiId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider)
         VALUES ($1, 'codex-alpha', 'Codex Alpha', 'openai')
         RETURNING id`,
        [alphaId],
      )
    ).rows[0]!.id;

    await pool.query(
      `INSERT INTO provider_accounts (org_id, slug, name, provider)
       VALUES ($1, 'claude-beta', 'Claude Beta', 'anthropic')`,
      [betaId],
    );

    // Non-allowlisted user rejected
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "claude-alpha",
        secretRef: "env:AIDEV_SECRET_ANTHROPIC_ALPHA_TEST",
        githubUserId: 900000099,
      }),
    ).rejects.toThrow(/allowlist/);

    // Invalid ref / pasted secret rejected without echoing the submitted value
    const fakeKey = ["sk", "-ant-", "api03-AdminTestFakeKey1234567890"].join("");
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "claude-alpha",
        secretRef: fakeKey,
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/secret value/);

    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "claude-alpha",
        secretRef: "env:DATABASE_URL",
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/AIDEV_SECRET_/);

    // Anthropic account rejects non-anthropic generic AIDEV_SECRET_ ref
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "claude-alpha",
        secretRef: "env:AIDEV_SECRET_GENERIC_KEY",
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/AIDEV_SECRET_ANTHROPIC_/);

    // SEC-1: admin CLI provider secret-ref set must reject db:<uuid> (only setProviderSecret creates db: refs)
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "claude-alpha",
        secretRef: "db:11111111-2222-4333-8444-555555555555",
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/encrypted secret store/);
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "codex-alpha",
        secretRef: "db:11111111-2222-4333-8444-555555555555",
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/encrypted secret store/);

    // Non-anthropic account accepts generic SecretRefSchema ref
    const openaiSet = await setProviderAccountSecretRef(pool, {
      orgSlug: "alpha-test",
      accountSlug: "codex-alpha",
      secretRef: "env:AIDEV_SECRET_OPENAI_ALPHA",
      githubUserId: 900000020,
    });
    expect(openaiSet).toEqual({
      accountId: alphaOpenaiId,
      orgId: alphaId,
      orgSlug: "alpha-test",
      accountSlug: "codex-alpha",
      provider: "openai",
      status: "configured",
    });

    // Anthropic account accepts env:AIDEV_SECRET_ANTHROPIC_* and file:/run/secrets/anthropic-*
    const setRes = await setProviderAccountSecretRef(pool, {
      orgSlug: "alpha-test",
      accountSlug: "claude-alpha",
      secretRef: "env:AIDEV_SECRET_ANTHROPIC_ALPHA_TEST",
      githubUserId: 900000020,
    });
    expect(setRes).toEqual({
      accountId: alphaAnthropicId,
      orgId: alphaId,
      orgSlug: "alpha-test",
      accountSlug: "claude-alpha",
      provider: "anthropic",
      status: "configured",
    });

    // Duplicate ref on another account fails clearly without leaking ref
    await expect(
      setProviderAccountSecretRef(pool, {
        orgSlug: "beta-test",
        accountSlug: "claude-beta",
        secretRef: "env:AIDEV_SECRET_ANTHROPIC_ALPHA_TEST",
        githubUserId: 900000020,
      }),
    ).rejects.toThrow(/already assigned/);

    // Clear sets secret_ref back to NULL and allows reuse if reassigned
    const clearRes = await clearProviderAccountSecretRef(pool, {
      orgSlug: "alpha-test",
      accountSlug: "claude-alpha",
      githubUserId: 900000020,
    });
    expect(clearRes).toEqual({
      accountId: alphaAnthropicId,
      orgId: alphaId,
      orgSlug: "alpha-test",
      accountSlug: "claude-alpha",
      provider: "anthropic",
      status: "missing",
    });

    const rowAfterClear = await pool.query<{ secret_ref: string | null }>(
      "SELECT secret_ref FROM provider_accounts WHERE id = $1",
      [alphaAnthropicId],
    );
    expect(rowAfterClear.rows[0]?.secret_ref).toBeNull();

    // Non-allowlisted user cannot clear
    await expect(
      clearProviderAccountSecretRef(pool, {
        orgSlug: "alpha-test",
        accountSlug: "codex-alpha",
        githubUserId: 900000099,
      }),
    ).rejects.toThrow(/allowlist/);

    // Audit events contain only account_id, provider, status and never the secret_ref value
    const audits = await pool.query<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_id, metadata FROM audit_events WHERE action IN ('provider.secret_ref_set', 'provider.secret_ref_cleared') ORDER BY id",
    );
    expect(audits.rows).toEqual([
      {
        action: "provider.secret_ref_set",
        target_id: alphaOpenaiId,
        metadata: { account_id: alphaOpenaiId, provider: "openai", status: "configured" },
      },
      {
        action: "provider.secret_ref_set",
        target_id: alphaAnthropicId,
        metadata: { account_id: alphaAnthropicId, provider: "anthropic", status: "configured" },
      },
      {
        action: "provider.secret_ref_cleared",
        target_id: alphaAnthropicId,
        metadata: { account_id: alphaAnthropicId, provider: "anthropic", status: "missing" },
      },
    ]);
    const serializedAudits = JSON.stringify(audits.rows);
    expect(serializedAudits).not.toContain("AIDEV_SECRET_ANTHROPIC_ALPHA_TEST");
    expect(serializedAudits).not.toContain("AIDEV_SECRET_OPENAI_ALPHA");
  });
});

describe("org timezone admin commands (MO-09)", () => {
  it("sets and shows org timezone, enforces valid IANA, isolates by slug, and writes audit", async () => {
    await createOrg(pool, "tz-org-a", "TZ Org A");
    await createOrg(pool, "tz-org-b", "TZ Org B");

    expect(await showOrgTimezone(pool, "tz-org-a")).toMatchObject({
      orgSlug: "tz-org-a",
      timezone: "Asia/Ho_Chi_Minh",
    });

    const changed = await setOrgTimezone(pool, "tz-org-a", "UTC");
    expect(changed).toMatchObject({
      orgSlug: "tz-org-a",
      previousTimezone: "Asia/Ho_Chi_Minh",
      timezone: "UTC",
    });

    // Org B remains unchanged; wrong slug cannot read or mutate
    expect(await showOrgTimezone(pool, "tz-org-b")).toMatchObject({
      orgSlug: "tz-org-b",
      timezone: "Asia/Ho_Chi_Minh",
    });
    await expect(showOrgTimezone(pool, "tz-org-missing")).rejects.toThrow(/org not found/);
    await expect(setOrgTimezone(pool, "tz-org-missing", "UTC")).rejects.toThrow(/org not found/);
    await expect(setOrgTimezone(pool, "tz-org-a", "../bad")).rejects.toThrow(/invalid timezone/);
    await expect(setOrgTimezone(pool, "tz-org-a", "Asia/NotARealCity")).rejects.toThrow(/invalid timezone/);

    const audits = await pool.query<{ action: string; org_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, org_id, metadata FROM audit_events WHERE action = 'org.timezone_changed' ORDER BY id",
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({
      action: "org.timezone_changed",
      org_id: changed.orgId,
      metadata: {
        source: "cli",
        orgSlug: "tz-org-a",
        previousTimezone: "Asia/Ho_Chi_Minh",
        newTimezone: "UTC",
      },
    });
  });
});

describe("provider usage-mode admin command (GEM-2)", () => {
  it("switches usage_mode with allowlist, org scoping and audit; rejects unknown modes and archived accounts", async () => {
    const gammaId = await createOrg(pool, "gamma-test", "Gamma Test");
    const deltaId = await createOrg(pool, "delta-test", "Delta Test");
    const googleId = (
      await pool.query<{ id: string }>(
        `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode)
         VALUES ($1, 'gemini-gamma', 'Gemini Gamma', 'google', 'assisted') RETURNING id`,
        [gammaId],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, archived_at)
       VALUES ($1, 'gemini-archived', 'Gemini Archived', 'google', 'assisted', now())`,
      [gammaId],
    );
    await pool.query(
      `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode)
       VALUES ($1, 'gemini-delta', 'Gemini Delta', 'google', 'assisted')`,
      [deltaId],
    );

    const base = { orgSlug: "gamma-test", accountSlug: "gemini-gamma", githubUserId: 900000020 };
    await expect(setProviderAccountUsageMode(pool, { ...base, usageMode: "subscription" })).rejects.toThrow(/usage mode must be one of/);
    await expect(setProviderAccountUsageMode(pool, { ...base, usageMode: "api", githubUserId: 900000099 })).rejects.toThrow(/allowlist/);
    // Another org's account slug is not visible from this org.
    await expect(
      setProviderAccountUsageMode(pool, { ...base, accountSlug: "gemini-delta", usageMode: "api" }),
    ).rejects.toThrow(/not found in org/);
    await expect(
      setProviderAccountUsageMode(pool, { ...base, accountSlug: "gemini-archived", usageMode: "api" }),
    ).rejects.toThrow(/archived/);

    expect(await setProviderAccountUsageMode(pool, { ...base, usageMode: "api" })).toEqual({
      accountId: googleId,
      orgId: gammaId,
      orgSlug: "gamma-test",
      accountSlug: "gemini-gamma",
      provider: "google",
      usageMode: "api",
      previousUsageMode: "assisted",
    });
    const modes = await pool.query<{ slug: string; usage_mode: string }>(
      "SELECT slug, usage_mode FROM provider_accounts WHERE slug LIKE 'gemini-%' ORDER BY slug",
    );
    expect(modes.rows).toEqual([
      { slug: "gemini-archived", usage_mode: "assisted" },
      { slug: "gemini-delta", usage_mode: "assisted" },
      { slug: "gemini-gamma", usage_mode: "api" },
    ]);
    const audit = await pool.query<{ metadata: unknown; actor_github_user_id: string }>(
      "SELECT metadata, actor_github_user_id::text FROM audit_events WHERE action = 'provider.usage_mode_set'",
    );
    expect(audit.rows).toEqual([
      {
        metadata: { account_id: googleId, provider: "google", from: "assisted", to: "api" },
        actor_github_user_id: "900000020",
      },
    ]);
  });
});
