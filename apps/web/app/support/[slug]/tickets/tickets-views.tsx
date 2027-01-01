import type {
  SupportAdminTicket,
  SupportAdminTicketDetail,
  SupportAdminTicketListResponse,
  SupportKbDocument,
  SupportProduct,
  SupportTicketEvidenceLink,
  SupportTicketFixVerificationGetResponse,
  SupportTicketKind,
  SupportTicketSla,
  SupportTicketSlaState,
  SupportTicketStatus,
  SupportTicketStatusFeedbackResponse,
  SupportTicketSuggestionsResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { formatDateTime } from "../../../../lib/datetime";
import { EmptyState, PageHeader, TableWrap } from "../../../components/ui";
import { FilterToolbar } from "../../../components/filter-toolbar";
import { formatUtcAndVn, SupportProductNav } from "../../support-views";
import { AnswerSuggestionPanel } from "./answer-suggestion-panel";
import { DuplicateSuggestionsSection } from "./duplicate-link-actions";
import { ExternalEvidenceSection } from "./external-evidence-section";
import { ProposeKbEditForm } from "./propose-kb-edit-form";
import { SeverityDecisionForm } from "./severity-decision-form";
import { StatusFeedbackPanel } from "./status-feedback-panel";
import { TicketHotfixActions } from "./ticket-hotfix-actions";
import { TicketFixVerificationActions } from "./ticket-fix-verification-actions";
import { TicketStatusActions } from "./ticket-status-actions";
import { CreateTaskFromTicketForm } from "./ticket-task-actions";

export interface SupportTicketsListViewProps {
  product: SupportProduct;
  tickets: SupportAdminTicketListResponse;
  statusFilter: SupportTicketStatus | "";
  timezone?: string | null;
}

export interface SupportTicketDetailViewProps {
  product: SupportProduct;
  ticket: SupportAdminTicket | SupportAdminTicketDetail;
  suggestions?: SupportTicketSuggestionsResponse | null;
  suggestionsUnavailable?: boolean;
  statusFeedback?: SupportTicketStatusFeedbackResponse | null;
  statusFeedbackUnavailable?: boolean;
  /** Caller may change ticket status (support_ticket:read + task:write, TICKET-STATUS-1). */
  canChangeStatus?: boolean;
  /** Caller may record a human SEV decision (support_ticket:read + task:write, P8-09B). */
  canDecideSeverity?: boolean;
  /** Caller may link/unlink an existing hotfix (support_ticket:read + task:write, TICKET-HOTFIX-1). */
  canManageHotfix?: boolean;
  /** Caller may mark/unmark manual duplicate links (support_ticket:read + task:write, P8-07C). */
  canManageDuplicates?: boolean;
  /** Caller may propose KB edits from ticket (support_kb_proposal:create, P9-06B). */
  canProposeKbEdit?: boolean;
  kbDocuments?: readonly SupportKbDocument[];
  /** Caller may publish an approved status feedback draft to the widget (support_ticket:read + task:write, P8-10C). */
  canPublishStatusFeedback?: boolean;
  /** External evidence links & feature flag state (P8-06E). */
  evidenceFeatureEnabled?: boolean;
  evidenceLinks?: readonly SupportTicketEvidenceLink[];
  canFetchEvidence?: boolean;
  /** Post-deploy fix verification state & write permission (TICKET-FIXED-1). */
  fixVerification?: SupportTicketFixVerificationGetResponse | null;
  fixVerificationUnavailable?: boolean;
  canVerifyFix?: boolean;
  /** Feature flag & permission for AI KB answer suggestion (P8-03B). */
  supportAnswerEnabled?: boolean;
  canSuggestAnswer?: boolean;
  timezone?: string | null;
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

const SLA_STATE_BADGE: Record<SupportTicketSlaState, string> = {
  no_severity: "badge badge-neutral",
  on_track: "badge badge-success",
  due_soon: "badge badge-warning",
  overdue: "badge badge-danger",
  stopped: "badge badge-neutral",
};

const SLA_STATE_LABELS: Record<SupportTicketSlaState, string> = {
  no_severity: "Chưa có SEV nên chưa tính SLA",
  on_track: "Đúng hạn",
  due_soon: "Sắp đến hạn",
  overdue: "Quá hạn",
  stopped: "Đã dừng (đã đóng)",
};

function formatSlaVnTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return `${formatDateTime(iso, "Asia/Ho_Chi_Minh")} (UTC+7, Asia/Ho_Chi_Minh)`;
}

function TicketSlaBadge({
  sla,
  testId,
}: {
  sla: SupportTicketSla;
  testId: string;
}) {
  if (sla.state === "no_severity") {
    return (
      <span className={SLA_STATE_BADGE.no_severity} data-testid={testId}>
        {SLA_STATE_LABELS.no_severity}
      </span>
    );
  }

  if (sla.state === "stopped") {
    return (
      <div className="stack-xs">
        <span className={SLA_STATE_BADGE.stopped} data-testid={testId}>
          {SLA_STATE_LABELS.stopped}
        </span>
        {sla.clock_stopped_at ? (
          <span className="text-xs muted tabular-nums">
            Dừng lúc: {formatSlaVnTime(sla.clock_stopped_at)}
          </span>
        ) : null}
        {sla.first_response ? (
          <span className="text-xs muted">
            Phản hồi đầu: {sla.first_response.status === "met" ? "Đạt hạn" : "Lỡ hạn"}
          </span>
        ) : null}
      </div>
    );
  }

  const timingLabel =
    sla.state === "overdue"
      ? `Quá ${sla.overdue_minutes ?? 1} phút`
      : `Còn ${sla.remaining_minutes ?? 0} phút`;

  return (
    <div className="stack-xs">
      <span className={SLA_STATE_BADGE[sla.state]} data-testid={testId}>
        {SLA_STATE_LABELS[sla.state]} · {timingLabel}
      </span>
      {sla.active_due_at ? (
        <span className="text-xs muted tabular-nums">
          Hạn: {formatSlaVnTime(sla.active_due_at)}
        </span>
      ) : null}
    </div>
  );
}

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
        <code>support_ticket:read</code>).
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
  timezone,
}: SupportTicketsListViewProps) {
  const slug = product.project_slug;
  const { items, limit, offset } = tickets;
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[
          { label: "Tổng quan", href: "/dashboard" },
          { label: "Hỗ trợ khách hàng", href: "/support" },
          { label: product.display_name, href: `/support/${encodeURIComponent(slug)}` },
          { label: "Ticket" },
        ]}
        title={`Ticket hỗ trợ — ${product.display_name}`}
        actions={
          <Link href="/support" className="btn btn-secondary btn-sm">
            ← Hỗ trợ khách hàng
          </Link>
        }
      />

      <SupportProductNav slug={slug} activeTab="tickets" canViewTickets={true} />

      <p role="status" className="banner-info" data-testid="tickets-readonly-note">
        Chế độ chỉ xem: thao tác phân loại và xử lý ticket thuộc phạm vi P8-05.
      </p>

      <FilterToolbar activeCount={statusFilter ? 1 : 0} testId="tickets-filter-toolbar">
        <form
          method="get"
          action={`/support/${encodeURIComponent(slug)}/tickets`}
          aria-label="Lọc ticket hỗ trợ"
          className="toolbar"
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
            <Link href={buildTicketsHref(slug, { limit })} className="btn btn-secondary">
              Xoá lọc
            </Link>
          ) : null}
        </form>
      </FilterToolbar>

      {items.length === 0 ? (
        <EmptyState
          testId="tickets-empty"
          title="Không có ticket nào phù hợp."
          description={
            statusFilter
              ? "Thử xóa bộ lọc trạng thái để xem tất cả ticket."
              : "Ticket mới từ khách hàng sẽ hiển thị tại đây."
          }
          action={
            statusFilter ? (
              <Link href={buildTicketsHref(slug, { limit })} className="btn btn-secondary btn-sm">
                Xoá lọc
              </Link>
            ) : undefined
          }
        />
      ) : (
          <TableWrap label="Danh sách ticket hỗ trợ" responsive>
            <table>
              <thead>
                <tr>
                  <th>Loại</th>
                  <th>Tiêu đề</th>
                  <th>Trạng thái</th>
                  <th>SLA</th>
                  <th>Hotfix</th>
                  <th>Phiên bản phát hành</th>
                  <th className="col-secondary">Ngày tạo</th>
                </tr>
              </thead>
              <tbody>
                {items.map((ticket) => (
                  <tr key={ticket.id} data-testid={`ticket-row-${ticket.id}`}>
                    <td data-label="Loại">{TICKET_KIND_LABELS[ticket.kind]}</td>
                    <td data-label="Tiêu đề" data-capture-mask="">
                      <Link
                        href={`/support/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(ticket.id)}`}
                        data-testid={`ticket-link-${ticket.id}`}
                      >
                        {ticket.title}
                      </Link>
                    </td>
                    <td data-label="Trạng thái">
                      <span className={TICKET_STATUS_BADGE[ticket.status]}>
                        {TICKET_STATUS_LABELS[ticket.status]}
                      </span>
                    </td>
                    <td data-label="SLA">
                      <TicketSlaBadge sla={ticket.sla} testId={`ticket-sla-badge-${ticket.id}`} />
                    </td>
                    <td data-label="Hotfix">
                      {ticket.hotfix ? (
                        <span className="badge badge-info" data-testid={`ticket-hotfix-badge-${ticket.id}`}>
                          {ticket.hotfix.incident_id}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="Phiên bản phát hành">
                      {ticket.release_version ? <code>{ticket.release_version}</code> : "—"}{" "}
                      {ticket.release_version_unverified ? (
                        <span className="badge badge-warning">chưa xác minh</span>
                      ) : null}
                    </td>
                    <td data-label="Ngày tạo" className="col-secondary">{formatUtcAndVn(ticket.created_at, timezone)}</td>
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
  suggestions = null,
  suggestionsUnavailable = false,
  statusFeedback = null,
  statusFeedbackUnavailable = false,
  canChangeStatus = false,
  canDecideSeverity = false,
  canManageHotfix = false,
  canManageDuplicates = false,
  canProposeKbEdit = false,
  kbDocuments = [],
  canPublishStatusFeedback = false,
  evidenceFeatureEnabled = false,
  evidenceLinks = [],
  canFetchEvidence = false,
  fixVerification = null,
  fixVerificationUnavailable = false,
  canVerifyFix = false,
  supportAnswerEnabled = false,
  canSuggestAnswer = false,
  timezone,
}: SupportTicketDetailViewProps) {
  const slug = product.project_slug;
  const duplicateOf = "duplicateOf" in ticket ? ticket.duplicateOf : null;
  const duplicates = "duplicates" in ticket ? ticket.duplicates : [];

  return (
    <div className="stack">
      <p className="cluster">
        <Link href={`/support/${encodeURIComponent(slug)}/tickets`}>← Danh sách ticket</Link>
        <Link href={`/support/${encodeURIComponent(slug)}`}>Sản phẩm hỗ trợ</Link>
      </p>
      <h1>Chi tiết ticket — {ticket.title}</h1>

      <SupportProductNav slug={slug} activeTab="tickets" canViewTickets={true} />

      <p role="status" className="banner-info" data-testid="ticket-pii-note">
        Nội dung đã được che PII tự động trước khi lưu trữ.
      </p>

      <section className="section-block card stack-sm" data-testid="ticket-metadata">
        <h2>Thông tin ticket</h2>
        <dl className="detail-dl">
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
            <code data-testid="ticket-tenant-short" data-capture-mask="">
              {truncateIdentityRef(ticket.tenant_hash)}
            </code>
          </dd>
          <dt>Mã người dùng cuối (rút gọn)</dt>
          <dd>
            <code data-testid="ticket-end-user-short" data-capture-mask="">
              {truncateIdentityRef(ticket.end_user_ref)}
            </code>
          </dd>
          <dt>Chấp thuận gửi evidence</dt>
          <dd>
            {ticket.evidence_consent ? "Đã đồng ý" : "Không"}
            {ticket.consent_at ? ` (${formatUtcAndVn(ticket.consent_at, timezone)})` : ""}
          </dd>
          <dt>Ngày tạo</dt>
          <dd>{formatUtcAndVn(ticket.created_at, timezone)}</dd>
        </dl>
      </section>

      <section className="section-block card stack-sm" data-testid="ticket-status-section">
        <h2>Trạng thái</h2>
        <p>
          Trạng thái hiện tại:{" "}
          <span className={TICKET_STATUS_BADGE[ticket.status]} data-testid="ticket-status-badge">
            {TICKET_STATUS_LABELS[ticket.status]}
          </span>
        </p>
        {canChangeStatus ? (
          <TicketStatusActions
            productId={product.id}
            ticketId={ticket.id}
            currentStatus={ticket.status}
          />
        ) : null}
      </section>

      <section className="section-block card stack-sm" data-testid="ticket-sla-section">
        <h2>SLA</h2>
        <div>
          <TicketSlaBadge sla={ticket.sla} testId="ticket-sla-badge" />
        </div>
        {ticket.sla.state !== "no_severity" && ticket.sla.severity !== null ? (
          <>
            <dl className="detail-dl">
              <dt>Mức SEV đã chốt</dt>
              <dd>
                <code>{ticket.sla.severity}</code>
                {ticket.sla.targets
                  ? ` (phản hồi đầu ${ticket.sla.targets.first_response_minutes} phút, cập nhật mỗi ${ticket.sla.targets.update_interval_minutes} phút)`
                  : ""}
              </dd>
              {ticket.sla.first_response ? (
                <>
                  <dt>Phản hồi đầu tiên</dt>
                  <dd>
                    Hạn: {formatSlaVnTime(ticket.sla.first_response.due_at)} ·{" "}
                    {ticket.sla.first_response.status === "met"
                      ? ticket.sla.first_response.responded_at
                        ? `Đạt hạn (phản hồi lúc ${formatSlaVnTime(ticket.sla.first_response.responded_at)})`
                        : `Đạt hạn (đóng trước hạn lúc ${formatSlaVnTime(ticket.sla.clock_stopped_at)})`
                      : ticket.sla.first_response.status === "breached"
                        ? `Lỡ hạn (quá ${ticket.sla.first_response.overdue_minutes ?? 1} phút${
                            ticket.sla.first_response.responded_at
                              ? `, phản hồi lúc ${formatSlaVnTime(ticket.sla.first_response.responded_at)}`
                              : ""
                          })`
                        : `Đang chờ (còn ${ticket.sla.first_response.remaining_minutes ?? 0} phút)`}
                  </dd>
                </>
              ) : null}
              <dt>Cập nhật định kỳ kế tiếp</dt>
              <dd>
                {ticket.sla.next_update ? (
                  <>
                    Hạn: {formatSlaVnTime(ticket.sla.next_update.due_at)} ·{" "}
                    {ticket.sla.next_update.status === "breached"
                      ? `Quá hạn (quá ${ticket.sla.next_update.overdue_minutes ?? 1} phút)`
                      : `Đang chờ (còn ${ticket.sla.next_update.remaining_minutes ?? 0} phút)`}
                    {" · "}Lần phản hồi gần nhất: {formatSlaVnTime(ticket.sla.next_update.last_response_at)}
                  </>
                ) : ticket.sla.state === "stopped" ? (
                  `Đã dừng đồng hồ khi đóng ticket lúc ${formatSlaVnTime(ticket.sla.clock_stopped_at)} (không có hạn mới).`
                ) : (
                  "Chưa có phản hồi đầu — chưa tính hạn cập nhật kế tiếp."
                )}
              </dd>
            </dl>
            <p className="text-sm muted">
              Tính theo giờ liên tục 24/7; hiển thị theo múi giờ Asia/Ho_Chi_Minh.
            </p>
          </>
        ) : null}
      </section>

      <section className="section-block card stack-sm" data-testid="ticket-hotfix-section">
        <h2>Hotfix</h2>
        <TicketHotfixActions
          productId={product.id}
          ticketId={ticket.id}
          hotfix={ticket.hotfix}
          canManageHotfix={canManageHotfix}
        />
      </section>

      <section className="section-block card stack-sm">
        <h2>Mô tả</h2>
        <pre className="code-block" data-testid="ticket-description" data-capture-mask="">
          {ticket.description}
        </pre>
      </section>

        <section className="section-block card stack-sm">
        <h2>Evidence (JSON đã che PII)</h2>
        {ticket.evidence === null ? (
          <p data-testid="ticket-evidence-empty">Không có dữ liệu evidence đính kèm.</p>
        ) : (
          <pre className="code-block code-block-scroll" data-testid="ticket-evidence" data-capture-mask="">
            {JSON.stringify(ticket.evidence, null, 2)}
          </pre>
        )}
      </section>

      <ExternalEvidenceSection
        productId={product.id}
        ticketId={ticket.id}
        evidenceFeatureEnabled={evidenceFeatureEnabled}
        initialLinks={evidenceLinks}
        canFetchEvidence={canFetchEvidence}
        hasConsent={ticket.evidence_consent === true}
        timezone={timezone}
      />

      {suggestionsUnavailable ? (
        <p role="status" className="banner-info" data-testid="ticket-suggestions-unavailable">
          Không thể tải gợi ý hỗ trợ cho ticket này (không đủ quyền hoặc tạm thời gián đoạn).
        </p>
      ) : suggestions ? (
        <section className="section-block card stack-sm" data-testid="ticket-suggestions-panel">
          <h2>Gợi ý (chỉ tham khảo, cần người xác nhận)</h2>
          <p className="text-sm muted">
            Tạo lúc {formatUtcAndVn(suggestions.generated_at, timezone)} — chỉ đọc, không tự động tạo task hay
            gửi thông báo.
          </p>

          <div className="stack-xs" data-testid="suggestions-triage">
            <h3>Phân loại (Triage)</h3>
            <p>
              Nhóm: <code>{suggestions.bundle.triage.category}</code> · Độ tin cậy:{" "}
              <code>{suggestions.bundle.triage.confidence.toFixed(2)}</code> · Leo thang:{" "}
              {suggestions.bundle.triage.escalate ? "Có" : "Không"}
            </p>
            {suggestions.bundle.triage.escalationReasons.length > 0 ? (
              <p className="text-sm muted">
                Lý do leo thang: {suggestions.bundle.triage.escalationReasons.join(", ")}
              </p>
            ) : null}
          </div>

          <DuplicateSuggestionsSection
            productId={product.id}
            productSlug={slug}
            ticketId={ticket.id}
            candidates={suggestions.bundle.duplicates.candidates}
            globalReasons={suggestions.bundle.duplicates.reasons}
            initialDuplicateOf={duplicateOf}
            duplicates={duplicates}
            canManageDuplicates={canManageDuplicates}
          />

          <div className="stack-xs" data-testid="suggestions-severity">
            <h3>Mức độ (SEV) &amp; SLA gợi ý</h3>
            <p>
              SEV gợi ý: <code>{suggestions.bundle.severity.suggested}</code> · SLA phản hồi đầu:{" "}
              <code>{suggestions.bundle.severity.slaTargets.first_response_minutes} phút</code> · Cập
              nhật định kỳ:{" "}
              <code>{suggestions.bundle.severity.slaTargets.update_interval_minutes} phút</code>
            </p>
            {suggestions.bundle.severity.reasons.length > 0 ? (
              <p className="text-sm muted">
                Lý do: {suggestions.bundle.severity.reasons.join(", ")}
              </p>
            ) : null}
            {suggestions.severity_decision ? (
              <p data-testid="severity-decision-current">
                SEV do người chốt: <code>{suggestions.severity_decision.selected}</code>
                {suggestions.severity_decision.overridden
                  ? ` (khác gợi ý ${suggestions.severity_decision.suggested})`
                  : " (đồng ý với gợi ý)"}{" "}
                · SLA phản hồi đầu:{" "}
                <code>{suggestions.severity_decision.sla_targets.first_response_minutes} phút</code> ·
                GitHub user ID <code>{suggestions.severity_decision.decided_by_github_user_id}</code> lúc{" "}
                {formatUtcAndVn(suggestions.severity_decision.decided_at, timezone)}
                <br />
                <span className="text-sm muted">Lý do: {suggestions.severity_decision.reason}</span>
              </p>
            ) : (
              <p className="text-sm muted" data-testid="severity-decision-none">
                Chưa có người chốt SEV cho ticket này.
              </p>
            )}
            {canDecideSeverity ? (
              <SeverityDecisionForm
                productId={product.id}
                ticketId={ticket.id}
                suggested={suggestions.bundle.severity.suggested}
                isSecurity={
                  (ticket.kind as string) === "security" ||
                  suggestions.bundle.triage.category === "security"
                }
              />
            ) : null}
          </div>

          <div className="stack-xs" data-testid="suggestions-task-draft">
            <h3>Bản nháp task kỹ thuật</h3>
            {suggestions.linked_task !== null ? (
              <p data-testid="suggestions-linked-task">
                Đã liên kết task:{" "}
                <Link
                  href={`/projects/${encodeURIComponent(suggestions.linked_task.project_slug)}/tasks/${suggestions.linked_task.number}`}
                  data-testid="suggestions-linked-task-link"
                >
                  {suggestions.linked_task.project_slug}#{suggestions.linked_task.number}
                </Link>
              </p>
            ) : (ticket.kind as string) === "security" ||
              suggestions.bundle.triage.category === "security" ? (
              <p className="text-sm muted" data-testid="suggestions-task-draft-security">
                Ticket bảo mật yêu cầu xử lý thủ công — không tạo task tự động từ ticket này.
              </p>
            ) : suggestions.bundle.task_draft === null ? (
              <p className="text-sm muted" data-testid="suggestions-task-draft-denied">
                Không có bản nháp task ({suggestions.bundle.task_draft_denied_reason ?? "không đủ quyền"}).
              </p>
            ) : (
              <div className="stack-xs">
                <p className="text-sm muted">
                  Nhãn: {suggestions.bundle.task_draft.labels.join(", ")}
                </p>
                <CreateTaskFromTicketForm
                  productId={product.id}
                  ticketId={ticket.id}
                  initialTitle={suggestions.bundle.task_draft.title}
                  initialBody={suggestions.bundle.task_draft.body}
                  labels={suggestions.bundle.task_draft.labels}
                />
              </div>
            )}
          </div>

          <div className="stack-xs" data-testid="suggestions-status-feedback">
            <h3>Bản nháp thông báo người dùng cuối</h3>
            <p className="text-sm muted">
              Loại thông báo: <code>{suggestions.bundle.status_feedback.messageKind}</code> — Tiêu
              đề: <strong>{suggestions.bundle.status_feedback.subject}</strong>
            </p>
            <pre className="code-block">{suggestions.bundle.status_feedback.body}</pre>
            {suggestions.bundle.status_feedback.blocked.length > 0 ? (
              <p className="text-sm muted">
                Chặn tự động: {suggestions.bundle.status_feedback.blocked.join(", ")}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <StatusFeedbackPanel
        productId={product.id}
        ticketId={ticket.id}
        initialDraft={statusFeedback}
        initialUnavailable={statusFeedbackUnavailable}
        canPublish={canPublishStatusFeedback}
        timezone={timezone}
      />

      <AnswerSuggestionPanel
        productId={product.id}
        ticketId={ticket.id}
        initialQuery={ticket.title}
        enabled={supportAnswerEnabled}
        canSuggest={canSuggestAnswer}
      />

      <section
        className="section-block card stack-sm"
        data-testid="ticket-fix-verification-section"
      >
        <h2>Xác nhận đã sửa</h2>
        {ticket.kind !== "bug" ? (
          <p className="text-sm muted" data-testid="fix-verification-not-a-bug">
            Chỉ áp dụng xác nhận đã sửa sau deploy cho ticket loại lỗi (bug).
          </p>
        ) : (
          <TicketFixVerificationActions
            productId={product.id}
            ticketId={ticket.id}
            initialData={fixVerification}
            initialUnavailable={fixVerificationUnavailable}
            canVerify={canVerifyFix}
            timezone={timezone}
          />
        )}
      </section>

      {canProposeKbEdit ? (
        <ProposeKbEditForm
          productId={product.id}
          productSlug={slug}
          ticketId={ticket.id}
          documents={kbDocuments}
        />
      ) : null}
    </div>
  );
}
