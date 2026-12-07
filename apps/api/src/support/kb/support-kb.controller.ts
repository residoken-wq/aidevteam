import {
  computeKbContentSha256,
  redact,
  resolveReleaseVersion,
  SupportKbDocumentCreateSchema,
  SupportKbDocumentListQuerySchema,
  SupportKbSearchQuerySchema,
  type SupportKbDocument,
  type SupportKbDocumentListResponse,
  type SupportKbDocumentStatus,
  type SupportKbSearchResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Body } from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";
import { writeAudit } from "../../audit";
import { getAuth, getOrg } from "../../rbac/auth-context";
import { RequirePermission } from "../../rbac/decorators";
import { DB_POOL } from "../../tokens";
import { parseOr422 } from "../../validation";
import { KbRetrievalService } from "./kb-retrieval.service";

const UuidSchema = z.string().uuid();

interface ProductRow {
  id: string;
  status: string;
}

interface KbDocumentRow {
  id: string;
  product_id: string;
  doc_key: string;
  revision: number;
  title: string;
  body_markdown: string;
  content_sha256: string;
  status: SupportKbDocumentStatus;
  min_release_version: string | null;
  max_release_version: string | null;
  created_by: string;
  approved_by: string | null;
  approved_at: Date | null;
  created_at: Date;
}

const KB_DOC_COLUMNS = `id, product_id, doc_key, revision, title, body_markdown, content_sha256,
  status, min_release_version, max_release_version, created_by, approved_by, approved_at, created_at`;

const toDocDto = (r: KbDocumentRow): SupportKbDocument => ({
  id: r.id,
  product_id: r.product_id,
  doc_key: r.doc_key,
  revision: r.revision,
  title: r.title,
  body_markdown: r.body_markdown,
  content_sha256: r.content_sha256,
  status: r.status,
  min_release_version: r.min_release_version,
  max_release_version: r.max_release_version,
  created_by: Number(r.created_by),
  approved_by: r.approved_by === null ? null : Number(r.approved_by),
  approved_at: r.approved_at ? r.approved_at.toISOString() : null,
  created_at: r.created_at.toISOString(),
});

/**
 * Operator endpoints for product/version-scoped Support Knowledge Base (P8-03A).
 * Org scope comes strictly from session (getOrg); cross-org products/docs return 404.
 */
