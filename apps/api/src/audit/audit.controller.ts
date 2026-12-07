import { Controller, Get, Inject, NotFoundException, Param, Query, Req, UnprocessableEntityException } from "@nestjs/common";
import {
  AUDIT_SEARCH_MAX_DAYS,
  AuditSearchQuerySchema,
  escapeLikePrefix,
  resolveTimeRange,
  type AuditSearchResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";

interface AuditRow {
  id: string;
  action: string;
  actor_github_user_id: string | null;
  target_type: string | null;
  target_id: string | null;
  occurred_at: Date;
}

const toDto = (r: AuditRow) => ({
  id: Number(r.id),
  action: r.action,
  actorGithubUserId: r.actor_github_user_id === null ? null : Number(r.actor_github_user_id),
  targetType: r.target_type,
  targetId: r.target_id,
  occurredAt: r.occurred_at.toISOString(),
});

/** Read-only audit log of the session's org (org_admin only). Metadata is not exposed. */
@Controller("audit")
export class AuditController {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  @RequirePermission("audit:read")
  @Get("events")
  async list(@Req() req: Request, @Query("limit") limitRaw?: string) {
    const limit = /^\d{1,3}$/.test(limitRaw ?? "") ? Math.min(Math.max(Number(limitRaw), 1), 200) : 50;
    const r = await this.pool.query<AuditRow>(
      `SELECT id, action, actor_github_user_id, target_type, target_id, occurred_at
         FROM audit_events WHERE org_id = $1 ORDER BY id DESC LIMIT $2`,
      [getOrg(req).orgId, limit],
    );
    return r.rows.map(toDto);
  }

  @RequirePermission("audit:read")
  @Get("search")
  async search(@Req() req: Request, @Query() query: unknown): Promise<AuditSearchResponse> {
    const q = parseOr422(AuditSearchQuerySchema, query);
    const range = resolveTimeRange({
      from: q.from,
      to: q.to,
      maxDays: AUDIT_SEARCH_MAX_DAYS,
    });
    if (!range.ok) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: [{ path: range.path, message: range.message }],
      });
    }

    const params: unknown[] = [getOrg(req).orgId];
    const where: string[] = ["org_id = $1"];

    if (q.action) {
      params.push(escapeLikePrefix(q.action));
      where.push(`action LIKE $${params.length} || '%' ESCAPE '\\'`);
    }

    if (q.actor) {
      params.push(q.actor);
      where.push(`actor_github_user_id = $${params.length}::bigint`);
    }

    if (q.target_type) {
      params.push(q.target_type);
      where.push(`target_type = $${params.length}`);
    }

    if (range.from) {
      params.push(range.from.queryIso);
      where.push(`occurred_at >= $${params.length}::timestamptz`);
    }

    if (range.to) {
      params.push(range.to.queryIso);
      where.push(
        range.to.exclusiveEnd
          ? `occurred_at < $${params.length}::timestamptz`
          : `occurred_at <= $${params.length}::timestamptz`,
      );
    }

    if (q.before_id) {
      params.push(q.before_id);
      where.push(`id < $${params.length}::bigint`);
    }

    params.push(q.limit + 1);
    const r = await this.pool.query<AuditRow>(
      `SELECT id, action, actor_github_user_id, target_type, target_id, occurred_at
         FROM audit_events
        WHERE ${where.join(" AND ")}
        ORDER BY id DESC
        LIMIT $${params.length}`,
      params,
    );

    const hasMore = r.rows.length > q.limit;
    const slice = hasMore ? r.rows.slice(0, q.limit) : r.rows;
    const next_before_id = hasMore && slice.length > 0 ? Number(slice[slice.length - 1]!.id) : null;

    return {
      items: slice.map(toDto),
      next_before_id,
    };
  }

  @RequirePermission("audit:read")
  @Get("events/:id")
  async one(@Req() req: Request, @Param("id") idRaw: string) {
    if (!/^\d{1,18}$/.test(idRaw)) throw new NotFoundException();
    const r = await this.pool.query<AuditRow>(
      `SELECT id, action, actor_github_user_id, target_type, target_id, occurred_at
         FROM audit_events WHERE id = $1 AND org_id = $2`,
      [idRaw, getOrg(req).orgId],
    );
    // Another org's event and a missing event look the same (no existence leak).
    if (!r.rows[0]) throw new NotFoundException();
    return toDto(r.rows[0]);
  }
}
