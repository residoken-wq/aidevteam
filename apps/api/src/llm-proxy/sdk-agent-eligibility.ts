import type { Pool } from "@aidevteam/db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SdkAgentOrgSettings {
  readonly enabled: boolean;
  readonly runBudgetUsdMicros: number | null;
  readonly isDefaultOrg: boolean;
}

/** Reads the per-org sdk_agent settings (migration 0057). Archived or unknown orgs read as disabled. */
export async function loadSdkAgentOrgSettings(
  pool: Pool,
  orgId: string,
  defaultBudgetOrg: string | null,
): Promise<SdkAgentOrgSettings> {
  if (!UUID_RE.test(orgId)) return { enabled: false, runBudgetUsdMicros: null, isDefaultOrg: false };
  const res = await pool.query<{ slug: string; sdk_agent_enabled: boolean; sdk_agent_run_budget_usd_micros: string | null }>(
    `SELECT slug, sdk_agent_enabled, sdk_agent_run_budget_usd_micros::text
       FROM orgs WHERE id = $1 AND archived_at IS NULL`,
    [orgId],
  );
  const row = res.rows[0];
  if (!row) return { enabled: false, runBudgetUsdMicros: null, isDefaultOrg: false };
  return {
    enabled: row.sdk_agent_enabled,
    runBudgetUsdMicros: row.sdk_agent_run_budget_usd_micros === null ? null : Number(row.sdk_agent_run_budget_usd_micros),
    isDefaultOrg: defaultBudgetOrg !== null && defaultBudgetOrg !== "" && row.slug === defaultBudgetOrg,
  };
}

/**
 * ADR-013 §2.1, §2.2 step 4, §2.8: an org may run sdk_agent only when
 * - its `sdk_agent_enabled` flag is on,
 * - it has a per-run cost cap (NULL = no run, fail closed), and
 * - it is the default org (DEFAULT_BUDGET_ORG). Other orgs stay closed until the Owner records the decision required
 *   by §2.8, even if their flag is on.
 */
export function isSdkAgentOrgAllowed(s: SdkAgentOrgSettings): boolean {
  return s.enabled && s.runBudgetUsdMicros !== null && s.runBudgetUsdMicros > 0 && s.isDefaultOrg;
}

export async function isSdkAgentOrgEligible(pool: Pool, orgId: string, defaultBudgetOrg: string | null): Promise<boolean> {
  return isSdkAgentOrgAllowed(await loadSdkAgentOrgSettings(pool, orgId, defaultBudgetOrg));
}
