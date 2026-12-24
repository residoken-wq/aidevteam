/**
 * ONB-1: read-only org onboarding check (MULTI_ORG_UPGRADE_PLAN_v1.1 §4.7).
 *
 * Only SELECTs on tenant data; the single write is one `org.onboard_checked` audit event with counts.
 * Output never contains secret_ref values, token hashes, emails or personal names: only ids, slugs and counts.
 */
import type { Pool } from "pg";
import { audit, CliUsageError } from "./admin";
import { parseGithubUserId } from "./allowlist";

export type OnboardStatus = "PASS" | "FAIL" | "WARN" | "MANUAL";

export interface OnboardItem {
  id: string;
  status: OnboardStatus;
  detail: string;
  /** Counts / ids only. */
  data?: Record<string, unknown>;
}

export interface OnboardCheckResult {
  org: { id: string; slug: string; timezone: string; archived: boolean };
  isDefaultOrg: boolean;
  defaultOrgKnown: boolean;
  items: OnboardItem[];
  summary: { pass: number; fail: number; warn: number; manual: number };
  exitCode: 0 | 1;
}

export interface OnboardCheckArgs {
  orgSlug: string;
  /** Numeric GitHub id of the operator running the check; must be on the sign-in allowlist. */
  actorGithubUserId: number;
  json: boolean;
  defaultOrg: string | null;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** A remote runner counts as alive when its heartbeat is newer than this. */
export const ONBOARD_HEARTBEAT_MAX_AGE_MINUTES = 10;
/** Runner credentials expiring sooner than this are reported as WARN. */
export const ONBOARD_CREDENTIAL_EXPIRY_WARN_DAYS = 7;

const USAGE =
  "usage: admin-cli.js org onboard-check <org_slug> <github_user_id> [--json] [--default-org <slug>]";

export function parseOnboardCheckArgs(
  tokens: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): OnboardCheckArgs {
  const positional: string[] = [];
  let json = false;
  let defaultOrg: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === "--json") {
      if (json) throw new CliUsageError(USAGE);
      json = true;
    } else if (tok === "--default-org") {
      const next = tokens[i + 1];
      if (next === undefined || defaultOrg !== undefined) throw new CliUsageError(USAGE);
      defaultOrg = next;
      i += 1;
    } else if (tok.startsWith("--default-org=")) {
      if (defaultOrg !== undefined) throw new CliUsageError(USAGE);
      defaultOrg = tok.slice("--default-org=".length);
    } else if (tok.startsWith("-")) {
      throw new CliUsageError(USAGE);
    } else {
      positional.push(tok);
    }
  }
  if (positional.length !== 2 || !SLUG_RE.test(positional[0]!)) throw new CliUsageError(USAGE);
  let actorGithubUserId: number;
  try {
    actorGithubUserId = parseGithubUserId(positional[1]);
  } catch {
    throw new CliUsageError(USAGE);
  }
  // DEFAULT_BUDGET_ORG is a slug (not a secret); the explicit flag wins.
  const resolvedDefault = defaultOrg ?? (env.DEFAULT_BUDGET_ORG ? env.DEFAULT_BUDGET_ORG : undefined);
  if (resolvedDefault !== undefined && !SLUG_RE.test(resolvedDefault)) throw new CliUsageError(USAGE);
  return { orgSlug: positional[0]!, actorGithubUserId, json, defaultOrg: resolvedDefault ?? null };
}

