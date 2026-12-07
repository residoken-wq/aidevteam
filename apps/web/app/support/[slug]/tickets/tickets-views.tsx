import type {
  SupportAdminTicket,
  SupportAdminTicketListResponse,
  SupportProduct,
  SupportTicketKind,
  SupportTicketStatus,
} from "@aidevteam/contracts";
import Link from "next/link";
import { TableWrap } from "../../../components/ui";
import { formatUtcAndVn, SupportProductNav } from "../../support-views";

export interface SupportTicketsListViewProps {
  product: SupportProduct;
  tickets: SupportAdminTicketListResponse;
  statusFilter: SupportTicketStatus | "";
}

export interface SupportTicketDetailViewProps {
  product: SupportProduct;
  ticket: SupportAdminTicket;
}

const TICKET_KIND_LABELS: Record<SupportTicketKind, string> = {
  bug: "Lỗi (bug)",
  question: "Câu hỏi (question)",
  feature: "Đề xuất (feature)",
};

const TICKET_STATUS_LABELS: Record<SupportTicketStatus, string> = {
  open: "Mở (open)",
  triaged: "Đã phân loại (triaged)",
  closed: "Đã đóng (closed)",
};

const TICKET_STATUS_BADGE: Record<SupportTicketStatus, string> = {
  open: "badge badge-warning",
  triaged: "badge badge-info",
  closed: "badge badge-neutral",
};

/**
 * Truncate tenant_hash / end_user_ref to at most 8 leading characters + "…".
 * Full values must never be exposed in rendered HTML.
 */
export function truncateIdentityRef(value: string): string {
  return `${value.slice(0, 8)}…`;
}

function buildTicketsHref(
  slug: string,
  params: { status?: string; limit?: number; offset?: number },
): string {
  const sp = new URLSearchParams();
  if (params.status) sp.set("status", params.status);
  if (params.limit !== undefined) sp.set("limit", String(params.limit));
  if (params.offset !== undefined && params.offset > 0) sp.set("offset", String(params.offset));
  const qs = sp.toString();
  const base = `/support/${encodeURIComponent(slug)}/tickets`;
  return qs ? `${base}?${qs}` : base;
}

export function SupportTicketsForbiddenView({
  slug,
  orgSlug,
}: {
  slug: string;
  orgSlug: string | null;
}) {
  return (
    <div className="stack">
      <p>
        <Link href={`/support/${encodeURIComponent(slug)}`}>← Chi tiết sản phẩm hỗ trợ</Link>
      </p>
      <h1>Ticket hỗ trợ {orgSlug ? `— ${orgSlug}` : ""}</h1>
      <p role="status" data-testid="tickets-forbidden-message">
        Bạn chưa có quyền xem ticket hỗ trợ trong tổ chức này (cần quyền{" "}
        <code>support_product:write</code>).
      </p>
    </div>
  );
}

/**
 * Admin read-only ticket list view (P8-01 UI). Triage actions belong to P8-05.
 */
