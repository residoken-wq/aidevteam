import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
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
