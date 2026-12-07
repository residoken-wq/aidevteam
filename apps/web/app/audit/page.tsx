import {
  AUDIT_SEARCH_DEFAULT_LIMIT,
  AUDIT_SEARCH_MAX_DAYS,
  AuditSearchQuerySchema,
  resolveTimeRange,
  toVietnamDateString,
  type AuditSearchResponse,
} from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../lib/server-api";
import { AuditExplorerView, type AuditFilterValues } from "./audit-view";

export const dynamic = "force-dynamic";

function defaultExportRange(now: Date = new Date()): { from: string; to: string } {
  const to = toVietnamDateString(now);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const from = toVietnamDateString(thirtyDaysAgo);
  return { from, to };
}

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const filters: AuditFilterValues = {
    action: typeof sp.action === "string" ? sp.action.trim() : "",
    actor: typeof sp.actor === "string" ? sp.actor.trim() : "",
    target_type: typeof sp.target_type === "string" ? sp.target_type.trim() : "",
    from: typeof sp.from === "string" ? sp.from.trim() : "",
    to: typeof sp.to === "string" ? sp.to.trim() : "",
    limit:
      typeof sp.limit === "string" && /^\d+$/.test(sp.limit.trim())
        ? Math.min(200, Math.max(1, Number(sp.limit.trim())))
        : AUDIT_SEARCH_DEFAULT_LIMIT,
  };
  const beforeId = typeof sp.before_id === "string" ? sp.before_id.trim() : "";

  const me = await apiGet<Me>("/auth/me");
  const fallbackRange = defaultExportRange();

  if (!can(me, "audit:read")) {
    return (
      <AuditExplorerView
        me={me}
        data={null}
        filters={filters}
        exportRange={fallbackRange}
      />
    );
  }

  const candidateQuery: Record<string, string> = {
    limit: String(filters.limit),
  };
  if (filters.action) candidateQuery.action = filters.action;
  if (filters.actor) candidateQuery.actor = filters.actor;
  if (filters.target_type) candidateQuery.target_type = filters.target_type;
  if (filters.from) candidateQuery.from = filters.from;
  if (filters.to) candidateQuery.to = filters.to;
  if (beforeId) candidateQuery.before_id = beforeId;

  const parsedQuery = AuditSearchQuerySchema.safeParse(candidateQuery);
  if (!parsedQuery.success) {
    return (
      <AuditExplorerView
        me={me}
        data={null}
        filters={filters}
        exportRange={fallbackRange}
        validationError="Tham số lọc audit không hợp lệ."
      />
    );
  }

  const timeRange = resolveTimeRange({
    from: parsedQuery.data.from,
    to: parsedQuery.data.to,
    maxDays: AUDIT_SEARCH_MAX_DAYS,
  });
  if (!timeRange.ok) {
    return (
      <AuditExplorerView
        me={me}
        data={null}
        filters={filters}
        exportRange={fallbackRange}
        validationError="Khoảng thời gian tìm kiếm không hợp lệ (tối đa 92 ngày)."
      />
    );
  }

  const exportRange =
    timeRange.from && timeRange.to
      ? { from: filters.from, to: filters.to }
      : fallbackRange;

  const qs = new URLSearchParams(candidateQuery).toString();
  const data = await apiGet<AuditSearchResponse>(`/audit/search?${qs}`);

  return (
    <AuditExplorerView
      me={me}
      data={data}
      filters={filters}
      exportRange={exportRange}
    />
  );
}