export function SupportTicketsListView({
  product,
  tickets,
  statusFilter,
}: SupportTicketsListViewProps) {
  const slug = product.project_slug;
  const { items, limit, offset } = tickets;
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;

  return (
    <div className="stack">
      <p>
        <Link href="/support">← Hỗ trợ khách hàng</Link>
      </p>
      <h1>Ticket hỗ trợ — {product.display_name}</h1>

      <SupportProductNav slug={slug} activeTab="tickets" canWrite={true} />

      <p role="status" className="banner-info" data-testid="tickets-readonly-note">
        Chế độ chỉ xem: thao tác phân loại và xử lý ticket thuộc phạm vi P8-05.
      </p>

      <form
        method="get"
        action={`/support/${encodeURIComponent(slug)}/tickets`}
        aria-label="Lọc ticket hỗ trợ"
        className="form-inline"
        data-testid="tickets-filter-form"
      >
        <label className="field">
          Trạng thái{" "}
          <select name="status" defaultValue={statusFilter}>
            <option value="">(Tất cả)</option>
            <option value="open">Mở (open)</option>
            <option value="triaged">Đã phân loại (triaged)</option>
            <option value="closed">Đã đóng (closed)</option>
          </select>
        </label>
        <label className="field">
          Số dòng / trang{" "}
          <select name="limit" defaultValue={String(limit)}>
            <option value="20">20</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
        </label>
        <button type="submit" className="btn-secondary">
          Lọc
        </button>
        {statusFilter ? (
          <Link href={buildTicketsHref(slug, { limit })}>Xoá lọc</Link>
        ) : null}
      </form>

      {items.length === 0 ? (
        <p data-testid="tickets-empty">Không có ticket nào phù hợp.</p>
      ) : (
        <TableWrap label="Danh sách ticket hỗ trợ">
          <table>
            <thead>
              <tr>
                <th>Loại</th>
                <th>Tiêu đề</th>
                <th>Trạng thái</th>
                <th>Phiên bản phát hành</th>
                <th>Ngày tạo</th>
              </tr>
            </thead>
            <tbody>
              {items.map((ticket) => (
                <tr key={ticket.id} data-testid={`ticket-row-${ticket.id}`}>
                  <td>{TICKET_KIND_LABELS[ticket.kind]}</td>
                  <td>
                    <Link
                      href={`/support/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticket.id)}`}
                      data-testid={`ticket-link-${ticket.id}`}
                    >
                      {ticket.title}
                    </Link>
                  </td>
                  <td>
                    <span className={TICKET_STATUS_BADGE[ticket.status]}>
                      {TICKET_STATUS_LABELS[ticket.status]}
                    </span>
                  </td>
                  <td>
                    {ticket.release_version ? <code>{ticket.release_version}</code> : "—"}{" "}
                    {ticket.release_version_unverified ? (
                      <span className="badge badge-warning">chưa xác minh</span>
                    ) : null}
                  </td>
                  <td>{formatUtcAndVn(ticket.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      <div className="pagination-nav" data-testid="tickets-pagination">
        {offset > 0 ? (
          <Link
            href={buildTicketsHref(slug, {
              status: statusFilter,
              limit,
              offset: prevOffset,
            })}
            data-testid="tickets-prev-page"
          >
            ← Trang trước
          </Link>
        ) : null}
        {items.length > 0 ? (
          <span className="text-sm muted tabular-nums">
            Hiển thị mục {offset + 1}–{offset + items.length}
          </span>
        ) : null}
        {items.length >= limit ? (
          <Link
            href={buildTicketsHref(slug, {
              status: statusFilter,
              limit,
              offset: nextOffset,
            })}
            data-testid="tickets-next-page"
          >
            Trang sau →
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Admin read-only ticket detail view (P8-01 UI).
 * Description and redacted evidence JSON are strictly rendered as plain text.
 * tenant_hash and end_user_ref are strictly truncated to 8 chars + "…".
 */
export function SupportTicketDetailView({
  product,
  ticket,
}: SupportTicketDetailViewProps) {
  const slug = product.project_slug;

  return (
    <div className="stack">
      <p className="cluster">
        <Link href={`/support/${encodeURIComponent(slug)}/tickets`}>← Danh sách ticket</Link>
        <Link href={`/support/${encodeURIComponent(slug)}`}>Sản phẩm hỗ trợ</Link>
      </p>
      <h1>Chi tiết ticket — {ticket.title}</h1>

      <SupportProductNav slug={slug} activeTab="tickets" canWrite={true} />

      <p role="status" className="banner-info" data-testid="ticket-pii-note">
        Nội dung đã được che PII tự động trước khi lưu trữ.
      </p>

      <section className="section-block card stack-sm" data-testid="ticket-metadata">
        <h2>Thông tin ticket</h2>
        <dl>
          <dt>Loại</dt>
          <dd>{TICKET_KIND_LABELS[ticket.kind]}</dd>
          <dt>Tiêu đề</dt>
          <dd>{ticket.title}</dd>
          <dt>Trạng thái</dt>
          <dd>
            <span className={TICKET_STATUS_BADGE[ticket.status]}>
              {TICKET_STATUS_LABELS[ticket.status]}
            </span>
          </dd>
          <dt>Môi trường</dt>
          <dd>
            <code>{ticket.environment}</code>
          </dd>
          <dt>Phiên bản phát hành</dt>
          <dd>
            {ticket.release_version ? <code>{ticket.release_version}</code> : "—"}{" "}
            {ticket.release_version_unverified ? (
              <span className="badge badge-warning">chưa xác minh</span>
            ) : null}
          </dd>
          <dt>Mã tenant (rút gọn)</dt>
          <dd>
            <code data-testid="ticket-tenant-short">
              {truncateIdentityRef(ticket.tenant_hash)}
            </code>
          </dd>
          <dt>Mã người dùng cuối (rút gọn)</dt>
          <dd>
            <code data-testid="ticket-end-user-short">
              {truncateIdentityRef(ticket.end_user_ref)}
            </code>
          </dd>
          <dt>Chấp thuận gửi evidence</dt>
          <dd>
            {ticket.evidence_consent ? "Đã đồng ý" : "Không"}
            {ticket.consent_at ? ` (${formatUtcAndVn(ticket.consent_at)})` : ""}
          </dd>
          <dt>Ngày tạo</dt>
          <dd>{formatUtcAndVn(ticket.created_at)}</dd>
        </dl>
      </section>

      <section className="section-block card stack-sm">
        <h2>Mô tả</h2>
        <pre className="code-block" data-testid="ticket-description">
          {ticket.description}
        </pre>
      </section>

      <section className="section-block card stack-sm">
        <h2>Evidence (JSON đã che PII)</h2>
        {ticket.evidence === null ? (
          <p data-testid="ticket-evidence-empty">Không có dữ liệu evidence đính kèm.</p>
        ) : (
          <pre className="code-block" data-testid="ticket-evidence">
            {JSON.stringify(ticket.evidence, null, 2)}
          </pre>
        )}
      </section>
    </div>
  );
}
