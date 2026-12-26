import {
  SlugSchema,
  type ProviderAccountSecretClearResponse,
  type ProviderAccountSecretSetResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { AppConfig } from "../config";
import { ProviderSecretNotificationService } from "../providers/provider-secret-notifications";
import {
  clearProviderSecret,
  ProviderSecretStoreError,
  SECRET_STORE_PROVIDERS,
  setProviderSecret,
} from "../providers/provider-secrets";
import { APP_CONFIG, DB_POOL } from "../tokens";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AccountLookupRow {
  id: string;
  slug: string;
  provider: string;
  usage_mode: string;
  license_status: string;
  archived_at: Date | null;
}

/**
 * Shared service for org-scoped and platform-scoped write-only provider API key operations (SEC-3).
 * Never returns, logs, or audits plaintext keys.
 */
@Injectable()
export class ProviderAccountSecretService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly notifier: ProviderSecretNotificationService,
  ) {}

  async setSecret(params: {
    orgId: string;
    orgSlug: string;
    accountIdOrSlug: string;
    apiKey: string;
    actorGithubUserId: number;
  }): Promise<ProviderAccountSecretSetResponse> {
    const acct = await this.resolveAccount(params.orgId, params.accountIdOrSlug);
    if (!SECRET_STORE_PROVIDERS.has(acct.provider)) {
      throw new UnprocessableEntityException({ statusCode: 422, message: "provider_mismatch" });
    }
    if (acct.usage_mode !== "api") {
      throw new UnprocessableEntityException({ statusCode: 422, message: "usage_mode_assisted" });
    }
    if (acct.archived_at !== null) {
      throw new UnprocessableEntityException({ statusCode: 422, message: "account_archived" });
    }
    if (acct.license_status !== "approved") {
      throw new UnprocessableEntityException({ statusCode: 422, message: "license_not_approved" });
    }

    let result;
    try {
      result = await setProviderSecret(
        this.pool,
        {
          orgId: params.orgId,
          providerAccountId: acct.id,
          apiKey: params.apiKey,
          actorGithubUserId: params.actorGithubUserId,
        },
        this.config.providerSecretKek ? { kekConfig: this.config.providerSecretKek } : undefined,
      );
    } catch (err) {
      this.rethrowStoreError(err);
    }

    await this.notifier.notifyKeyChanged({
      orgId: params.orgId,
      orgSlug: params.orgSlug,
      accountId: acct.id,
      accountSlug: acct.slug,
      provider: acct.provider,
      action: result.action,
      keyHint: result.keyHint,
      actorGithubUserId: params.actorGithubUserId,
      occurredAt: result.updatedAt,
    });

    return {
      status: result.status,
      keyHint: result.keyHint,
      kekVersion: result.kekVersion,
      updatedAt: result.updatedAt,
    };
  }

  async clearSecret(params: {
    orgId: string;
    orgSlug: string;
    accountIdOrSlug: string;
    actorGithubUserId: number;
  }): Promise<ProviderAccountSecretClearResponse> {
    const acct = await this.resolveAccount(params.orgId, params.accountIdOrSlug);
    if (!SECRET_STORE_PROVIDERS.has(acct.provider)) {
      throw new UnprocessableEntityException({ statusCode: 422, message: "provider_mismatch" });
    }
    if (acct.archived_at !== null) {
      throw new UnprocessableEntityException({ statusCode: 422, message: "account_archived" });
    }

    try {
      await clearProviderSecret(this.pool, {
        orgId: params.orgId,
        providerAccountId: acct.id,
        actorGithubUserId: params.actorGithubUserId,
      });
    } catch (err) {
      this.rethrowStoreError(err);
    }

    await this.notifier.notifyKeyChanged({
      orgId: params.orgId,
      orgSlug: params.orgSlug,
      accountId: acct.id,
      accountSlug: acct.slug,
      provider: acct.provider,
      action: "provider.secret_cleared",
      keyHint: null,
      actorGithubUserId: params.actorGithubUserId,
      occurredAt: new Date().toISOString(),
    });

    return { status: "missing" };
  }

  private async resolveAccount(orgId: string, idOrSlug: string): Promise<AccountLookupRow> {
    let r;
    if (UUID_RE.test(idOrSlug)) {
      r = await this.pool.query<AccountLookupRow>(
        `SELECT id, slug, provider, usage_mode, license_status, archived_at
           FROM provider_accounts
          WHERE org_id = $1 AND id = $2`,
        [orgId, idOrSlug],
      );
    } else if (SlugSchema.safeParse(idOrSlug).success) {
      r = await this.pool.query<AccountLookupRow>(
        `SELECT id, slug, provider, usage_mode, license_status, archived_at
           FROM provider_accounts
          WHERE org_id = $1 AND slug = $2`,
        [orgId, idOrSlug],
      );
    } else {
      throw new NotFoundException();
    }
    if (!r.rows[0]) {
      throw new NotFoundException();
    }
    return r.rows[0];
  }

  private rethrowStoreError(err: unknown): never {
    if (err instanceof ProviderSecretStoreError) {
      if (err.code === "account_not_found") {
        throw new NotFoundException();
      }
      if (err.code === "secret_store_unavailable") {
        throw new ServiceUnavailableException({
          statusCode: 503,
          message: "secret_store_unavailable",
        });
      }
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: err.code,
      });
    }
    throw err;
  }
}
