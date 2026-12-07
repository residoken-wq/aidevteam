import {
  isDocApplicable,
  KB_QUERY_MAX_CHARS,
  KB_SEARCH_DEFAULT_LIMIT,
  KB_SEARCH_MAX_LIMIT,
  type SupportKbCitation,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { Inject, Injectable } from "@nestjs/common";
import { DB_POOL } from "../../tokens";

export interface KbSearchParams {
  orgId: string;
  productId: string;
  releaseVersion: string | null;
  verified: boolean;
  query: string;
  limit?: number;
}

interface KbSearchRow {
  document_id: string;
  doc_key: string;
  revision: number;
  title: string;
  content_sha256: string;
  min_release_version: string | null;
  max_release_version: string | null;
  snippet: string;
}

const HAS_SEARCHABLE_TOKEN_RE = /[\p{L}\p{N}]/u;

/**
 * Product- and version-scoped full-text Knowledge Base retrieval (P8-03A).
 * Uses PostgreSQL 'simple' text search configuration; no LLM or external calls.
 */
@Injectable()
export class KbRetrievalService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async search(params: KbSearchParams): Promise<SupportKbCitation[]> {
    const rawLimit = params.limit ?? KB_SEARCH_DEFAULT_LIMIT;
    const limit = Math.min(Math.max(1, Math.trunc(rawLimit)), KB_SEARCH_MAX_LIMIT);

    const trimmedQuery = params.query.trim();
    if (trimmedQuery.length === 0 || !HAS_SEARCHABLE_TOKEN_RE.test(trimmedQuery)) {
      return [];
    }

    const boundedQuery = trimmedQuery.slice(0, KB_QUERY_MAX_CHARS);
    const hasVerifiedVersion = params.verified && params.releaseVersion !== null;

    const r = await this.pool.query<KbSearchRow>(
      `WITH q AS (
         SELECT websearch_to_tsquery('simple', $3) AS tsq
       )
       SELECT
         d.id AS document_id,
         d.doc_key,
         d.revision,
         d.title,
         d.content_sha256,
         d.min_release_version,
         d.max_release_version,
         ts_headline(
           'simple',
           d.body_markdown,
           q.tsq,
           'StartSel=**, StopSel=**, MaxWords=35, MinWords=15, ShortWord=2, HighlightAll=FALSE, MaxFragments=2, FragmentDelimiter= ... '
         ) AS snippet
       FROM support_kb_documents d, q
       WHERE d.org_id = $1
         AND d.product_id = $2
         AND d.status = 'approved'
         AND ($4::boolean = true OR (d.min_release_version IS NULL AND d.max_release_version IS NULL))
         AND q.tsq::text <> ''
         AND d.search_tsv @@ q.tsq
       ORDER BY ts_rank(d.search_tsv, q.tsq) DESC, d.revision DESC, d.id ASC`,
      [params.orgId, params.productId, boundedQuery, hasVerifiedVersion],
    );

    const versionCtx = {
      release_version: params.releaseVersion,
      verified: params.verified,
    };

    const hits: SupportKbCitation[] = [];
    for (const row of r.rows) {
      if (!isDocApplicable(row, versionCtx)) {
        continue;
      }
      hits.push({
        document_id: row.document_id,
        doc_key: row.doc_key,
        revision: row.revision,
        title: row.title,
        content_sha256: row.content_sha256,
        snippet: row.snippet,
      });
      if (hits.length >= limit) {
        break;
      }
    }
    return hits;
  }
}
