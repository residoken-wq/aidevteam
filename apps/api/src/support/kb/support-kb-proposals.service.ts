import {
  isProposalStale,
  KB_FEEDBACK_EXCERPT_MAX_CHARS,
  proposeKbEdit,
  SupportKbProposalCreateSchema,
  SupportKbProposalListQuerySchema,
  type KbFeedbackChecks,
  type KbFeedbackKind,
  type KbFeedbackReviewerNoteCode,
  type KbFeedbackWarningCode,
  type KbProposalStatus,
  type SupportKbProposalListResponse,
  type SupportKbProposalRecord,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { z } from "zod";
import { writeAudit } from "../../audit";
import { DB_POOL } from "../../tokens";
import { parseOr422 } from "../../validation";

const UuidSchema = z.string().uuid();

interface ProductRow {
  id: string;
  product_slug: string;
  status: string;
}

interface TicketRow {
  id: string;
  product_id: string;
  product_slug: string;
  release_version: string | null;
  title: string;
  description: string;
}

interface KbDocRow {
  id: string;
  product_id: string;
  product_slug: string;
  doc_key: string;
  revision: number;
  body_markdown: string;
  content_sha256: string;
  min_release_version: string | null;
  max_release_version: string | null;
}

interface ProposalRow {
  id: string;
  product_id: string;
  product: string;
  ticket_id: string;
  document_id: string;
  base_revision: number;
  base_content_sha256: string;
  change_kind: KbFeedbackKind;
  reviewer_notes: KbFeedbackReviewerNoteCode[];
  checks: KbFeedbackChecks;
  warnings: KbFeedbackWarningCode[];
  untrusted_feedback_excerpt: string;
  status: KbProposalStatus;
  created_by_github_user_id: string;
  reviewed_by_github_user_id: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

const PROPOSAL_COLUMNS = `id, product_id, product, ticket_id, document_id, base_revision,
  base_content_sha256, change_kind, reviewer_notes, checks, warnings,
  untrusted_feedback_excerpt, status, created_by_github_user_id,
  reviewed_by_github_user_id, reviewed_at, created_at`;

export interface ProposalActor {
  userId: string;
  githubUserId: number;
}

@Injectable()
export class SupportKbProposalsService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async createProposal(
    orgId: string,
    actor: ProposalActor,
    productId: string,
    body: unknown,
  ): Promise<SupportKbProposalRecord> {
    const input = parseOr422(SupportKbProposalCreateSchema, body);
    const product = await this.findWritableProduct(orgId, productId);

    const ticket = await this.findTicket(orgId, input.ticket_id);
    const doc = await this.findKbDocument(orgId, input.document_id);

    // If neither the ticket nor the KB document belongs to the requested product, hide behind 404.
    if (ticket.product_id !== product.id && doc.product_id !== product.id) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    const rawExcerpt =
      input.excerpt ??
      (ticket.description.trim().length > 0 ? ticket.description : ticket.title)
        .trim()
        .slice(0, KB_FEEDBACK_EXCERPT_MAX_CHARS);

    const appliesToVersions =
      doc.min_release_version !== null || doc.max_release_version !== null
        ? {
            min_release_version: doc.min_release_version,
            max_release_version: doc.max_release_version,
          }
        : undefined;

    const result = proposeKbEdit({
      kb_document: {
        id: doc.id,
        product: doc.product_slug,
        revision: doc.revision,
        content_sha256: doc.content_sha256,
        content: doc.body_markdown,
        applies_to_versions: appliesToVersions,
      },
      feedback: {
        ticket_id: ticket.id,
        product: ticket.product_slug,
        kind: input.kind,
        excerpt: rawExcerpt,
        release_version: ticket.release_version,
      },
      proposed_by: {
        github_user_id: actor.githubUserId,
      },
    });

    if (!result.ok) {
      await writeAudit(this.pool, {
        action: "support_kb_proposal.rejected_input",
        orgId,
        actorUserId: actor.userId,
        actorGithubUserId: actor.githubUserId,
        targetType: "support_kb_document",
        targetId: doc.id,
        metadata: {
          productId: product.id,
          ticketId: ticket.id,
          reason: result.reason,
        },
      });
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: result.reason,
        reason: result.reason,
        requiresHuman: true,
      });
    }

    const p = result.proposal;
    const insertRes = await this.pool.query<ProposalRow>(
      `INSERT INTO support_kb_edit_proposals (
         org_id, product_id, product, ticket_id, document_id,
         base_revision, base_content_sha256, change_kind,
         reviewer_notes, checks, warnings, untrusted_feedback_excerpt,
         status, created_by_github_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, 'pending', $13)
       RETURNING ${PROPOSAL_COLUMNS}`,
      [
        orgId,
        product.id,
        p.product,
        p.ticket_id,
        p.document_id,
        p.base_revision,
        p.base_content_sha256,
        p.change_kind,
        JSON.stringify(p.reviewer_notes),
        JSON.stringify(p.checks),
        JSON.stringify(result.warnings),
        p.untrusted_feedback_excerpt,
        actor.githubUserId,
      ],
    );
    const created = insertRes.rows[0]!;

    await writeAudit(this.pool, {
      action: "support_kb_proposal.created",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_edit_proposal",
      targetId: created.id,
      metadata: {
        productId: product.id,
        ticketId: ticket.id,
        documentId: doc.id,
        baseRevision: doc.revision,
        changeKind: p.change_kind,
        warnings: result.warnings.join(","),
      },
    });

    const stale = await this.computeStale(orgId, created);
    return this.toDto(created, stale);
  }

  async listProposals(
    orgId: string,
    productId: string,
    query: unknown,
  ): Promise<SupportKbProposalListResponse> {
    const q = parseOr422(SupportKbProposalListQuerySchema, query);
    const product = await this.findProduct(orgId, productId);

    const r = await this.pool.query<ProposalRow>(
      `SELECT ${PROPOSAL_COLUMNS}
         FROM support_kb_edit_proposals
        WHERE org_id = $1
          AND product_id = $2
          AND ($3::text IS NULL OR status = $3)
          AND ($4::uuid IS NULL OR ticket_id = $4)
        ORDER BY created_at DESC, id DESC
        LIMIT $5 OFFSET $6`,
      [orgId, product.id, q.status ?? null, q.ticket_id ?? null, q.limit, q.offset],
    );

    const items = await Promise.all(
      r.rows.map(async (row) => {
        const stale = await this.computeStale(orgId, row);
        return this.toDto(row, stale);
      }),
    );

    return {
      items,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async getProposal(
    orgId: string,
    productId: string,
    proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const product = await this.findProduct(orgId, productId);
    const row = await this.findProposal(orgId, product.id, proposalId);
    const stale = await this.computeStale(orgId, row);
    return this.toDto(row, stale);
  }

  async approveProposal(
    orgId: string,
    actor: ProposalActor,
    productId: string,
    proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const product = await this.findWritableProduct(orgId, productId);
    const row = await this.findProposal(orgId, product.id, proposalId);

    if (Number(row.created_by_github_user_id) === actor.githubUserId) {
      throw new ForbiddenException({
        statusCode: 403,
        message: "self_review_forbidden",
        code: "self_review_forbidden",
      });
    }

    if (row.status !== "pending") {
      throw new ConflictException({
        statusCode: 409,
        message: "proposal_already_reviewed",
      });
    }

    const stale = await this.computeStale(orgId, row);
    if (stale) {
      throw new ConflictException({
        statusCode: 409,
        message: "proposal_stale",
        code: "proposal_stale",
      });
    }

    const updatedRes = await this.pool.query<ProposalRow>(
      `UPDATE support_kb_edit_proposals
          SET status = 'approved',
              reviewed_by_github_user_id = $4,
              reviewed_at = now()
        WHERE org_id = $1 AND product_id = $2 AND id = $3 AND status = 'pending'
        RETURNING ${PROPOSAL_COLUMNS}`,
      [orgId, product.id, row.id, actor.githubUserId],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new ConflictException({
        statusCode: 409,
        message: "proposal_already_reviewed",
      });
    }

    await writeAudit(this.pool, {
      action: "support_kb_proposal.approved",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_edit_proposal",
      targetId: updated.id,
      metadata: {
        productId: product.id,
        ticketId: updated.ticket_id,
        documentId: updated.document_id,
        baseRevision: updated.base_revision,
      },
    });

    return this.toDto(updated, false);
  }

  async rejectProposal(
    orgId: string,
    actor: ProposalActor,
    productId: string,
    proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const product = await this.findWritableProduct(orgId, productId);
    const row = await this.findProposal(orgId, product.id, proposalId);

    if (Number(row.created_by_github_user_id) === actor.githubUserId) {
      throw new ForbiddenException({
        statusCode: 403,
        message: "self_review_forbidden",
        code: "self_review_forbidden",
      });
    }

    if (row.status !== "pending") {
      throw new ConflictException({
        statusCode: 409,
        message: "proposal_already_reviewed",
      });
    }

    const updatedRes = await this.pool.query<ProposalRow>(
      `UPDATE support_kb_edit_proposals
          SET status = 'rejected',
              reviewed_by_github_user_id = $4,
              reviewed_at = now()
        WHERE org_id = $1 AND product_id = $2 AND id = $3 AND status = 'pending'
        RETURNING ${PROPOSAL_COLUMNS}`,
      [orgId, product.id, row.id, actor.githubUserId],
    );
    const updated = updatedRes.rows[0];
    if (!updated) {
      throw new ConflictException({
        statusCode: 409,
        message: "proposal_already_reviewed",
      });
    }

    await writeAudit(this.pool, {
      action: "support_kb_proposal.rejected",
      orgId,
      actorUserId: actor.userId,
      actorGithubUserId: actor.githubUserId,
      targetType: "support_kb_edit_proposal",
      targetId: updated.id,
      metadata: {
        productId: product.id,
        ticketId: updated.ticket_id,
        documentId: updated.document_id,
        baseRevision: updated.base_revision,
      },
    });

    const stale = await this.computeStale(orgId, updated);
    return this.toDto(updated, stale);
  }

  private async findProduct(orgId: string, productId: string): Promise<ProductRow> {
    if (!UuidSchema.safeParse(productId).success) {
      throw new NotFoundException({ statusCode: 404, message: "support_product_not_found" });
    }
    const r = await this.pool.query<ProductRow>(
      `SELECT id, product_slug, status FROM support_products WHERE org_id = $1 AND id = $2 LIMIT 1`,
      [orgId, productId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException({ statusCode: 404, message: "support_product_not_found" });
    }
    return r.rows[0];
  }

  private async findWritableProduct(orgId: string, productId: string): Promise<ProductRow> {
    const product = await this.findProduct(orgId, productId);
    if (product.status === "archived") {
      throw new ConflictException({ statusCode: 409, message: "support_product_archived" });
    }
    return product;
  }

  private async findTicket(orgId: string, ticketId: string): Promise<TicketRow> {
    const r = await this.pool.query<TicketRow>(
      `SELECT t.id, t.product_id, p.product_slug, t.release_version, t.title, t.description
         FROM support_tickets t
         JOIN support_products p ON p.id = t.product_id AND p.org_id = t.org_id
        WHERE t.org_id = $1 AND t.id = $2
        LIMIT 1`,
      [orgId, ticketId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException({ statusCode: 404, message: "support_ticket_not_found" });
    }
    return r.rows[0];
  }

  private async findKbDocument(orgId: string, documentId: string): Promise<KbDocRow> {
    const r = await this.pool.query<KbDocRow>(
      `SELECT d.id, d.product_id, p.product_slug, d.doc_key, d.revision, d.body_markdown,
              d.content_sha256, d.min_release_version, d.max_release_version
         FROM support_kb_documents d
         JOIN support_products p ON p.id = d.product_id AND p.org_id = d.org_id
        WHERE d.org_id = $1 AND d.id = $2
        LIMIT 1`,
      [orgId, documentId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException({ statusCode: 404, message: "support_kb_document_not_found" });
    }
    return r.rows[0];
  }

  private async findProposal(
    orgId: string,
    productId: string,
    proposalId: string,
  ): Promise<ProposalRow> {
    if (!UuidSchema.safeParse(proposalId).success) {
      throw new NotFoundException({ statusCode: 404, message: "support_kb_proposal_not_found" });
    }
    const r = await this.pool.query<ProposalRow>(
      `SELECT ${PROPOSAL_COLUMNS}
         FROM support_kb_edit_proposals
        WHERE org_id = $1 AND product_id = $2 AND id = $3
        LIMIT 1`,
      [orgId, productId, proposalId],
    );
    if (!r.rows[0]) {
      throw new NotFoundException({ statusCode: 404, message: "support_kb_proposal_not_found" });
    }
    return r.rows[0];
  }

  private async computeStale(orgId: string, row: ProposalRow): Promise<boolean> {
    const r = await this.pool.query<{ id: string; revision: number; content_sha256: string }>(
      `SELECT latest.id, latest.revision, latest.content_sha256
         FROM support_kb_documents base
         JOIN support_kb_documents latest
           ON latest.org_id = base.org_id
          AND latest.product_id = base.product_id
          AND latest.doc_key = base.doc_key
        WHERE base.org_id = $1 AND base.id = $2
        ORDER BY (latest.status = 'approved') DESC, latest.revision DESC
        LIMIT 1`,
      [orgId, row.document_id],
    );
    const currentDoc = r.rows[0];
    if (!currentDoc) return true;
    return isProposalStale(
      {
        document_id: row.document_id,
        base_revision: row.base_revision,
        base_content_sha256: row.base_content_sha256,
      },
      {
        id: currentDoc.id,
        revision: currentDoc.revision,
        content_sha256: currentDoc.content_sha256,
      },
    );
  }

  private toDto(row: ProposalRow, stale: boolean): SupportKbProposalRecord {
    return {
      id: row.id,
      product_id: row.product_id,
      product: row.product,
      ticket_id: row.ticket_id,
      document_id: row.document_id,
      base_revision: row.base_revision,
      base_content_sha256: row.base_content_sha256,
      change_kind: row.change_kind,
      reviewer_notes: row.reviewer_notes,
      checks: row.checks,
      warnings: row.warnings,
      untrusted_feedback_excerpt: row.untrusted_feedback_excerpt,
      status: row.status,
      created_by_github_user_id: Number(row.created_by_github_user_id),
      reviewed_by_github_user_id:
        row.reviewed_by_github_user_id === null ? null : Number(row.reviewed_by_github_user_id),
      reviewed_at: row.reviewed_at ? row.reviewed_at.toISOString() : null,
      created_at: row.created_at.toISOString(),
      stale,
    };
  }
}
