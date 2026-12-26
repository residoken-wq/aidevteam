import {
  encryptProviderSecret,
  kekConfigFromEnv,
  loadKekStore,
  type KekLoaderFs,
  type KekStore,
  type KekStoreConfig,
  type Pool,
} from "@aidevteam/db";
import { writeAudit } from "../audit";

/**
 * Internal service functions for storing and clearing envelope-encrypted provider API keys
 * in `provider_secrets` (SEC-1, ADR-015 §2.1, §2.5). GEM-2 (ADR-016 §3.2): `google` accounts are accepted too,
 * but a key is only stored for an account with `usage_mode = 'api'`.
 *
 * Security invariants:
 * - Transactionally verifies `WHERE id = $1 AND org_id = $2` (`provider` in `anthropic`/`google`,
 *   `license_status = 'approved'` and `usage_mode = 'api'` for set, not archived).
 * - Never returns, logs, or audits plaintext `apiKey`, DEK, KEK, or ciphertext.
 * - UNVERIFIED: Anthropic API key prefix is NOT enforced here because live Anthropic docs were not
 *   queried in this environment; validates length and printable non-whitespace ASCII only.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_PROVIDER_API_KEY_LENGTH = 16;
export const MAX_PROVIDER_API_KEY_LENGTH = 512;
const PRINTABLE_ASCII_NO_SPACE_RE = /^[\x21-\x7e]+$/;
/** Providers whose keys the encrypted store holds (GEM-2 adds `google` for the Gemini API, ADR-016 §3.2). */
export const SECRET_STORE_PROVIDERS: ReadonlySet<string> = new Set(["anthropic", "google"]);

export type ProviderSecretStoreErrorCode =
  | "invalid_identifier"
  | "invalid_actor"
  | "invalid_api_key"
  | "secret_store_unavailable"
  | "account_not_found"
  | "provider_mismatch"
  | "usage_mode_assisted"
  | "license_not_approved"
  | "account_archived";

export class ProviderSecretStoreError extends Error {
  constructor(
    public readonly code: ProviderSecretStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProviderSecretStoreError";
  }
}

export interface ProviderSecretStoreDeps {
  readonly kekStore?: KekStore;
  readonly kekConfig?: KekStoreConfig;
  readonly env?: NodeJS.ProcessEnv;
  readonly kekFs?: KekLoaderFs;
  readonly platform?: NodeJS.Platform;
}

export interface SetProviderSecretInput {
  readonly orgId: string;
  readonly providerAccountId: string;
  readonly apiKey: string;
  readonly actorGithubUserId: number;
}

export interface SetProviderSecretResult {
  readonly secretId: string;
  readonly accountId: string;
  readonly orgId: string;
  readonly provider: string;
  readonly status: "configured";
  readonly keyHint: string;
  readonly kekVersion: number;
  readonly updatedAt: string;
  readonly action: "provider.secret_set" | "provider.secret_rotated";
}

export interface ClearProviderSecretInput {
  readonly orgId: string;
  readonly providerAccountId: string;
  readonly actorGithubUserId: number;
}

export interface ClearProviderSecretResult {
  readonly accountId: string;
  readonly orgId: string;
  readonly provider: string;
  readonly status: "missing";
  readonly clearedSecretId: string | null;
}

/**
 * Validate raw API key length and character set without echoing the value in any error.
 * UNVERIFIED: does not enforce an Anthropic prefix (see module header).
 */
export function validateProviderApiKey(apiKey: string): void {
  if (
    typeof apiKey !== "string" ||
    apiKey.length < MIN_PROVIDER_API_KEY_LENGTH ||
    apiKey.length > MAX_PROVIDER_API_KEY_LENGTH ||
    !PRINTABLE_ASCII_NO_SPACE_RE.test(apiKey)
  ) {
    throw new ProviderSecretStoreError("invalid_api_key", "invalid_api_key");
  }
}

function resolveKekConfig(deps?: ProviderSecretStoreDeps): KekStoreConfig {
  if (deps?.kekConfig) return deps.kekConfig;
  return kekConfigFromEnv(deps?.env ?? process.env);
}

