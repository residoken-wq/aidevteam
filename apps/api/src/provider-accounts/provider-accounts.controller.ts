import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  looksLikeSecret,
  ProviderAccountCreateSchema,
  ProviderAccountLicenseChangeSchema,
  ProviderAccountListQuerySchema,
  ProviderAccountSecretSetSchema,
  ProviderAccountUpdateSchema,
  ProviderAccountUsageModeChangeSchema,
  SECRET_REF_OPERATOR_ONLY_MESSAGE,
  SlugSchema,
  type ProviderAccount,
  type ProviderAccountSecretClearResponse,
  type ProviderAccountSecretSetResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import type { z } from "zod";
import { writeAudit } from "../audit";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission, RequireRecentStepUp } from "../rbac/decorators";
import { DB_POOL } from "../tokens";
import { parseOr422, rethrowConflict } from "../validation";
import { ProviderAccountSecretService } from "./provider-account-secret.service";
import { SECRET_STORE_PROVIDERS } from "../providers/provider-secrets";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  slug: string;
  name: string;
  provider: ProviderAccount["provider"];
  usage_mode: ProviderAccount["usageMode"];
  has_secret_ref: boolean;
  key_hint: string | null;
  description: string | null;
  license_status: ProviderAccount["licenseStatus"];
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
}

const COLUMNS =
  "id, slug, name, provider, usage_mode, (secret_ref IS NOT NULL) AS has_secret_ref, (SELECT ps.key_hint FROM provider_secrets ps WHERE ps.provider_account_id = provider_accounts.id AND ps.org_id = provider_accounts.org_id) AS key_hint, description, license_status, created_at, updated_at, archived_at";

const toDto = (r: Row): ProviderAccount => ({
  slug: r.slug,
  name: r.name,
  provider: r.provider,
  usageMode: r.usage_mode,
  secretRefStatus: r.has_secret_ref ? "configured" : "missing",
  keyHint: r.key_hint ?? null,
  description: r.description,
  licenseStatus: r.license_status,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  archivedAt: r.archived_at ? r.archived_at.toISOString() : null,
});

/**
 * Provider accounts of the session's org (P2-07, MO-06b).
 * secret_ref is managed exclusively by Platform Operator via admin CLI; org API exposes only secretRefStatus ("configured" | "missing").
 * Same tenant rules as projects: every statement filters on the session org; other orgs → 404; archive only.
 */
