import { readFileSync } from "node:fs";
import { isAnthropicSecretRefAllowed } from "@aidevteam/contracts";
import {
  decryptProviderSecret,
  kekConfigFromEnv,
  loadKekStore,
  type KekLoaderFs,
  type KekStore,
  type KekStoreConfig,
  type Pool,
} from "@aidevteam/db";
import { writeAudit } from "../audit";
import { ManagerError } from "../manager/errors";

export { isAnthropicSecretRefAllowed };

/**
 * Resolves Anthropic provider account API keys from `secret_ref` (ADR-007 §4.1-4.2, ADR-010 §2.2, MO-06 / MO-06b).
 *
 * Security invariants:
 * - Allowlist strictly enforced via shared `isAnthropicSecretRefAllowed` from `@aidevteam/contracts`:
 *   - `env:AIDEV_SECRET_ANTHROPIC_<NAME>` (`<NAME>`: `[A-Z0-9_]+`)
 *   - `file:/run/secrets/anthropic-<name>` (`<name>`: `[a-z0-9-]+`, no `..`, no extra `/`)
 *   - `db:<uuid>` (envelope-encrypted row in `provider_secrets`, decrypted in memory using host KEK)
 * - Queries `provider_accounts` with `WHERE id = $1 AND org_id = $2` and requires
 *   `provider = 'anthropic'`, `license_status = 'approved'`, `archived_at IS NULL`.
 * - Never caches secret values across calls.
 * - Never logs or echoes secret values, `secret_ref`, or file paths; errors expose only a code.
 * - Default fallback (`keySource: 'default_fallback'`) is allowed ONLY for `DEFAULT_BUDGET_ORG`.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProviderKeySource = "account" | "default" | "default_fallback";

export interface ProviderSecretResolverDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly readFile?: (filePath: string, encoding: "utf8") => string;
  readonly kekStore?: KekStore;
  readonly kekConfig?: KekStoreConfig;
  readonly kekFs?: KekLoaderFs;
  readonly platform?: NodeJS.Platform;
}

export interface ResolvedProviderKey {
  readonly apiKey: string;
  readonly keySource: ProviderKeySource;
  readonly providerAccountId: string | null;
}

export type ProviderAccountSecretResult =
  | { readonly ok: true; readonly apiKey: string; readonly providerAccountId: string }
  | { readonly ok: false; readonly code: "provider_key_unavailable"; readonly reason: string };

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
    usage_mode: string;
  }>(
    `SELECT id, provider, secret_ref, license_status, archived_at, usage_mode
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
  // GEM-2: an `assisted` account is run by a person on their own machine; the platform never uses its key.
  if (acct.usage_mode !== "api") {
    return { ok: false, code: "provider_key_unavailable", reason: "usage_mode_assisted" };
  }
  if (acct.license_status !== "approved") {
    return { ok: false, code: "provider_key_unavailable", reason: "license_not_approved" };
  }
  if (acct.archived_at !== null) {
    return { ok: false, code: "provider_key_unavailable", reason: "account_archived" };
  }
  if (acct.secret_ref === null) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_missing" };
  }
  if (!isAnthropicSecretRefAllowed(acct.secret_ref)) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_ref_disallowed" };
  }

  if (acct.secret_ref.startsWith("db:")) {
    return resolveDbProviderAccountSecret(pool, orgId, acct.id, acct.secret_ref.slice("db:".length), deps);
  }

  const apiKey = readAnthropicSecretRef(acct.secret_ref, deps);
  if (!apiKey) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_missing" };
  }

  return { ok: true, apiKey, providerAccountId: acct.id };
}

const DB_SECRET_REF_RE = /^db:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/**
 * GEM-2 (ADR-016 §3.2): resolves the org's own Gemini API key for a `google` provider account.
 *
 * Same conditions as the Anthropic resolver (same org, licence `approved`, not archived, fail closed on any
 * error), plus `usage_mode = 'api'`. Only `db:<uuid>` references (ADR-015 envelope encryption) are accepted:
 * there is no `env:`/`file:` path and no instance default key for `google`, so there is nothing to fall back to.
 * The result carries only a reason code; the key, `secret_ref` and decrypt errors are never echoed.
 */
