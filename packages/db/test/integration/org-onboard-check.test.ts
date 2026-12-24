import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkOrgOnboarding,
  CliUsageError,
  createOrg,
  formatOnboardCheck,
  migrateUp,
  parseOnboardCheckArgs,
  type OnboardCheckResult,
  type OnboardStatus,
} from "../../src/index";
import { resetSchema, testPool } from "./helpers";

// Fake data only (PACE rule 5).
const ADMIN_GH_ID = 900000201;
const VIEWER_GH_ID = 900000202;
const ACTOR = String(ADMIN_GH_ID);
const NOT_ALLOWLISTED_GH_ID = 900000299;

function secretRefFor(slug: string): string {
  return `env:AIDEV_SECRET_ONB_${slug.toUpperCase().replace(/-/g, "_")}`;
}

function runCli(args: string[], env: Record<string, string | undefined> = {}) {
  const cliPath = path.resolve(__dirname, "../../dist/admin-cli.js");
  const childEnv: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL };
  delete childEnv.DEFAULT_BUDGET_ORG;
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete childEnv[k];
    else childEnv[k] = v;
  }
  const res = spawnSync(process.execPath, [cliPath, "org", "onboard-check", ...args], { env: childEnv, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function statusOf(r: OnboardCheckResult, id: string): OnboardStatus {
  const it = r.items.find((x) => x.id === id);
  if (!it) throw new Error(`item ${id} missing`);
  return it.status;
}

describe("org onboard-check (ONB-1)", { timeout: 120_000 }, () => {
  const pool = testPool();
  let repoSeq = 5000;
  let instSeq = 7000;

  async function seedHealthyOrg(slug: string): Promise<{ orgId: string; installationId: number; repoId: number }> {
    const orgId = await createOrg(pool, slug, `${slug} Test Org`);
    // roles: one org_admin, one viewer
    for (const [gh, role] of [
      [ADMIN_GH_ID, "org_admin"],
      [VIEWER_GH_ID, "viewer"],
    ] as const) {
      const u = await pool.query<{ id: string }>(
        `INSERT INTO users (github_user_id) VALUES ($1)
         ON CONFLICT (github_user_id) DO UPDATE SET github_user_id = EXCLUDED.github_user_id RETURNING id`,
        [gh],
      );
      const r = await pool.query<{ id: string }>(
        "INSERT INTO roles (org_id, key, name) VALUES ($1, $2, $2) RETURNING id",
        [orgId, role],
      );
      await pool.query("INSERT INTO role_bindings (org_id, user_id, role_id) VALUES ($1, $2, $3)", [orgId, u.rows[0]!.id, r.rows[0]!.id]);
    }
    // GitHub installation + linked repo using it
    const installationId = ++instSeq;
    await pool.query(
      "INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id) VALUES ($1, $2, $3, $4)",
      [orgId, installationId, `${slug}-test-account`, ADMIN_GH_ID],
    );
    const p = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj', 'Project Test 01') RETURNING id",
      [orgId],
    );
    const repoId = ++repoSeq;
    await pool.query("INSERT INTO github_repositories (id, installation_id, full_name) VALUES ($1, $2, $3)", [
      repoId,
      installationId,
      `example-org/${slug}-repo`,
    ]);
    await pool.query("INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)", [orgId, p.rows[0]!.id, repoId]);
    // provider account with its own key
    await pool.query(
      "INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref, monthly_budget_usd) VALUES ($1, 'claude', 'Claude Test 01', 'anthropic', $2, 50)",
      [orgId, secretRefFor(slug)],
    );
    // budget in the org timezone
    await pool.query(
      "INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros, timezone) VALUES ($1, 'anthropic', 100000000, 'Asia/Ho_Chi_Minh')",
      [orgId],
    );
    // runner credential (fake hash), remote_coding worker, live instance
    const cred = await pool.query<{ id: string }>(
      `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
       VALUES ($1, $2, $3, 1, $4, now() + interval '30 days') RETURNING id`,
      [orgId, `runner-${slug}`, (slug === "alpha" ? "a" : "b").repeat(64), ADMIN_GH_ID],
    );
    await pool.query(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'remote', 'Remote Test 01', 'remote_coding', $2)",
      [orgId, `/srv/${slug}`],
    );
    await pool.query(
      "INSERT INTO worker_instances (label, org_id, runner_credential_id, last_heartbeat_at) VALUES ($1, $2, $3, now())",
      [`inst-${slug}`, orgId, cred.rows[0]!.id],
    );
    return { orgId, installationId, repoId };
  }

  async function breakEverything(orgId: string): Promise<void> {
    await pool.query("DELETE FROM role_bindings WHERE org_id = $1 AND role_id IN (SELECT id FROM roles WHERE key = 'org_admin')", [orgId]);
    await pool.query("UPDATE provider_accounts SET secret_ref = NULL WHERE org_id = $1", [orgId]);
    await pool.query("DELETE FROM org_budgets WHERE org_id = $1", [orgId]);
    await pool.query("UPDATE runner_credentials SET revoked_at = now() WHERE org_id = $1", [orgId]);
    await pool.query("UPDATE orgs SET sdk_agent_enabled = true WHERE id = $1", [orgId]);
    await pool.query("UPDATE org_github_installations SET revoked_at = now() WHERE org_id = $1", [orgId]);
  }

  beforeEach(async () => {
    await resetSchema(pool);
    await migrateUp(pool);
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User 01')", [ADMIN_GH_ID]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("healthy non-default org: every DB item PASS, manual items MANUAL, exit 0, no secret_ref in output", async () => {
    await seedHealthyOrg("alpha");
    await seedHealthyOrg("beta");
    const r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(r.isDefaultOrg).toBe(false);
    for (const id of ["org_active_timezone", "roles", "github_installation", "provider_accounts", "budget", "runner", "sdk_agent_flag"]) {
      expect(statusOf(r, id), id).toBe("PASS");
    }
    for (const id of ["org_owner_decision", "runner_preflight", "harness_two_org", "owner_go"]) {
      expect(statusOf(r, id), id).toBe("MANUAL");
    }
    expect(r.summary).toEqual({ pass: 7, fail: 0, warn: 0, manual: 4 });
    expect(r.exitCode).toBe(0);

    const cli = runCli(["beta", ACTOR, "--default-org", "alpha"]);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain("PASS   roles: org_admin=1 viewer=1");
    expect(cli.stdout).toContain("result=OK");
    for (const out of [cli.stdout, formatOnboardCheck(r, true)]) {
      expect(out).not.toContain(secretRefFor("beta"));
      expect(out).not.toContain("AIDEV_SECRET");
      expect(out).not.toContain("b".repeat(64));
      expect(out).not.toContain("Claude Test 01");
      expect(out).not.toContain("@");
    }
  });

  it("non-default org with no own key, no budget, no admin, revoked installation/credential, sdk on: FAIL, exit 1", async () => {
    await seedHealthyOrg("alpha");
    const beta = await seedHealthyOrg("beta");
    await breakEverything(beta.orgId);

    const r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    for (const id of ["roles", "github_installation", "provider_accounts", "budget", "runner", "sdk_agent_flag"]) {
      expect(statusOf(r, id), id).toBe("FAIL");
    }
    expect(r.exitCode).toBe(1);

    const cli = runCli(["beta", ACTOR, "--default-org=alpha"]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain("FAIL   provider_accounts: non-default org has no own key");
    expect(cli.stdout).toContain("result=FAIL");
  });

  it("unknown default org is treated as non-default (fail closed)", async () => {
    const beta = await seedHealthyOrg("beta");
    await pool.query("UPDATE provider_accounts SET secret_ref = NULL WHERE org_id = $1", [beta.orgId]);
    const r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: null });
    expect(r.defaultOrgKnown).toBe(false);
    expect(statusOf(r, "provider_accounts")).toBe("FAIL");
    const cli = runCli(["beta", ACTOR]);
    expect(cli.status).toBe(1);
    expect(cli.stdout).toContain("default_org=unknown");
  });

  it("default org: missing own key / budget only WARN, sdk_agent flag allowed", async () => {
    const alpha = await seedHealthyOrg("alpha");
    await pool.query("UPDATE provider_accounts SET secret_ref = NULL WHERE org_id = $1", [alpha.orgId]);
    await pool.query("DELETE FROM org_budgets WHERE org_id = $1", [alpha.orgId]);
    await pool.query("UPDATE orgs SET sdk_agent_enabled = true WHERE id = $1", [alpha.orgId]);
    const r = await checkOrgOnboarding(pool, { orgSlug: "alpha", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(r.isDefaultOrg).toBe(true);
    expect(statusOf(r, "provider_accounts")).toBe("WARN");
    expect(statusOf(r, "budget")).toBe("WARN");
    expect(statusOf(r, "sdk_agent_flag")).toBe("PASS");
    expect(r.exitCode).toBe(0);
    // DEFAULT_BUDGET_ORG env is honoured when no flag is given
    const cli = runCli(["alpha", ACTOR], { DEFAULT_BUDGET_ORG: "alpha" });
    expect(cli.status).toBe(0);
  });

  it("WARN branches: budget timezone mismatch, stale heartbeat, expiring credential, no linked repo, some refs missing", async () => {
    await seedHealthyOrg("alpha");
    const beta = await seedHealthyOrg("beta");
    await pool.query("UPDATE org_budgets SET timezone = 'UTC' WHERE org_id = $1", [beta.orgId]);
    await pool.query("UPDATE worker_instances SET last_heartbeat_at = now() - interval '1 hour' WHERE org_id = $1", [beta.orgId]);
    await pool.query("DELETE FROM project_repositories WHERE org_id = $1", [beta.orgId]);
    await pool.query(
      "INSERT INTO provider_accounts (org_id, slug, name, provider, secret_ref) VALUES ($1, 'spare', 'Spare Test 01', 'openai', NULL)",
      [beta.orgId],
    );
    const r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(statusOf(r, "budget")).toBe("WARN");
    expect(statusOf(r, "runner")).toBe("WARN");
    expect(statusOf(r, "github_installation")).toBe("WARN");
    expect(statusOf(r, "provider_accounts")).toBe("WARN");
    expect(r.exitCode).toBe(0);

    // heartbeat fresh again → expiring credential is the remaining runner warning
    await pool.query("UPDATE worker_instances SET last_heartbeat_at = now() WHERE org_id = $1", [beta.orgId]);
    await pool.query("UPDATE runner_credentials SET expires_at = now() + interval '2 days' WHERE org_id = $1", [beta.orgId]);
    const r2 = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(r2.items.find((x) => x.id === "runner")!.detail).toContain("expires within");
    expect(statusOf(r2, "runner")).toBe("WARN");
  });

  it("FAIL branches: repo served by another org's installation, no remote_coding worker, archived org, unknown timezone", async () => {
    const alpha = await seedHealthyOrg("alpha");
    const beta = await seedHealthyOrg("beta");
    await pool.query("UPDATE github_repositories SET installation_id = $1 WHERE id = $2", [alpha.installationId, beta.repoId]);
    await pool.query("UPDATE workers SET enabled = false WHERE org_id = $1", [beta.orgId]);
    let r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(statusOf(r, "github_installation")).toBe("FAIL");
    expect(r.items.find((x) => x.id === "github_installation")!.data!.mismatched_repo_ids).toEqual([beta.repoId]);
    expect(statusOf(r, "runner")).toBe("FAIL");

    await pool.query("UPDATE orgs SET archived_at = now() WHERE id = $1", [beta.orgId]);
    r = await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(statusOf(r, "org_active_timezone")).toBe("FAIL");

    // A timezone that passes the column CHECK but is not a real IANA zone
    await pool.query("UPDATE orgs SET timezone = 'Mars/Olympus_Mons' WHERE id = $1", [alpha.orgId]);
    r = await checkOrgOnboarding(pool, { orgSlug: "alpha", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    expect(statusOf(r, "org_active_timezone")).toBe("FAIL");
  });

  it("JSON mode: stable schema, ids/counts only", async () => {
    await seedHealthyOrg("alpha");
    await seedHealthyOrg("beta");
    const cli = runCli(["beta", ACTOR, "--json", "--default-org", "alpha"]);
    expect(cli.status).toBe(0);
    const parsed = JSON.parse(cli.stdout) as Record<string, unknown> & {
      items: Array<{ id: string; status: string; detail: string }>;
      summary: Record<string, number>;
      org: Record<string, unknown>;
    };
    expect(parsed.schema).toBe("org-onboard-check/1");
    expect(Object.keys(parsed).sort()).toEqual(["defaultOrgKnown", "exitCode", "isDefaultOrg", "items", "org", "schema", "summary"]);
    expect(Object.keys(parsed.org).sort()).toEqual(["archived", "id", "slug", "timezone"]);
    expect(parsed.items.map((x) => x.id)).toEqual([
      "org_owner_decision",
      "org_active_timezone",
      "roles",
      "github_installation",
      "provider_accounts",
      "budget",
      "runner",
      "sdk_agent_flag",
      "runner_preflight",
      "harness_two_org",
      "owner_go",
    ]);
    for (const it of parsed.items) expect(["PASS", "FAIL", "WARN", "MANUAL"]).toContain(it.status);
    expect(parsed.summary).toEqual({ pass: 7, fail: 0, warn: 0, manual: 4 });
    expect(cli.stdout).not.toContain("AIDEV_SECRET");
  });

  it("writes one org.onboard_checked audit event with counts only", async () => {
    await seedHealthyOrg("alpha");
    const beta = await seedHealthyOrg("beta");
    await breakEverything(beta.orgId);
    await checkOrgOnboarding(pool, { orgSlug: "beta", actorGithubUserId: ADMIN_GH_ID, defaultOrg: "alpha" });
    const a = await pool.query<{ action: string; target_id: string; org_id: string; actor_github_user_id: string; metadata: Record<string, unknown> }>(
      "SELECT action, target_id, org_id, actor_github_user_id, metadata FROM audit_events WHERE action = 'org.onboard_checked'",
    );
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]!.org_id).toBe(beta.orgId);
    expect(Number(a.rows[0]!.actor_github_user_id)).toBe(ADMIN_GH_ID);
    expect(a.rows[0]!.metadata).toMatchObject({ source: "cli", orgSlug: "beta", fail: 6, manual: 4, isDefaultOrg: false });
    expect(JSON.stringify(a.rows[0]!.metadata)).not.toContain("AIDEV_SECRET");
  });

  it("bad args and unknown org exit 2 without audit", async () => {
    await seedHealthyOrg("alpha");
    expect(runCli([]).status).toBe(2);
    // actor is required, numeric, and must be on the allowlist
    expect(runCli(["alpha"]).status).toBe(2);
    expect(runCli(["alpha", "some-login"]).status).toBe(2);
    const notAllowed = runCli(["alpha", String(NOT_ALLOWLISTED_GH_ID), "--default-org", "alpha"]);
    expect(notAllowed.status).toBe(2);
    expect(notAllowed.stderr).toContain("allowlist");
    expect(runCli(["alpha", ACTOR, "--bogus"]).status).toBe(2);
    expect(runCli(["Not_A_Slug", ACTOR]).status).toBe(2);
    expect(runCli(["alpha", ACTOR, "--default-org"]).status).toBe(2);
    const missing = runCli(["ghost", ACTOR, "--default-org", "alpha"]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("org not found");
    const a = await pool.query("SELECT 1 FROM audit_events WHERE action = 'org.onboard_checked'");
    expect(a.rowCount).toBe(0);
    expect(() => parseOnboardCheckArgs(["alpha", ACTOR, "--json", "--json"], {})).toThrow(CliUsageError);
    expect(parseOnboardCheckArgs(["alpha", ACTOR], { DEFAULT_BUDGET_ORG: "" }).defaultOrg).toBeNull();
  });
});