@Controller("provider-accounts")
export class ProviderAccountsController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly providerAccountSecrets: ProviderAccountSecretService,
  ) {}

  @RequirePermission("provider_account:read")
  @Get()
  async list(@Req() req: Request, @Query() query: unknown): Promise<{ items: ProviderAccount[]; limit: number; offset: number }> {
    const q = parseOr422(ProviderAccountListQuerySchema, query);
    const r = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM provider_accounts
        WHERE org_id = $1 AND ($2::boolean OR archived_at IS NULL)
        ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`,
      [getOrg(req).orgId, q.archived === "true", q.limit, q.offset],
    );
    return { items: r.rows.map(toDto), limit: q.limit, offset: q.offset };
  }

  @RequirePermission("provider_account:read")
  @Get(":slug")
  async get(@Req() req: Request, @Param("slug") slug: string): Promise<ProviderAccount> {
    return toDto(await this.find(getOrg(req).orgId, slug));
  }

  @RequirePermission("provider_account:write")
  @Post()
  @HttpCode(201)
  async create(@Req() req: Request, @Body() body: unknown): Promise<ProviderAccount> {
    const input = await this.validate(req, ProviderAccountCreateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    let row: Row;
    try {
      const r = await this.pool.query<Row>(
        // GEM-2 (ADR-016 §3.2): only anthropic accounts start in `api` mode (unchanged behaviour). Every other
        // provider starts `assisted`, so a new google account cannot start an automated run until a Platform
        // Operator switches it to `api` (admin CLI `provider usage-mode set`).
        `INSERT INTO provider_accounts (org_id, slug, name, provider, description, created_by_user_id, usage_mode)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $4 = 'anthropic' THEN 'api' ELSE 'assisted' END) RETURNING ${COLUMNS}`,
        [org.orgId, input.slug, input.name, input.provider, input.description ?? null, actor.userId],
      );
      row = r.rows[0]!;
    } catch (err) {
      rethrowConflict(err, "provider_account_slug_taken");
    }
    await this.audit(req, "provider_account.created", row, { provider: row.provider });
    return toDto(row);
  }

  @RequirePermission("provider_account:write")
  @Patch(":slug")
  async update(@Req() req: Request, @Param("slug") slug: string, @Body() body: unknown): Promise<ProviderAccount> {
    const input = await this.validate(req, ProviderAccountUpdateSchema, body);
    const org = getOrg(req);
    const current = await this.find(org.orgId, slug);
    if (current.archived_at) throw new ConflictException({ statusCode: 409, message: "provider_account_archived" });
    const r = await this.pool.query<Row>(
      `UPDATE provider_accounts
          SET name = COALESCE($3, name),
              description = CASE WHEN $4::boolean THEN $5 ELSE description END,
              updated_at = now()
        WHERE org_id = $1 AND id = $2 AND archived_at IS NULL
        RETURNING ${COLUMNS}`,
      [org.orgId, current.id, input.name ?? null, input.description !== undefined, input.description ?? null],
    );
    const row = r.rows[0];
    if (!row) throw new ConflictException({ statusCode: 409, message: "provider_account_archived" });
    await this.audit(req, "provider_account.updated", row, { fields: Object.keys(input).sort().join(",") });
    return toDto(row);
  }

  @RequirePermission("provider_account:license")
  @Post(":slug/license")
  @HttpCode(200)
  async changeLicense(@Req() req: Request, @Param("slug") slug: string, @Body() body: unknown): Promise<ProviderAccount> {
    const input = parseOr422(ProviderAccountLicenseChangeSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const found = await this.find(org.orgId, slug);
    const client = await this.pool.connect();
    let updatedRow: Row;
    try {
      await client.query("BEGIN");
      // Re-read under a row lock so concurrent changes serialize and the audited "from" is the real previous value.
      const locked = await client.query<Row>(`SELECT ${COLUMNS} FROM provider_accounts WHERE org_id = $1 AND id = $2 FOR UPDATE`, [
        org.orgId,
        found.id,
      ]);
      const current = locked.rows[0];
      if (!current) throw new NotFoundException();
      if (current.archived_at) throw new ConflictException({ statusCode: 409, message: "provider_account_archived" });
      if (current.license_status === input.licenseStatus) {
        await client.query("COMMIT");
        return toDto(current);
      }
      const r = await client.query<Row>(
        `UPDATE provider_accounts
            SET license_status = $3,
                license_status_changed_at = now(),
                license_status_changed_by_user_id = $4,
                updated_at = now()
          WHERE org_id = $1 AND id = $2 AND archived_at IS NULL
          RETURNING ${COLUMNS}`,
        [org.orgId, current.id, input.licenseStatus, actor.userId],
      );
      const row = r.rows[0];
      if (!row) throw new ConflictException({ statusCode: 409, message: "provider_account_archived" });
      updatedRow = row;
      await writeAudit(client as unknown as Pool, {
        action: "provider_account.license_status_changed",
        orgId: org.orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "provider_account",
        targetId: row.id,
        metadata: { from: current.license_status, to: input.licenseStatus },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return toDto(updatedRow);
  }

  @RequirePermission("provider_account:write")
  @Post(":slug/archive")
  @HttpCode(200)
  async archive(@Req() req: Request, @Param("slug") slug: string): Promise<ProviderAccount> {
    const org = getOrg(req);
    const current = await this.find(org.orgId, slug);
    const r = await this.pool.query<Row>(
      `UPDATE provider_accounts SET archived_at = now(), updated_at = now()
        WHERE org_id = $1 AND id = $2 AND archived_at IS NULL RETURNING ${COLUMNS}`,
      [org.orgId, current.id],
    );
    const row = r.rows[0];
    if (!row) throw new ConflictException({ statusCode: 409, message: "provider_account_already_archived" });
    await this.audit(req, "provider_account.archived", row, {});
    return toDto(row);
  }

  /** Write-only endpoint to set or rotate an encrypted API key for an api-mode Anthropic/Google account (SEC-3/GEM-3, requires passkey step-up). */
  @RequirePermission("provider_secret:write")
  @RequireRecentStepUp()
  @Put(":id/secret")
  @HttpCode(200)
  async setSecret(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<ProviderAccountSecretSetResponse> {
    const input = parseOr422(ProviderAccountSecretSetSchema, body);
    const org = getOrg(req);
    return this.providerAccountSecrets.setSecret({
      orgId: org.orgId,
      orgSlug: org.orgSlug,
      accountIdOrSlug: id,
      apiKey: input.apiKey,
      actorGithubUserId: getAuth(req).githubUserId,
    });
  }

  /** Clear an encrypted API key for an Anthropic/Google account (SEC-3/GEM-3, requires passkey step-up). */
  @RequirePermission("provider_secret:write")
  @RequireRecentStepUp()
  @Delete(":id/secret")
  @HttpCode(200)
  async clearSecret(@Req() req: Request, @Param("id") id: string): Promise<ProviderAccountSecretClearResponse> {
    const org = getOrg(req);
    return this.providerAccountSecrets.clearSecret({
      orgId: org.orgId,
      orgSlug: org.orgSlug,
      accountIdOrSlug: id,
      actorGithubUserId: getAuth(req).githubUserId,
    });
  }

  /** Switch usageMode (api | assisted) for a provider account (GEM-5, org_admin + passkey step-up). */
  @RequirePermission("provider_account:usage_mode")
  @RequireRecentStepUp()
  @Put(":id/usage-mode")
  @HttpCode(200)
  async changeUsageMode(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<ProviderAccount> {
    const input = parseOr422(ProviderAccountUsageModeChangeSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const found = await this.findByIdOrSlug(this.pool, org.orgId, id, false);
    const client = await this.pool.connect();
    let updatedRow: Row;
    try {
      await client.query("BEGIN");
      const current = await this.findByIdOrSlug(client as unknown as Pool, org.orgId, found.id, true);
      if (current.archived_at !== null) {
        throw new UnprocessableEntityException({ statusCode: 422, message: "account_archived" });
      }
      if (input.usageMode === "api" && !SECRET_STORE_PROVIDERS.has(current.provider)) {
        throw new UnprocessableEntityException({ statusCode: 422, message: "provider_mismatch" });
      }
      if (current.usage_mode === input.usageMode) {
        await client.query("COMMIT");
        return toDto(current);
      }
      const r = await client.query<Row>(
        `UPDATE provider_accounts
            SET usage_mode = $3,
                updated_at = now()
          WHERE org_id = $1 AND id = $2 AND archived_at IS NULL
          RETURNING ${COLUMNS}`,
        [org.orgId, current.id, input.usageMode],
      );
      const row = r.rows[0];
      if (!row) {
        throw new UnprocessableEntityException({ statusCode: 422, message: "account_archived" });
      }
      updatedRow = row;
      await writeAudit(client, {
        action: "provider.usage_mode_set",
        orgId: org.orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "provider_account",
        targetId: row.id,
        metadata: {
          account_id: row.id,
          provider: row.provider,
          from: current.usage_mode,
          to: input.usageMode,
        },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    return toDto(updatedRow);
  }

  /** Reject secretRef in org API (operator-only via admin CLI); audit if a credential-like value was pasted. */
  private async validate<S extends z.ZodType>(req: Request, schema: S, body: unknown): Promise<z.output<S>> {
    if (typeof body === "object" && body !== null && Object.prototype.hasOwnProperty.call(body, "secretRef")) {
      const rawSecretRef = (body as { secretRef?: unknown }).secretRef;
      const secretLike = typeof rawSecretRef === "string" && looksLikeSecret(rawSecretRef);
      if (secretLike) {
        const actor = getAuth(req);
        await writeAudit(this.pool, {
          action: "security.secret_like_rejected",
          orgId: getOrg(req).orgId,
          actorUserId: actor.userId,
          actorGithubUserId: actor.githubUserId,
          targetType: "provider_account",
          metadata: { field: "secretRef" },
        });
      }
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: [
          {
            path: "secretRef",
            message: SECRET_REF_OPERATOR_ONLY_MESSAGE,
            problem: secretLike ? "secret_like" : "operator_only",
          },
        ],
      });
    }
    return parseOr422(schema, body);
  }

  private async audit(req: Request, action: string, row: Row, extra: Record<string, string>): Promise<void> {
    const actor = getAuth(req);
    await writeAudit(this.pool, {
      action,
      orgId: getOrg(req).orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "provider_account",
      targetId: row.id,
      metadata: { slug: row.slug, ...extra },
    });
  }

  private async find(orgId: string, slug: string): Promise<Row> {
    if (!SlugSchema.safeParse(slug).success) throw new NotFoundException();
    const r = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM provider_accounts WHERE org_id = $1 AND slug = $2`, [orgId, slug]);
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  private async findByIdOrSlug(
    db: Pool,
    orgId: string,
    idOrSlug: string,
    forUpdate: boolean,
  ): Promise<Row> {
    const lockClause = forUpdate ? " FOR UPDATE" : "";
    let r;
    if (UUID_RE.test(idOrSlug)) {
      r = await db.query<Row>(
        `SELECT ${COLUMNS} FROM provider_accounts WHERE org_id = $1 AND id = $2${lockClause}`,
        [orgId, idOrSlug],
      );
    } else if (SlugSchema.safeParse(idOrSlug).success) {
      r = await db.query<Row>(
        `SELECT ${COLUMNS} FROM provider_accounts WHERE org_id = $1 AND slug = $2${lockClause}`,
        [orgId, idOrSlug],
      );
    } else {
      throw new NotFoundException();
    }
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }
}