export async function resolveGeminiProviderAccountSecret(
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
    usage_mode: string;
  }>(
    `SELECT id, provider, secret_ref, license_status, archived_at, usage_mode
       FROM provider_accounts
      WHERE id = $1 AND org_id = $2`,
    [providerAccountId, orgId],
  );
  const acct = acctRes.rows[0];
  if (!acct) return { ok: false, code: "provider_key_unavailable", reason: "account_not_found" };
  if (acct.provider !== "google") return { ok: false, code: "provider_key_unavailable", reason: "provider_mismatch" };
  if (acct.usage_mode !== "api") return { ok: false, code: "provider_key_unavailable", reason: "usage_mode_assisted" };
  if (acct.license_status !== "approved") {
    return { ok: false, code: "provider_key_unavailable", reason: "license_not_approved" };
  }
  if (acct.archived_at !== null) return { ok: false, code: "provider_key_unavailable", reason: "account_archived" };
  if (acct.secret_ref === null) return { ok: false, code: "provider_key_unavailable", reason: "secret_missing" };
  const m = DB_SECRET_REF_RE.exec(acct.secret_ref);
  if (!m) return { ok: false, code: "provider_key_unavailable", reason: "secret_ref_disallowed" };
  return resolveDbProviderAccountSecret(pool, orgId, acct.id, m[1]!, deps);
}