export async function checkOrgOnboarding(
  pool: Pool,
  args: { orgSlug: string; actorGithubUserId: number; defaultOrg: string | null },
): Promise<OnboardCheckResult> {
  const allowed = await pool.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [args.actorGithubUserId]);
  if (allowed.rowCount === 0) throw new CliUsageError("user is not on the sign-in allowlist; add them first");
  const orgRes = await pool.query<{
    id: string;
    slug: string;
    timezone: string;
    archived_at: Date | null;
    sdk_agent_enabled: boolean;
    sdk_agent_run_budget_usd_micros: string | null;
    tz_known: boolean;
  }>(
    `SELECT o.id, o.slug, o.timezone, o.archived_at, o.sdk_agent_enabled, o.sdk_agent_run_budget_usd_micros,
            EXISTS (SELECT 1 FROM pg_timezone_names t WHERE t.name = o.timezone) AS tz_known
       FROM orgs o WHERE o.slug = $1`,
    [args.orgSlug],
  );
  const org = orgRes.rows[0];
  if (!org) throw new CliUsageError("org not found");

  const defaultOrgKnown = args.defaultOrg !== null;
  // Unknown default org → treat as non-default (strict, fail closed).
  const isDefaultOrg = defaultOrgKnown && args.defaultOrg === org.slug;
  const items: OnboardItem[] = [];

  // 1. Org Owner recorded in DECISION_LOG (§4.7-1) — outside the DB.
  items.push({
    id: "org_owner_decision",
    status: "MANUAL",
    detail: "attach the DECISION_LOG.md entry naming the Org Owner (D-id)",
  });

  // 2. Org exists, not archived, timezone valid (MO-09).
  {
    const archived = org.archived_at !== null;
    const status: OnboardStatus = archived || !org.tz_known ? "FAIL" : "PASS";
    const why = archived ? "org is archived" : !org.tz_known ? "org timezone is not a known IANA zone" : "org active";
    items.push({
      id: "org_active_timezone",
      status,
      detail: `${why}; timezone=${org.timezone}`,
      data: { archived, timezone: org.timezone, timezone_known: org.tz_known },
    });
  }

  // 3. Roles (§4.7-2): at least one org_admin binding of an enabled user. Counts only.
  {
    const r = await pool.query<{ key: string; n: string }>(
      `SELECT ro.key, count(rb.id) AS n
         FROM roles ro
         JOIN role_bindings rb ON rb.role_id = ro.id AND rb.org_id = ro.org_id
         JOIN users u ON u.id = rb.user_id AND u.disabled_at IS NULL
        WHERE ro.org_id = $1
        GROUP BY ro.key ORDER BY ro.key`,
      [org.id],
    );
    const counts: Record<string, number> = {};
    for (const row of r.rows) counts[row.key] = Number(row.n);
    const admins = counts.org_admin ?? 0;
    items.push({
      id: "roles",
      status: admins >= 1 ? "PASS" : "FAIL",
      detail: `org_admin=${admins} ${Object.entries(counts)
        .filter(([k]) => k !== "org_admin")
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")}`.trim(),
      data: { bindings_per_role: counts },
    });
  }

  // 4. GitHub App installation mapped (MO-07) and linked repos use it.
  {
    const inst = await pool.query<{ installation_id: string }>(
      "SELECT installation_id FROM org_github_installations WHERE org_id = $1 AND revoked_at IS NULL ORDER BY installation_id",
      [org.id],
    );
    const active = new Set(inst.rows.map((x) => x.installation_id));
    const repos = await pool.query<{ repo_id: string; installation_id: string | null }>(
      `SELECT pr.repo_id, gr.installation_id
         FROM project_repositories pr
         JOIN projects p ON p.id = pr.project_id AND p.org_id = pr.org_id AND p.archived_at IS NULL
         JOIN github_repositories gr ON gr.id = pr.repo_id AND gr.removed_at IS NULL
        WHERE pr.org_id = $1
        ORDER BY pr.repo_id`,
      [org.id],
    );
    const mismatched = repos.rows.filter((x) => x.installation_id === null || !active.has(x.installation_id));
    let status: OnboardStatus;
    let why: string;
    if (active.size === 0) {
      status = "FAIL";
      why = "no active GitHub App installation mapped (admin github installation add)";
    } else if (mismatched.length > 0) {
      status = "FAIL";
      why = "linked repo(s) not served by an installation of this org";
    } else if (repos.rows.length === 0) {
      status = "WARN";
      why = "installation mapped but no repo linked to a project yet";
    } else {
      status = "PASS";
      why = "installation mapped; every linked repo uses it";
    }
    items.push({
      id: "github_installation",
      status,
      detail: `${why}; installations=${active.size} linked_repos=${repos.rows.length} mismatched_repos=${mismatched.length}`,
      data: {
        active_installations: active.size,
        linked_repos: repos.rows.length,
        mismatched_repo_ids: mismatched.map((x) => Number(x.repo_id)),
      },
    });
  }

  // 5. Provider accounts and secret_ref status (MO-06 / ADR-010). Never select the ref value itself.
  {
    const r = await pool.query<{ provider: string; configured: string; missing: string }>(
      `SELECT provider,
              count(*) FILTER (WHERE secret_ref IS NOT NULL) AS configured,
              count(*) FILTER (WHERE secret_ref IS NULL) AS missing
         FROM provider_accounts
        WHERE org_id = $1 AND archived_at IS NULL
        GROUP BY provider ORDER BY provider`,
      [org.id],
    );
    const perProvider: Record<string, { configured: number; missing: number }> = {};
    let configured = 0;
    let missing = 0;
    for (const row of r.rows) {
      perProvider[row.provider] = { configured: Number(row.configured), missing: Number(row.missing) };
      configured += Number(row.configured);
      missing += Number(row.missing);
    }
    const total = configured + missing;
    let status: OnboardStatus;
    let why: string;
    if (total === 0) {
      status = isDefaultOrg ? "WARN" : "FAIL";
      why = "no provider account";
    } else if (configured === 0) {
      // Only the default org may fall back to the instance key (ADR-010 §2.2).
      status = isDefaultOrg ? "WARN" : "FAIL";
      why = isDefaultOrg ? "no own key; default org falls back to the instance key" : "non-default org has no own key (secret_ref missing)";
    } else if (missing > 0) {
      status = "WARN";
      why = "some accounts have no secret_ref";
    } else {
      status = "PASS";
      why = "every account has a secret_ref";
    }
    items.push({
      id: "provider_accounts",
      status,
      detail: `${why}; accounts=${total} secret_ref_configured=${configured} secret_ref_missing=${missing}`,
      data: { accounts: total, secret_ref_configured: configured, secret_ref_missing: missing, per_provider: perProvider },
    });
  }

  // 6. Budget (MO-05) and timezone consistency.
  {
    const r = await pool.query<{ provider: string; timezone: string }>(
      "SELECT provider, timezone FROM org_budgets WHERE org_id = $1 ORDER BY provider",
      [org.id],
    );
    const acc = await pool.query<{ with_budget: string; without_budget: string }>(
      `SELECT count(*) FILTER (WHERE monthly_budget_usd IS NOT NULL) AS with_budget,
              count(*) FILTER (WHERE monthly_budget_usd IS NULL) AS without_budget
         FROM provider_accounts WHERE org_id = $1 AND archived_at IS NULL`,
      [org.id],
    );
    const tzMismatch = r.rows.filter((x) => x.timezone !== org.timezone).map((x) => x.provider);
    let status: OnboardStatus;
    let why: string;
    if (r.rows.length === 0) {
      // Budget check fails closed for orgs without a row, except the default org.
      status = isDefaultOrg ? "WARN" : "FAIL";
      why = isDefaultOrg ? "no org_budgets row; default org uses the instance budget" : "no org_budgets row (admin budget org set)";
    } else if (tzMismatch.length > 0) {
      status = "WARN";
      why = `budget timezone differs from org timezone for: ${tzMismatch.join(",")}`;
    } else {
      status = "PASS";
      why = "org budget set";
    }
    items.push({
      id: "budget",
      status,
      detail: `${why}; budget_providers=${r.rows.map((x) => x.provider).join(",") || "none"} accounts_with_budget=${Number(acc.rows[0]!.with_budget)} accounts_without_budget=${Number(acc.rows[0]!.without_budget)}`,
      data: {
        budget_providers: r.rows.map((x) => x.provider),
        timezone_mismatch_providers: tzMismatch,
        accounts_with_budget: Number(acc.rows[0]!.with_budget),
        accounts_without_budget: Number(acc.rows[0]!.without_budget),
      },
    });
  }

  // 7. Runner (MO-04/MO-10): active credential, remote_coding worker, recent heartbeat.
  {
    const cred = await pool.query<{ active: string; expiring: string }>(
      `SELECT count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > now()) AS active,
              count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > now()
                                 AND expires_at <= now() + make_interval(days => $2)) AS expiring
         FROM runner_credentials WHERE org_id = $1`,
      [org.id, ONBOARD_CREDENTIAL_EXPIRY_WARN_DAYS],
    );
    const workers = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM workers WHERE org_id = $1 AND type = 'remote_coding' AND enabled AND archived_at IS NULL",
      [org.id],
    );
    const hb = await pool.query<{ n: string }>(
      `SELECT count(*) AS n
         FROM worker_instances wi
         JOIN runner_credentials rc ON rc.id = wi.runner_credential_id AND rc.org_id = wi.org_id
        WHERE wi.org_id = $1 AND wi.stopped_at IS NULL
          AND rc.revoked_at IS NULL AND rc.expires_at > now()
          AND wi.last_heartbeat_at > now() - make_interval(mins => $2)`,
      [org.id, ONBOARD_HEARTBEAT_MAX_AGE_MINUTES],
    );
    const active = Number(cred.rows[0]!.active);
    const expiring = Number(cred.rows[0]!.expiring);
    const remoteWorkers = Number(workers.rows[0]!.n);
    const alive = Number(hb.rows[0]!.n);
    let status: OnboardStatus;
    let why: string;
    if (active === 0) {
      status = "FAIL";
      why = "no active, unexpired runner credential (admin runner credential create)";
    } else if (remoteWorkers === 0) {
      status = "FAIL";
      why = "no enabled remote_coding worker";
    } else if (alive === 0) {
      status = "WARN";
      why = `no runner instance heartbeat in the last ${ONBOARD_HEARTBEAT_MAX_AGE_MINUTES} min`;
    } else if (expiring > 0) {
      status = "WARN";
      why = `runner credential expires within ${ONBOARD_CREDENTIAL_EXPIRY_WARN_DAYS} days`;
    } else {
      status = "PASS";
      why = "runner credential active and instance heartbeat recent";
    }
    items.push({
      id: "runner",
      status,
      detail: `${why}; active_credentials=${active} expiring_soon=${expiring} remote_coding_workers=${remoteWorkers} live_instances=${alive}`,
      data: {
        active_credentials: active,
        expiring_soon: expiring,
        remote_coding_workers: remoteWorkers,
        live_instances: alive,
      },
    });
  }

  // 8. SDK flag (ADR-013 §2.8): only the default org may have sdk_agent enabled.
  {
    const enabled = org.sdk_agent_enabled;
    const status: OnboardStatus = enabled && !isDefaultOrg ? "FAIL" : "PASS";
    items.push({
      id: "sdk_agent_flag",
      status,
      detail:
        enabled && !isDefaultOrg
          ? "sdk_agent_enabled=true on a non-default org (ADR-013 §2.8 forbids it)"
          : `sdk_agent_enabled=${enabled}`,
      data: { sdk_agent_enabled: enabled, run_cap_set: org.sdk_agent_run_budget_usd_micros !== null },
    });
  }

  // 9–11. Evidence outside the DB.
  items.push(
    {
      id: "runner_preflight",
      status: "MANUAL",
      detail: "attach the output of `sudo deploy/runner/preflight.sh` run on the runner VPS for this org's Linux user",
    },
    {
      id: "harness_two_org",
      status: "MANUAL",
      detail: "attach the CI run id where the 2-org isolation harness passed on the running version",
    },
    {
      id: "owner_go",
      status: "MANUAL",
      detail: "attach the DECISION_LOG.md entry where the Owner records GO for this org",
    },
  );

  const summary = { pass: 0, fail: 0, warn: 0, manual: 0 };
  for (const it of items) {
    if (it.status === "PASS") summary.pass++;
    else if (it.status === "FAIL") summary.fail++;
    else if (it.status === "WARN") summary.warn++;
    else summary.manual++;
  }
  const exitCode: 0 | 1 = summary.fail > 0 ? 1 : 0;

  const c = await pool.connect();
  try {
    await audit(c, "org.onboard_checked", org.id, "org", org.id, {
      orgSlug: org.slug,
      ...summary,
      failedItems: items.filter((x) => x.status === "FAIL").map((x) => x.id),
      defaultOrgKnown,
      isDefaultOrg,
    }, args.actorGithubUserId);
  } finally {
    c.release();
  }

  return {
    org: { id: org.id, slug: org.slug, timezone: org.timezone, archived: org.archived_at !== null },
    isDefaultOrg,
    defaultOrgKnown,
    items,
    summary,
    exitCode,
  };
}

export function formatOnboardCheck(result: OnboardCheckResult, json: boolean): string {
  if (json) {
    return `${JSON.stringify({ schema: "org-onboard-check/1", ...result })}\n`;
  }
  const lines = [
    `org=${result.org.slug} id=${result.org.id} default_org=${result.defaultOrgKnown ? result.isDefaultOrg : "unknown"}`,
  ];
  for (const it of result.items) lines.push(`${it.status.padEnd(6)} ${it.id}: ${it.detail}`);
  const s = result.summary;
  lines.push(`summary pass=${s.pass} fail=${s.fail} warn=${s.warn} manual=${s.manual} result=${result.exitCode === 0 ? "OK" : "FAIL"}`);
  return `${lines.join("\n")}\n`;
}

/** CLI entry: returns the process exit code (0 no FAIL, 1 any FAIL). Usage errors throw CliUsageError (exit 2). */
export async function runOrgOnboardCheck(pool: Pool, tokens: readonly string[]): Promise<number> {
  const args = parseOnboardCheckArgs(tokens);
  const result = await checkOrgOnboarding(pool, args);
  process.stdout.write(formatOnboardCheck(result, args.json));
  return result.exitCode;
}