@Controller("support/products/:id/kb")
export class SupportKbController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly kbRetrieval: KbRetrievalService,
  ) {}

  @RequirePermission("support_product:write")
  @Post("documents")
  @HttpCode(201)
  async createDocument(
    @Req() req: Request,
    @Param("id") productId: string,
    @Body() body: unknown,
  ): Promise<SupportKbDocument> {
    const input = parseOr422(SupportKbDocumentCreateSchema, body);
    const org = getOrg(req);
    const actor = getAuth(req);
    const product = await this.findWritableProduct(org.orgId, productId);

    const titleHasSensitive = redact(input.title) !== input.title;
    const bodyHasSensitive = redact(input.body_markdown) !== input.body_markdown;
    if (titleHasSensitive || bodyHasSensitive) {
      const issues = [
        ...(titleHasSensitive
          ? [{ path: "title", message: "contains sensitive data", problem: "sensitive_data" }]
          : []),
        ...(bodyHasSensitive
          ? [{ path: "body_markdown", message: "contains sensitive data", problem: "sensitive_data" }]
          : []),
      ];
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "kb_content_contains_sensitive_data",
        issues,
      });
    }

    const contentSha256 = computeKbContentSha256(input.title, input.body_markdown);
    const client = await this.pool.connect();
    let created: KbDocumentRow;
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM support_products WHERE org_id = $1 AND id = $2 FOR UPDATE", [
        org.orgId,
        product.id,
      ]);
      const revRes = await client.query<{ next_rev: number }>(
        `SELECT COALESCE(MAX(revision), 0) + 1 AS next_rev
           FROM support_kb_documents
          WHERE org_id = $1 AND product_id = $2 AND doc_key = $3`,
        [org.orgId, product.id, input.doc_key],
      );
      const nextRevision = revRes.rows[0]!.next_rev;
      const insertRes = await client.query<KbDocumentRow>(
        `INSERT INTO support_kb_documents (
           org_id, product_id, doc_key, revision, title, body_markdown, content_sha256,
           status, min_release_version, max_release_version, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft', $8, $9, $10)
         RETURNING ${KB_DOC_COLUMNS}`,
        [
          org.orgId,
          product.id,
          input.doc_key,
          nextRevision,
          input.title,
          input.body_markdown,
          contentSha256,
          input.min_release_version ?? null,
          input.max_release_version ?? null,
          actor.githubUserId,
        ],
      );
      created = insertRes.rows[0]!;
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    await writeAudit(this.pool, {
      action: "support_kb_document.created",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_document",
      targetId: created.id,
      metadata: {
        productId: product.id,
        docKey: created.doc_key,
        revision: created.revision,
        contentSha256: created.content_sha256,
      },
    });
    return toDocDto(created);
  }

  @RequirePermission("support_product:read")
  @Get("documents")
  async listDocuments(
    @Req() req: Request,
    @Param("id") productId: string,
    @Query() query: unknown,
  ): Promise<SupportKbDocumentListResponse> {
    const q = parseOr422(SupportKbDocumentListQuerySchema, query);
    const org = getOrg(req);
    const product = await this.findProduct(org.orgId, productId);

    const params = [
      org.orgId,
      product.id,
      q.status ?? null,
      q.doc_key ?? null,
      q.limit,
      q.offset,
    ];

    const sql =
      q.latest_only === "true"
        ? `SELECT ${KB_DOC_COLUMNS}
             FROM (
               SELECT DISTINCT ON (doc_key) ${KB_DOC_COLUMNS}
                 FROM support_kb_documents
                WHERE org_id = $1
                  AND product_id = $2
                  AND ($3::text IS NULL OR status = $3)
                  AND ($4::text IS NULL OR doc_key = $4)
                ORDER BY doc_key ASC, revision DESC
             ) latest
            ORDER BY created_at DESC, doc_key ASC, revision DESC
            LIMIT $5 OFFSET $6`
        : `SELECT ${KB_DOC_COLUMNS}
             FROM support_kb_documents
            WHERE org_id = $1
              AND product_id = $2
              AND ($3::text IS NULL OR status = $3)
              AND ($4::text IS NULL OR doc_key = $4)
            ORDER BY doc_key ASC, revision DESC
            LIMIT $5 OFFSET $6`;

    const r = await this.pool.query<KbDocumentRow>(sql, params);
    return {
      items: r.rows.map(toDocDto),
      limit: q.limit,
      offset: q.offset,
    };
  }

  @RequirePermission("support_product:write")
  @Post("documents/:docId/approve")
  @HttpCode(200)
  async approveDocument(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("docId") docId: string,
  ): Promise<SupportKbDocument> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const product = await this.findWritableProduct(org.orgId, productId);
    const doc = await this.findDocument(org.orgId, product.id, docId);

    if (doc.status !== "draft") {
      throw new ConflictException({
        statusCode: 409,
        message: doc.status === "approved" ? "kb_document_already_approved" : "kb_document_archived",
      });
    }

    // Approving revision N supersedes (archives) older approved revisions of the same doc_key,
    // so retrieval never cites stale content. Approving an older draft while a newer revision
    // is already approved is rejected. Version-specific variants must use distinct doc_keys.
    const client = await this.pool.connect();
    let updated: KbDocumentRow;
    let supersededIds: string[];
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM support_products WHERE org_id = $1 AND id = $2 FOR UPDATE", [
        org.orgId,
        product.id,
      ]);
      const newer = await client.query<{ id: string }>(
        `SELECT id FROM support_kb_documents
          WHERE org_id = $1 AND product_id = $2 AND doc_key = $3
            AND status = 'approved' AND revision > $4
          LIMIT 1`,
        [org.orgId, product.id, doc.doc_key, doc.revision],
      );
      if (newer.rows[0]) {
        throw new ConflictException({ statusCode: 409, message: "kb_document_superseded" });
      }
      const r = await client.query<KbDocumentRow>(
        `UPDATE support_kb_documents
            SET status = 'approved',
                approved_by = $4,
                approved_at = now()
          WHERE org_id = $1 AND product_id = $2 AND id = $3 AND status = 'draft'
          RETURNING ${KB_DOC_COLUMNS}`,
        [org.orgId, product.id, doc.id, actor.githubUserId],
      );
      if (!r.rows[0]) {
        throw new ConflictException({ statusCode: 409, message: "kb_document_already_reviewed" });
      }
      updated = r.rows[0];
      const superseded = await client.query<{ id: string }>(
        `UPDATE support_kb_documents
            SET status = 'archived'
          WHERE org_id = $1 AND product_id = $2 AND doc_key = $3
            AND status = 'approved' AND revision < $4
          RETURNING id`,
        [org.orgId, product.id, updated.doc_key, updated.revision],
      );
      supersededIds = superseded.rows.map((row) => row.id);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    await writeAudit(this.pool, {
      action: "support_kb_document.approved",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_document",
      targetId: updated.id,
      metadata: {
        productId: product.id,
        docKey: updated.doc_key,
        revision: updated.revision,
        contentSha256: updated.content_sha256,
        supersededDocumentIds: supersededIds.join(","),
      },
    });
    return toDocDto(updated);
  }

  @RequirePermission("support_product:write")
  @Post("documents/:docId/archive")
  @HttpCode(200)
  async archiveDocument(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("docId") docId: string,
  ): Promise<SupportKbDocument> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const product = await this.findWritableProduct(org.orgId, productId);
    const doc = await this.findDocument(org.orgId, product.id, docId);

    if (doc.status !== "approved") {
      throw new ConflictException({
        statusCode: 409,
        message: doc.status === "archived" ? "kb_document_already_archived" : "kb_document_not_approved",
      });
    }

    const r = await this.pool.query<KbDocumentRow>(
      `UPDATE support_kb_documents
          SET status = 'archived'
        WHERE org_id = $1 AND product_id = $2 AND id = $3 AND status = 'approved'
        RETURNING ${KB_DOC_COLUMNS}`,
      [org.orgId, product.id, doc.id],
    );
    if (!r.rows[0]) {
      throw new ConflictException({ statusCode: 409, message: "kb_document_archive_conflict" });
    }
    const updated = r.rows[0];

    await writeAudit(this.pool, {
      action: "support_kb_document.archived",
      orgId: org.orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_document",
      targetId: updated.id,
      metadata: {
        productId: product.id,
        docKey: updated.doc_key,
        revision: updated.revision,
      },
    });
    return toDocDto(updated);
  }

  @RequirePermission("support_product:read")
  @Get("search")
  async searchPreview(
    @Req() req: Request,
    @Param("id") productId: string,
    @Query() query: unknown,
  ): Promise<SupportKbSearchResponse> {
    const q = parseOr422(SupportKbSearchQuerySchema, query);
    const org = getOrg(req);
    const product = await this.findProduct(org.orgId, productId);

    let resolvedReleaseVersion: string | null = null;
    let verified = false;

    if (q.release_version !== undefined && q.release_version.length > 0) {
      const releasesRes = q.environment
        ? await this.pool.query<{ release_version: string }>(
            `SELECT r.release_version
               FROM support_product_releases r
               JOIN support_product_environments e
                 ON e.id = r.product_env_id AND e.org_id = r.org_id AND e.product_id = r.product_id
              WHERE r.org_id = $1 AND r.product_id = $2 AND e.environment = $3`,
            [org.orgId, product.id, q.environment],
          )
        : await this.pool.query<{ release_version: string }>(
            `SELECT release_version
               FROM support_product_releases
              WHERE org_id = $1 AND product_id = $2`,
            [org.orgId, product.id],
          );

      const resolved = resolveReleaseVersion(q.release_version, releasesRes.rows);
      resolvedReleaseVersion = resolved.release_version;
      verified = resolved.verified;
    }

    const items = await this.kbRetrieval.search({
      orgId: org.orgId,
      productId: product.id,
      releaseVersion: resolvedReleaseVersion,
      verified,
      query: q.q,
      limit: q.limit,
    });

    return {
      items,
      release_version: resolvedReleaseVersion,
      release_version_verified: verified,
    };
  }

  private async findProduct(orgId: string, productId: string): Promise<ProductRow> {
    if (!UuidSchema.safeParse(productId).success) throw new NotFoundException();
    const r = await this.pool.query<ProductRow>(
      "SELECT id, status FROM support_products WHERE org_id = $1 AND id = $2",
      [orgId, productId],
    );
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }

  private async findWritableProduct(orgId: string, productId: string): Promise<ProductRow> {
    const product = await this.findProduct(orgId, productId);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }
    return product;
  }

  private async findDocument(orgId: string, productId: string, docId: string): Promise<KbDocumentRow> {
    if (!UuidSchema.safeParse(docId).success) throw new NotFoundException();
    const r = await this.pool.query<KbDocumentRow>(
      `SELECT ${KB_DOC_COLUMNS}
         FROM support_kb_documents
        WHERE org_id = $1 AND product_id = $2 AND id = $3`,
      [orgId, productId, docId],
    );
    if (!r.rows[0]) throw new NotFoundException();
    return r.rows[0];
  }
}
