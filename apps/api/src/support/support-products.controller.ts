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
  Query,
  Req,
} from "@nestjs/common";
import {
  SlugSchema,
  SupportEnvironmentSchema,
  SupportProductCreateSchema,
  SupportProductEnvironmentCreateSchema,
  SupportProductEnvironmentUpdateSchema,
  SupportProductListQuerySchema,
  SupportProductReleaseCreateSchema,
  SupportProductReleaseListQuerySchema,
  SupportProductUpdateSchema,
  type SupportEnvironment,
  type SupportProduct,
  type SupportProductEnvironment,
  type SupportProductEnvironmentDeleteResponse,
  type SupportProductEnvironmentListResponse,
  type SupportProductListResponse,
  type SupportProductRelease,
  type SupportProductReleaseListResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { writeAudit } from "../audit";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { DB_POOL } from "../tokens";
import { parseOr422, rethrowConflict } from "../validation";

interface ProjectLookupRow {
  id: string;
  slug: string;
  archived_at: Date | null;
}

interface ProductRow {
  id: string;
  project_id: string;
  project_slug: string;
  product_slug: string;
  display_name: string;
  status: SupportProduct["status"];
  created_at: Date;
  updated_at: Date;
}

interface EnvironmentRow {
  id: string;
  product_id: string;
  environment: SupportEnvironment;
  allowed_origins: string[];
  publishable_key_id: string;
  identity_verification_secret_ref: string;
  created_at: Date;
  updated_at: Date;
}

interface ReleaseRow {
  id: string;
  environment: SupportEnvironment;
  release_version: string;
  target_sha: string;
  release_manifest_digest: string | null;
  deployed_at: Date;
  created_at: Date;
}

const PRODUCT_SELECT = `SELECT sp.id, sp.project_id, p.slug AS project_slug, sp.product_slug,
                               sp.display_name, sp.status, sp.created_at, sp.updated_at
                          FROM support_products sp
                          JOIN projects p ON p.id = sp.project_id AND p.org_id = sp.org_id`;

const ENV_COLUMNS =
  "id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref, created_at, updated_at";

const toProductDto = (r: ProductRow): SupportProduct => ({
  id: r.id,
  project_slug: r.project_slug,
  product_slug: r.product_slug,
  display_name: r.display_name,
  status: r.status,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

const toEnvDto = (r: EnvironmentRow): SupportProductEnvironment => ({
  id: r.id,
  environment: r.environment,
  allowed_origins: r.allowed_origins,
  publishable_key_id: r.publishable_key_id,
  identity_verification_secret_ref: r.identity_verification_secret_ref,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

const toReleaseDto = (r: ReleaseRow): SupportProductRelease => ({
  id: r.id,
  environment: r.environment,
  release_version: r.release_version,
  target_sha: r.target_sha,
  release_manifest_digest: r.release_manifest_digest,
  deployed_at: r.deployed_at.toISOString(),
  created_at: r.created_at.toISOString(),
});

function generatePublishableKeyId(env: SupportEnvironment): string {
  const prefix = env === "staging" ? "pk_stg_" : "pk_prd_";
  return `${prefix}${randomBytes(16).toString("hex")}`;
}

/**
 * Operator CRUD for Support Product Registry (P8-02A).
 * Org scope comes strictly from session (getOrg); cross-org resources return 404.
 * Secret refs are stored and displayed as refs only — never resolved here.
 */
@Controller()
export class SupportProductsController {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  @RequirePermission("support_product:read")
  @Get("support/products")
  async listProducts(@Req() req: Request, @Query() query: unknown): Promise<SupportProductListResponse> {
    const q = parseOr422(SupportProductListQuerySchema, query);
    const org = getOrg(req);
    const r = await this.pool.query<ProductRow>(
      `${PRODUCT_SELECT}
        WHERE sp.org_id = $1 AND ($2::boolean OR sp.status <> 'archived')
        ORDER BY sp.created_at DESC, sp.id
        LIMIT $3 OFFSET $4`,
      [org.orgId, q.include_archived === "true", q.limit, q.offset],
    );
    return { items: r.rows.map(toProductDto), limit: q.limit, offset: q.offset };
  }

  @RequirePermission("support_product:read")
  @Get("projects/:slug/support-product")
  async getProduct(@Req() req: Request, @Param("slug") slug: string): Promise<SupportProduct> {
    const org = getOrg(req);
    const project = await this.findProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    return toProductDto(product);
  }

  @RequirePermission("support_product:write")
  @Post("projects/:slug/support-product")
  @HttpCode(201)
  async createProduct(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<SupportProduct> {
    const input = parseOr422(SupportProductCreateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);

    let createdId: string;
    try {
      const r = await this.pool.query<{ id: string }>(
        `INSERT INTO support_products (org_id, project_id, product_slug, display_name, status)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [org.orgId, project.id, input.product_slug, input.display_name, input.status ?? "active"],
      );
      createdId = r.rows[0]!.id;
    } catch (err) {
      rethrowConflict(err, "support_product_already_exists");
    }

    const row = await this.findProductById(org.orgId, createdId);
    await writeAudit(this.pool, {
      action: "support_product.created",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product",
      targetId: row.id,
      metadata: {
        projectSlug: row.project_slug,
        productSlug: row.product_slug,
        status: row.status,
      },
    });
    return toProductDto(row);
  }

  @RequirePermission("support_product:write")
  @Patch("projects/:slug/support-product")
  async updateProduct(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<SupportProduct> {
    const input = parseOr422(SupportProductUpdateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const current = await this.findProductByProject(org.orgId, project.id);
    if (current.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }

    await this.pool.query(
      `UPDATE support_products
          SET display_name = COALESCE($3, display_name),
              status = COALESCE($4, status),
              updated_at = now()
        WHERE org_id = $1 AND id = $2 AND status <> 'archived'`,
      [org.orgId, current.id, input.display_name ?? null, input.status ?? null],
    );

    const updated = await this.findProductById(org.orgId, current.id);
    await writeAudit(this.pool, {
      action: "support_product.updated",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product",
      targetId: updated.id,
      metadata: {
        projectSlug: updated.project_slug,
        productSlug: updated.product_slug,
        fields: Object.keys(input).sort().join(","),
      },
    });
    return toProductDto(updated);
  }

  @RequirePermission("support_product:write")
  @Delete("projects/:slug/support-product")
  @HttpCode(200)
  async archiveProduct(@Req() req: Request, @Param("slug") slug: string): Promise<SupportProduct> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const current = await this.findProductByProject(org.orgId, project.id);
    if (current.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_already_archived" });
    }

    await this.pool.query(
      `UPDATE support_products
          SET status = 'archived', updated_at = now()
        WHERE org_id = $1 AND id = $2 AND status <> 'archived'`,
      [org.orgId, current.id],
    );

    const updated = await this.findProductById(org.orgId, current.id);
    await writeAudit(this.pool, {
      action: "support_product.archived",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product",
      targetId: updated.id,
      metadata: {
        projectSlug: updated.project_slug,
        productSlug: updated.product_slug,
      },
    });
    return toProductDto(updated);
  }

  @RequirePermission("support_product:read")
  @Get("projects/:slug/support-product/environments")
  async listEnvironments(
    @Req() req: Request,
    @Param("slug") slug: string,
  ): Promise<SupportProductEnvironmentListResponse> {
    const org = getOrg(req);
    const project = await this.findProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    const r = await this.pool.query<EnvironmentRow>(
      `SELECT ${ENV_COLUMNS}
         FROM support_product_environments
        WHERE org_id = $1 AND product_id = $2
        ORDER BY environment ASC`,
      [org.orgId, product.id],
    );
    return { items: r.rows.map(toEnvDto) };
  }

  @RequirePermission("support_product:read")
  @Get("projects/:slug/support-product/environments/:env")
  async getEnvironment(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("env") envRaw: string,
  ): Promise<SupportProductEnvironment> {
    const org = getOrg(req);
    const project = await this.findProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    const envRow = await this.findEnvironment(org.orgId, product.id, envRaw);
    return toEnvDto(envRow);
  }

  @RequirePermission("support_product:write")
  @Post("projects/:slug/support-product/environments")
  @HttpCode(201)
  async createEnvironment(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<SupportProductEnvironment> {
    const input = await this.validateSecretInput(req, SupportProductEnvironmentCreateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }

    const publishableKeyId = generatePublishableKeyId(input.environment);
    let row: EnvironmentRow;
    try {
      const r = await this.pool.query<EnvironmentRow>(
        `INSERT INTO support_product_environments (
           org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING ${ENV_COLUMNS}`,
        [
          org.orgId,
          product.id,
          input.environment,
          input.allowed_origins,
          publishableKeyId,
          input.identity_verification_secret_ref,
        ],
      );
      row = r.rows[0]!;
    } catch (err) {
      rethrowConflict(err, "support_product_environment_already_exists");
    }

    await writeAudit(this.pool, {
      action: "support_product_environment.created",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product_environment",
      targetId: row.id,
      metadata: {
        productSlug: product.product_slug,
        environment: row.environment,
        publishableKeyId: row.publishable_key_id,
      },
    });
    return toEnvDto(row);
  }

  @RequirePermission("support_product:write")
  @Patch("projects/:slug/support-product/environments/:env")
  async updateEnvironment(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("env") envRaw: string,
    @Body() body: unknown,
  ): Promise<SupportProductEnvironment> {
    const input = await this.validateSecretInput(req, SupportProductEnvironmentUpdateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }
    const current = await this.findEnvironment(org.orgId, product.id, envRaw);

    const r = await this.pool.query<EnvironmentRow>(
      `UPDATE support_product_environments
          SET allowed_origins = COALESCE($3, allowed_origins),
              identity_verification_secret_ref = COALESCE($4, identity_verification_secret_ref),
              updated_at = now()
        WHERE org_id = $1 AND id = $2
        RETURNING ${ENV_COLUMNS}`,
      [
        org.orgId,
        current.id,
        input.allowed_origins ?? null,
        input.identity_verification_secret_ref ?? null,
      ],
    );
    const row = r.rows[0]!;
    await writeAudit(this.pool, {
      action: "support_product_environment.updated",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product_environment",
      targetId: row.id,
      metadata: {
        productSlug: product.product_slug,
        environment: row.environment,
        fields: Object.keys(input).sort().join(","),
      },
    });
    return toEnvDto(row);
  }

  @RequirePermission("support_product:write")
  @Delete("projects/:slug/support-product/environments/:env")
  @HttpCode(200)
  async deleteEnvironment(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("env") envRaw: string,
  ): Promise<SupportProductEnvironmentDeleteResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }
    const current = await this.findEnvironment(org.orgId, product.id, envRaw);

    try {
      await this.pool.query(
        "DELETE FROM support_product_environments WHERE org_id = $1 AND id = $2",
        [org.orgId, current.id],
      );
    } catch (err) {
      if (typeof err === "object" && err !== null && (err as { code?: string }).code === "23503") {
        throw new ConflictException({ statusCode: 409, message: "environment_in_use" });
      }
      throw err;
    }

    await writeAudit(this.pool, {
      action: "support_product_environment.deleted",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product_environment",
      targetId: current.id,
      metadata: {
        productSlug: product.product_slug,
        environment: current.environment,
      },
    });
    return { deleted: true };
  }

  @RequirePermission("support_product:read")
  @Get("projects/:slug/support-product/environments/:env/releases")
  async listReleases(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("env") envRaw: string,
    @Query() query: unknown,
  ): Promise<SupportProductReleaseListResponse> {
    const q = parseOr422(SupportProductReleaseListQuerySchema, query);
    const org = getOrg(req);
    const project = await this.findProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    const envRow = await this.findEnvironment(org.orgId, product.id, envRaw);

    const r = await this.pool.query<ReleaseRow>(
      `SELECT id, $4::text AS environment, release_version, target_sha, release_manifest_digest, deployed_at, created_at
         FROM support_product_releases
        WHERE org_id = $1 AND product_env_id = $2
        ORDER BY deployed_at DESC, id DESC
        LIMIT $3 OFFSET $5`,
      [org.orgId, envRow.id, q.limit, envRow.environment, q.offset],
    );
    return { items: r.rows.map(toReleaseDto), limit: q.limit, offset: q.offset };
  }

  @RequirePermission("support_product:write")
  @Post("projects/:slug/support-product/environments/:env/releases")
  @HttpCode(201)
  async registerRelease(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("env") envRaw: string,
    @Body() body: unknown,
  ): Promise<SupportProductRelease> {
    const input = parseOr422(SupportProductReleaseCreateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const project = await this.findWritableProject(org.orgId, slug);
    const product = await this.findProductByProject(org.orgId, project.id);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }
    const envRow = await this.findEnvironment(org.orgId, product.id, envRaw);

    let row: ReleaseRow;
    try {
      const r = await this.pool.query<ReleaseRow>(
        `INSERT INTO support_product_releases (
           org_id, project_id, product_id, product_env_id, release_version, target_sha, release_manifest_digest, deployed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, $9::text AS environment, release_version, target_sha, release_manifest_digest, deployed_at, created_at`,
        [
          org.orgId,
          project.id,
          product.id,
          envRow.id,
          input.release_version,
          input.target_sha,
          input.release_manifest_digest ?? null,
          input.deployed_at,
          envRow.environment,
        ],
      );
      row = r.rows[0]!;
    } catch (err) {
      rethrowConflict(err, "support_product_release_already_exists");
    }

    await writeAudit(this.pool, {
      action: "support_product_release.registered",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_product_release",
      targetId: row.id,
      metadata: {
        productSlug: product.product_slug,
        environment: envRow.environment,
        releaseVersion: row.release_version,
        targetSha: row.target_sha,
      },
    });
    return toReleaseDto(row);
  }

  private async validateSecretInput<S extends z.ZodType>(
    req: Request,
    schema: S,
    body: unknown,
  ): Promise<z.output<S>> {
    const r = schema.safeParse(body);
    if (!r.success) {
      const secretLike = r.error.issues.some(
        (i) => (i as { params?: { problem?: string } }).params?.problem === "secret_like",
      );
      if (secretLike) {
        const actor = getAuth(req);
        await writeAudit(this.pool, {
          action: "security.secret_like_rejected",
          orgId: getOrg(req).orgId,
          actorUserId: actor.userId,
          actorGithubUserId: actor.githubUserId,
          targetType: "support_product_environment",
          metadata: { field: "identity_verification_secret_ref" },
        });
      }
    }
    return parseOr422(schema, body);
  }

  private async findProject(orgId: string, slug: string): Promise<ProjectLookupRow> {
    if (!SlugSchema.safeParse(slug).success) throw new NotFoundException();
    const r = await this.pool.query<ProjectLookupRow>(
      "SELECT id, slug, archived_at FROM projects WHERE org_id = $1 AND slug = $2",
      [orgId, slug],
    );
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  private async findWritableProject(orgId: string, slug: string): Promise<ProjectLookupRow> {
    const project = await this.findProject(orgId, slug);
    if (project.archived_at) {
      throw new ConflictException({ statusCode: 409, message: "project_archived" });
    }
    return project;
  }

  private async findProductByProject(orgId: string, projectId: string): Promise<ProductRow> {
    const r = await this.pool.query<ProductRow>(
      `${PRODUCT_SELECT} WHERE sp.org_id = $1 AND sp.project_id = $2`,
      [orgId, projectId],
    );
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  private async findProductById(orgId: string, productId: string): Promise<ProductRow> {
    const r = await this.pool.query<ProductRow>(
      `${PRODUCT_SELECT} WHERE sp.org_id = $1 AND sp.id = $2`,
      [orgId, productId],
    );
    return r.rows[0]!;
  }

  private async findEnvironment(orgId: string, productId: string, envRaw: string): Promise<EnvironmentRow> {
    const parsedEnv = SupportEnvironmentSchema.safeParse(envRaw);
    if (!parsedEnv.success) throw new NotFoundException();
    const r = await this.pool.query<EnvironmentRow>(
      `SELECT ${ENV_COLUMNS}
         FROM support_product_environments
        WHERE org_id = $1 AND product_id = $2 AND environment = $3`,
      [orgId, productId, parsedEnv.data],
    );
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }
}
