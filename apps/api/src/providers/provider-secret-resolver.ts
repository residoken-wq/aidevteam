import { readFileSync } from "node:fs";
import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { ManagerError } from "../manager/errors";

/**
 * Resolves Anthropic provider account API keys from `secret_ref` (ADR-007 §4.1-4.2, ADR-010 §2.2, MO-06).
 *
 * Security invariants:
 * - Allowlist strictly enforced:
 *   - `env:AIDEV_SECRET_ANTHROPIC_<NAME>` (`<NAME>`: `[A-Z0-9_]+`)
 *   - `file:/run/secrets/anthropic-<name>` (`<name>`: `[a-z0-9-]+`, no `..`, no extra `/`)
 * - Queries `provider_accounts` with `WHERE id = $1 AND org_id = $2` and requires
 *   `provider = 'anthropic'`, `license_status = 'approved'`, `archived_at IS NULL`.
 * - Never caches secret values across calls.
 * - Never logs or echoes secret values, `secret_ref`, or file paths; errors expose only a code.
 * - Default fallback (`keySource: 'default_fallback'`) is allowed ONLY for `DEFAULT_BUDGET_ORG`.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANTHROPIC_ENV_SECRET_REF_RE = /^env:AIDEV_SECRET_ANTHROPIC_[A-Z0-9_]{1,54}$/;
const ANTHROPIC_FILE_SECRET_REF_RE = /^file:\/run\/secrets\/anthropic-[a-z0-9-]{1,54}$/;

export type ProviderKeySource = "account" | "default" | "default_fallback";

export interface ProviderSecretResolverDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly readFile?: (filePath: string, encoding: "utf8") => string;
}

export interface ResolvedProviderKey {
  readonly apiKey: string;
  readonly keySource: ProviderKeySource;
  readonly providerAccountId: string | null;
}

export type ProviderAccountSecretResult =
  | { readonly ok: true; readonly apiKey: string; readonly providerAccountId: string }
  | { readonly ok: false; readonly code: "provider_key_unavailable"; readonly reason: string };

export function isAnthropicSecretRefAllowed(secretRef: string): boolean {
  if (typeof secretRef !== "string" || secretRef.length === 0 || secretRef.includes("..")) {
    return false;
  }
  return ANTHROPIC_ENV_SECRET_REF_RE.test(secretRef) || ANTHROPIC_FILE_SECRET_REF_RE.test(secretRef);
}

export function readAnthropicSecretRef(
  secretRef: string,
  deps?: ProviderSecretResolverDeps,
): string | null {
  if (!isAnthropicSecretRefAllowed(secretRef)) {
    return null;
  }

  if (secretRef.startsWith("env:")) {
    const varName = secretRef.slice("env:".length);
    const env = deps?.env ?? process.env;
    const raw = env[varName];
    if (typeof raw !== "string" || raw.trim().length === 0) {
      return null;
    }
    return raw;
  }

  if (secretRef.startsWith("file:")) {
    const filePath = secretRef.slice("file:".length);
    const readFile = deps?.readFile ?? ((p: string, enc: "utf8") => readFileSync(p, enc));
    let raw: string;
    try {
      raw = readFile(filePath, "utf8");
    } catch {
      return null;
    }
    const trimmed = raw.replace(/[\r\n]+$/, "");
    return trimmed.trim().length > 0 ? trimmed : null;
  }

  return null;
}

export async function isDefaultBudgetOrg(
  pool: Pool,
  orgId: string,
  defaultBudgetOrg: string | null | undefined,
): Promise<boolean> {
  if (!defaultBudgetOrg || defaultBudgetOrg.trim() === "" || !UUID_RE.test(orgId)) {
    return false;
  }
  const orgRes = await pool.query<{ slug: string }>(
    `SELECT slug FROM orgs WHERE id = $1 AND archived_at IS NULL`,
    [orgId],
  );
  return orgRes.rows[0]?.slug === defaultBudgetOrg;
}

export async function resolveProviderAccountSecret(
  pool: Pool,
  orgId: string,
  providerAccountId: string,
  deps?: ProviderSecretResolverDeps,
): Promise<ProviderAccountSecretResult> {
  if (!UUID_RE.test(orgId) || !UUID_RE.test(providerAccountId)) {
    return { ok: false, code: "provider_key_unavailable", reason: "invalid_identifier" };
  }

  const acctRes = await pool.query<{
    id: string;
    provider: string;
    secret_ref: string | null;
    license_status: string;
    archived_at: Date | null;
  }>(
    `SELECT id, provider, secret_ref, license_status, archived_at
       FROM provider_accounts
      WHERE id = $1 AND org_id = $2`,
    [providerAccountId, orgId],
  );

  const acct = acctRes.rows[0];
  if (!acct) {
    return { ok: false, code: "provider_key_unavailable", reason: "account_not_found" };
  }
  if (acct.provider !== "anthropic") {
    return { ok: false, code: "provider_key_unavailable", reason: "provider_mismatch" };
  }
  if (acct.license_status !== "approved") {
    return { ok: false, code: "provider_key_unavailable", reason: "license_not_approved" };
  }
  if (acct.archived_at !== null) {
    return { ok: false, code: "provider_key_unavailable", reason: "account_archived" };
  }
  if (!acct.secret_ref || !isAnthropicSecretRefAllowed(acct.secret_ref)) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_ref_disallowed" };
  }

  const apiKey = readAnthropicSecretRef(acct.secret_ref, deps);
  if (!apiKey) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_missing" };
  }

  return { ok: true, apiKey, providerAccountId: acct.id };
}

export interface ResolveCodingProviderKeyParams {
  readonly orgId: string;
  readonly providerAccountId: string | null;
  readonly defaultApiKey: string | null | undefined;
  readonly defaultBudgetOrg: string | null | undefined;
}

export async function resolveCodingProviderKey(
  pool: Pool,
  params: ResolveCodingProviderKeyParams,
  deps?: ProviderSecretResolverDeps,
): Promise<ResolvedProviderKey> {
  const defaultApiKey =
    typeof params.defaultApiKey === "string" && params.defaultApiKey.trim() !== ""
      ? params.defaultApiKey
      : null;

  if (params.providerAccountId !== null) {
    const res = await resolveProviderAccountSecret(pool, params.orgId, params.providerAccountId, deps);
    if (res.ok) {
      return {
        apiKey: res.apiKey,
        keySource: "account",
        providerAccountId: res.providerAccountId,
      };
    }

    const isDefaultOrg = await isDefaultBudgetOrg(pool, params.orgId, params.defaultBudgetOrg);
    if (isDefaultOrg && defaultApiKey !== null) {
      await writeAudit(pool, {
        action: "provider.key_fallback_used",
        orgId: params.orgId,
        targetType: "provider_account",
        targetId: UUID_RE.test(params.providerAccountId) ? params.providerAccountId : null,
        metadata: {
          key_source: "default_fallback",
          reason: res.reason,
        },
      });
      return {
        apiKey: defaultApiKey,
        keySource: "default_fallback",
        providerAccountId: null,
      };
    }

    throw new ManagerError("provider_key_unavailable", "provider_key_unavailable");
  }

  const isDefaultOrg = await isDefaultBudgetOrg(pool, params.orgId, params.defaultBudgetOrg);
  if (isDefaultOrg && defaultApiKey !== null) {
    return {
      apiKey: defaultApiKey,
      keySource: "default",
      providerAccountId: null,
    };
  }

  throw new ManagerError("provider_key_unavailable", "provider_key_unavailable");
}