async function resolveDbProviderAccountSecret(
  pool: Pool,
  orgId: string,
  providerAccountId: string,
  secretId: string,
  deps?: ProviderSecretResolverDeps,
): Promise<ProviderAccountSecretResult> {
  if (!UUID_RE.test(secretId)) {
    return { ok: false, code: "provider_key_unavailable", reason: "secret_ref_disallowed" };
  }

  const ownsStore = deps?.kekStore === undefined;
  const kekStore =
    deps?.kekStore ??
    loadKekStore(deps?.kekConfig ?? kekConfigFromEnv(deps?.env ?? process.env), {
      fs: deps?.kekFs,
      platform: deps?.platform,
    });

  try {
    if (!kekStore.enabled) {
      return { ok: false, code: "provider_key_unavailable", reason: "secret_store_unavailable" };
    }

    const secretRes = await pool.query<{
      id: string;
      ciphertext: Buffer;
      nonce: Buffer;
      auth_tag: Buffer;
      wrapped_dek: Buffer;
      kek_version: number;
    }>(
      `SELECT id, ciphertext, nonce, auth_tag, wrapped_dek, kek_version
         FROM provider_secrets
        WHERE id = $1 AND org_id = $2 AND provider_account_id = $3`,
      [secretId, orgId, providerAccountId],
    );
    const row = secretRes.rows[0];
    if (!row) {
      return { ok: false, code: "provider_key_unavailable", reason: "secret_missing" };
    }

    const kek = kekStore.getKey(row.kek_version);
    if (!kek) {
      return { ok: false, code: "provider_key_unavailable", reason: "secret_store_unavailable" };
    }

    try {
      const apiKey = decryptProviderSecret(
        {
          orgId,
          providerAccountId,
          kekVersion: row.kek_version,
          ciphertext: row.ciphertext,
          nonce: row.nonce,
          authTag: row.auth_tag,
          wrappedDek: row.wrapped_dek,
        },
        kek,
      );
      if (apiKey.trim().length === 0) {
        return { ok: false, code: "provider_key_unavailable", reason: "secret_decrypt_failed" };
      }
      return { ok: true, apiKey, providerAccountId };
    } catch {
      return { ok: false, code: "provider_key_unavailable", reason: "secret_decrypt_failed" };
    }
  } finally {
    if (ownsStore) {
      kekStore.destroy();
    }
  }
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

export type ResolveOrgAnthropicKeyResult =
  | { readonly ok: true; readonly resolved: ResolvedProviderKey }
  | { readonly ok: false; readonly reason: "provider_key_unavailable" | "provider_usage_mode_assisted" };

/**
 * Shared org-scoped Anthropic API key resolution for internal AI features (`docs_draft`, `support_answer`).
 * Enforces same-org lookup, `usage_mode = 'api'`, `license_status = 'approved'`, not archived, and no cross-org fallback.
 */
export async function resolveOrgAnthropicKey(
  pool: Pool,
  params: {
    readonly orgId: string;
    readonly requestedAccountId?: string | null;
    readonly defaultApiKey: string | null | undefined;
    readonly defaultBudgetOrg: string | null | undefined;
    readonly kekConfig?: KekStoreConfig | null;
  },
  deps?: ProviderSecretResolverDeps,
): Promise<ResolveOrgAnthropicKeyResult> {
  const resolverDeps: ProviderSecretResolverDeps | undefined =
    deps?.kekStore || deps?.kekConfig || deps?.env || !params.kekConfig
      ? deps
      : { ...deps, kekConfig: params.kekConfig };

  const requestedAccountId = params.requestedAccountId ?? null;
  if (requestedAccountId !== null) {
    const acctRes = await pool.query<{
      id: string;
      provider: string;
      usage_mode: string;
      license_status: string;
      archived_at: Date | null;
    }>(
      `SELECT id, provider, usage_mode, license_status, archived_at
         FROM provider_accounts
        WHERE id = $1 AND org_id = $2`,
      [requestedAccountId, params.orgId],
    );
    const acct = acctRes.rows[0];
    if (!acct || acct.provider !== "anthropic" || acct.archived_at !== null || acct.license_status !== "approved") {
      return { ok: false, reason: "provider_key_unavailable" };
    }
    if (acct.usage_mode !== "api") {
      return { ok: false, reason: "provider_usage_mode_assisted" };
    }
    try {
      const resolved = await resolveCodingProviderKey(
        pool,
        {
          orgId: params.orgId,
          providerAccountId: acct.id,
          defaultApiKey: null,
          defaultBudgetOrg: null,
        },
        resolverDeps,
      );
      return { ok: true, resolved };
    } catch {
      return { ok: false, reason: "provider_key_unavailable" };
    }
  }

  // No explicit providerAccountId: look up org's own Anthropic accounts first (never cross-org).
  const orgAccts = await pool.query<{
    id: string;
    usage_mode: string;
    license_status: string;
    secret_ref: string | null;
  }>(
    `SELECT id, usage_mode, license_status, secret_ref
       FROM provider_accounts
      WHERE org_id = $1 AND provider = 'anthropic' AND archived_at IS NULL
      ORDER BY (usage_mode = 'api') DESC, created_at ASC`,
    [params.orgId],
  );

  const usableApiAcct = orgAccts.rows.find(
    (a) => a.usage_mode === "api" && a.license_status === "approved" && a.secret_ref !== null,
  );
  if (usableApiAcct) {
    try {
      const resolved = await resolveCodingProviderKey(
        pool,
        {
          orgId: params.orgId,
          providerAccountId: usableApiAcct.id,
          defaultApiKey: null,
          defaultBudgetOrg: null,
        },
        resolverDeps,
      );
      return { ok: true, resolved };
    } catch {
      return { ok: false, reason: "provider_key_unavailable" };
    }
  }

  if (orgAccts.rows.some((a) => a.usage_mode !== "api")) {
    return { ok: false, reason: "provider_usage_mode_assisted" };
  }

  try {
    const resolved = await resolveCodingProviderKey(
      pool,
      {
        orgId: params.orgId,
        providerAccountId: null,
        defaultApiKey: params.defaultApiKey,
        defaultBudgetOrg: params.defaultBudgetOrg,
      },
      resolverDeps,
    );
    return { ok: true, resolved };
  } catch {
    return { ok: false, reason: "provider_key_unavailable" };
  }
}