export async function setProviderSecret(
  pool: Pool,
  input: SetProviderSecretInput,
  deps?: ProviderSecretStoreDeps,
): Promise<SetProviderSecretResult> {
  if (!UUID_RE.test(input.orgId) || !UUID_RE.test(input.providerAccountId)) {
    throw new ProviderSecretStoreError("invalid_identifier", "invalid_identifier");
  }
  if (!Number.isSafeInteger(input.actorGithubUserId) || input.actorGithubUserId <= 0) {
    throw new ProviderSecretStoreError("invalid_actor", "invalid_actor");
  }
  validateProviderApiKey(input.apiKey);

  const ownsStore = deps?.kekStore === undefined;
  const kekStore =
    deps?.kekStore ??
    loadKekStore(resolveKekConfig(deps), {
      fs: deps?.kekFs,
      platform: deps?.platform,
    });

  try {
    const currentKek = kekStore.getCurrent();
    if (!currentKek) {
      throw new ProviderSecretStoreError("secret_store_unavailable", "secret_store_unavailable");
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const acctRes = await client.query<{
        id: string;
        provider: string;
        license_status: string;
        archived_at: Date | null;
        usage_mode: string;
      }>(
        `SELECT id, provider, license_status, archived_at, usage_mode
           FROM provider_accounts
          WHERE id = $1 AND org_id = $2
          FOR UPDATE`,
        [input.providerAccountId, input.orgId],
      );
      const acct = acctRes.rows[0];
      if (!acct) {
        throw new ProviderSecretStoreError("account_not_found", "account_not_found");
      }
      if (!SECRET_STORE_PROVIDERS.has(acct.provider)) {
        throw new ProviderSecretStoreError("provider_mismatch", "provider_mismatch");
      }
      if (acct.usage_mode !== "api") {
        throw new ProviderSecretStoreError("usage_mode_assisted", "usage_mode_assisted");
      }
      if (acct.license_status !== "approved") {
        throw new ProviderSecretStoreError("license_not_approved", "license_not_approved");
      }
      if (acct.archived_at !== null) {
        throw new ProviderSecretStoreError("account_archived", "account_archived");
      }

      const existingRes = await client.query<{ id: string }>(
        `SELECT id
           FROM provider_secrets
          WHERE provider_account_id = $1 AND org_id = $2
          FOR UPDATE`,
        [input.providerAccountId, input.orgId],
      );
      const existing = existingRes.rows[0] ?? null;

      const encrypted = encryptProviderSecret({
        plaintext: input.apiKey,
        orgId: input.orgId,
        providerAccountId: input.providerAccountId,
        kekVersion: currentKek.version,
        kek: currentKek.kek,
      });
      const keyHint = input.apiKey.slice(-4);

      let secretRow: {
        id: string;
        key_hint: string;
        kek_version: number;
        created_at: Date;
        rotated_at: Date | null;
      };

      if (existing) {
        const updated = await client.query<typeof secretRow>(
          `UPDATE provider_secrets
              SET ciphertext = $3,
                  nonce = $4,
                  auth_tag = $5,
                  wrapped_dek = $6,
                  kek_version = $7,
                  key_hint = $8,
                  created_by_github_user_id = $9,
                  rotated_at = now()
            WHERE id = $1 AND org_id = $2
            RETURNING id, key_hint, kek_version, created_at, rotated_at`,
          [
            existing.id,
            input.orgId,
            encrypted.ciphertext,
            encrypted.nonce,
            encrypted.authTag,
            encrypted.wrappedDek,
            encrypted.kekVersion,
            keyHint,
            input.actorGithubUserId,
          ],
        );
        secretRow = updated.rows[0]!;
      } else {
        const inserted = await client.query<typeof secretRow>(
          `INSERT INTO provider_secrets (
             org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek,
             kek_version, key_hint, created_by_github_user_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id, key_hint, kek_version, created_at, rotated_at`,
          [
            input.orgId,
            input.providerAccountId,
            encrypted.ciphertext,
            encrypted.nonce,
            encrypted.authTag,
            encrypted.wrappedDek,
            encrypted.kekVersion,
            keyHint,
            input.actorGithubUserId,
          ],
        );
        secretRow = inserted.rows[0]!;
      }

      const secretRef = `db:${secretRow.id}`;
      await client.query(
        `UPDATE provider_accounts
            SET secret_ref = $3,
                updated_at = now()
          WHERE id = $1 AND org_id = $2`,
        [input.providerAccountId, input.orgId, secretRef],
      );

      const action = existing ? "provider.secret_rotated" : "provider.secret_set";
      await writeAudit(client as unknown as Pool, {
        action,
        orgId: input.orgId,
        actorGithubUserId: input.actorGithubUserId,
        targetType: "provider_account",
        targetId: input.providerAccountId,
        metadata: {
          account_id: input.providerAccountId,
          provider: acct.provider,
          key_hint: secretRow.key_hint,
          kek_version: secretRow.kek_version,
        },
      });

      await client.query("COMMIT");

      return {
        secretId: secretRow.id,
        accountId: input.providerAccountId,
        orgId: input.orgId,
        provider: acct.provider,
        status: "configured",
        keyHint: secretRow.key_hint,
        kekVersion: secretRow.kek_version,
        updatedAt: (secretRow.rotated_at ?? secretRow.created_at).toISOString(),
        action,
      };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } finally {
    if (ownsStore) {
      kekStore.destroy();
    }
  }
}

export async function clearProviderSecret(
  pool: Pool,
  input: ClearProviderSecretInput,
): Promise<ClearProviderSecretResult> {
  if (!UUID_RE.test(input.orgId) || !UUID_RE.test(input.providerAccountId)) {
    throw new ProviderSecretStoreError("invalid_identifier", "invalid_identifier");
  }
  if (!Number.isSafeInteger(input.actorGithubUserId) || input.actorGithubUserId <= 0) {
    throw new ProviderSecretStoreError("invalid_actor", "invalid_actor");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const acctRes = await client.query<{
      id: string;
      provider: string;
      archived_at: Date | null;
    }>(
      `SELECT id, provider, archived_at
         FROM provider_accounts
        WHERE id = $1 AND org_id = $2
        FOR UPDATE`,
      [input.providerAccountId, input.orgId],
    );
    const acct = acctRes.rows[0];
    if (!acct) {
      throw new ProviderSecretStoreError("account_not_found", "account_not_found");
    }
    if (!SECRET_STORE_PROVIDERS.has(acct.provider)) {
      throw new ProviderSecretStoreError("provider_mismatch", "provider_mismatch");
    }
    if (acct.archived_at !== null) {
      throw new ProviderSecretStoreError("account_archived", "account_archived");
    }

    const deletedRes = await client.query<{
      id: string;
      key_hint: string;
      kek_version: number;
    }>(
      `DELETE FROM provider_secrets
        WHERE provider_account_id = $1 AND org_id = $2
        RETURNING id, key_hint, kek_version`,
      [input.providerAccountId, input.orgId],
    );
    const deleted = deletedRes.rows[0] ?? null;

    await client.query(
      `UPDATE provider_accounts
          SET secret_ref = NULL,
              updated_at = now()
        WHERE id = $1 AND org_id = $2`,
      [input.providerAccountId, input.orgId],
    );

    await writeAudit(client as unknown as Pool, {
      action: "provider.secret_cleared",
      orgId: input.orgId,
      actorGithubUserId: input.actorGithubUserId,
      targetType: "provider_account",
      targetId: input.providerAccountId,
      metadata: {
        account_id: input.providerAccountId,
        provider: acct.provider,
        key_hint: deleted?.key_hint ?? null,
        kek_version: deleted?.kek_version ?? null,
      },
    });

    await client.query("COMMIT");

    return {
      accountId: input.providerAccountId,
      orgId: input.orgId,
      provider: acct.provider,
      status: "missing",
      clearedSecretId: deleted?.id ?? null,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
