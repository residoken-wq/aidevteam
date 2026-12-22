import type {
  KbProposalStatus,
  SupportKbProposalRecord,
  SupportProduct,
} from "@aidevteam/contracts";
import Link from "next/link";
import { EmptyState, PageHeader } from "../../../../components/ui";
import { FilterToolbar } from "../../../../components/filter-toolbar";
import { formatUtcAndVn, SupportProductNav } from "../../../support-views";
import { KbProposalReviewActions } from "./kb-proposal-actions";

export interface SupportKbProposalsViewProps {
  slug: string;
  orgSlug: string | null;
  canRead: boolean;
  canReview: boolean;
  currentGithubUserId: number | null;
  product: SupportProduct | null;
  proposals: readonly SupportKbProposalRecord[];
  statusFilter: KbProposalStatus | "";
  timezone?: string | null;
}

const STATUS_LABELS: Record<KbProposalStatus, string> = {
  pending: "Chờ duyệt (pending)",
  approved: "Đã duyệt (approved)",
  rejected: "Đã từ chối (rejected)",
};

const STATUS_BADGE: Record<KbProposalStatus, string> = {
  pending: "badge badge-warning",
  approved: "badge badge-success",
  rejected: "badge badge-neutral",
};

function buildProposalsHref(slug: string, status?: KbProposalStatus | ""): string {
  const base = `/support/${encodeURIComponent(slug)}/kb/proposals`;
  return status ? `${base}?status=${encodeURIComponent(status)}` : base;
}

export function SupportKbProposalsForbiddenView({
  slug,
  orgSlug,
}: {
  slug: string;
  orgSlug: string | null;
}) {
  return (
    <div className="stack">
      <p>
        <Link href={`/support/${encodeURIComponent(slug)}`}>← Quay lại sản phẩm hỗ trợ</Link>
      </p>
      <h1>Đề xuất sửa KB {orgSlug ? `— ${orgSlug}` : ""}</h1>
      <p role="status" data-testid="kb-proposals-forbidden">
        Bạn chưa có quyền xem danh sách đề xuất sửa KB trong tổ chức này.
      </p>
    </div>
  );
}

/**
 * Product-scoped Support KB Edit Proposals view (P9-06B).
 * Untrusted feedback excerpts are strictly rendered as plain text inside a labeled frame.
 */
export function SupportKbProposalsView({
  slug,
  orgSlug,
  canRead,
  canReview,
  currentGithubUserId,
  product,
  proposals,
  statusFilter,
  timezone,
}: SupportKbProposalsViewProps) {
  if (!canRead || product === null) {
    return <SupportKbProposalsForbiddenView slug={slug} orgSlug={orgSlug} />;
  }

  return (
    <div className="stack">
      <PageHeader
        title={`Đề xuất sửa KB — ${product.display_name}`}
        breadcrumbs={[
          { label: "Hỗ trợ", href: "/support" },
          { label: product.display_name, href: `/support/${encodeURIComponent(slug)}` },
          { label: "Tài liệu KB", href: `/support/${encodeURIComponent(slug)}/kb` },
          { label: "Đề xuất sửa KB" },
        ]}
        subtitle={
          <span>
            Sản phẩm: <code>{product.product_slug}</code> · Tổng số hiển thị: {proposals.length}
          </span>
        }
      />

      <SupportProductNav
        slug={slug}
        activeTab="kb-proposals"
        canViewTickets={true}
        canViewProposals={true}
      />

      <FilterToolbar label="Lọc theo trạng thái đề xuất">
        <div className="cluster">
          {[
            { label: "Tất cả", status: "" as const },
            { label: "Chờ duyệt", status: "pending" as const },
            { label: "Đã duyệt", status: "approved" as const },
            { label: "Đã từ chối", status: "rejected" as const },
          ].map((item) => {
            const active = statusFilter === item.status;
            return (
              <Link
                key={item.status || "all"}
                href={buildProposalsHref(slug, item.status)}
                className={active ? "btn-primary" : "btn-secondary"}
                aria-current={active ? "page" : undefined}
              >
                {item.label}
              </Link>
            );
          })}
        </div>
      </FilterToolbar>

      {proposals.length === 0 ? (
        <EmptyState
          title="Chưa có đề xuất sửa KB nào"
          description="Tạo đề xuất sửa KB từ trang chi tiết ticket (dành cho maintainer và org_admin)."
        />
      ) : (
        <div className="stack">
          {proposals.map((p) => {
            const isSelfCreated =
              currentGithubUserId !== null &&
              p.created_by_github_user_id === currentGithubUserId;

            return (
              <article
                key={p.id}
                className="card stack-sm"
                data-testid={`proposal-card-${p.id}`}
              >
                <div className="row-between">
                  <div className="cluster">
                    <span className={STATUS_BADGE[p.status]} data-testid={`proposal-status-${p.id}`}>
                      {STATUS_LABELS[p.status]}
                    </span>
                    <code>{p.change_kind}</code>
                    <span className="text-sm muted">
                      Tài liệu: <code>{p.document_id}</code> (rev {p.base_revision})
                    </span>
                  </div>
                  <span className="text-sm muted">{formatUtcAndVn(p.created_at, timezone)}</span>
                </div>

                <p className="text-sm">
                  Ticket nguồn:{" "}
                  <Link
                    href={`/support/${encodeURIComponent(slug)}/tickets/${encodeURIComponent(p.ticket_id)}`}
                  >
                    <code>{p.ticket_id}</code>
                  </Link>{" "}
                  · Người tạo: GitHub user ID <code>{p.created_by_github_user_id}</code>
                  {p.reviewed_by_github_user_id !== null ? (
                    <>
                      {" "}
                      · Người duyệt: GitHub user ID <code>{p.reviewed_by_github_user_id}</code>
                      {p.reviewed_at ? ` (${formatUtcAndVn(p.reviewed_at, timezone)})` : ""}
                    </>
                  ) : null}
                </p>

                {p.stale ? (
                  <p
                    role="alert"
                    className="banner-warning"
                    data-testid={`proposal-stale-warning-${p.id}`}
                  >
                    Cảnh báo: Tài liệu KB đã có phiên bản mới hơn (đề xuất đã cũ — stale). Không
                    thể duyệt đề xuất này; vui lòng tạo đề xuất mới trên phiên bản KB hiện hành.
                  </p>
                ) : null}

                {p.warnings.length > 0 ? (
                  <p className="text-sm muted" data-testid={`proposal-warnings-${p.id}`}>
                    Cảnh báo kiểm tra: <code>{p.warnings.join(", ")}</code>
                  </p>
                ) : null}

                <div className="stack-xs">
                  <strong className="text-sm">Ghi chú kiểm tra (mã cố định):</strong>
                  <p className="text-sm muted">
                    <code>{p.reviewer_notes.join(", ")}</code>
                  </p>
                </div>

                <section
                  aria-label="Phản hồi chưa kiểm chứng"
                  className="stack-xs"
                  data-testid={`proposal-untrusted-box-${p.id}`}
                >
                  <strong className="text-sm">Phản hồi chưa kiểm chứng</strong>
                  <pre className="code-block code-block-scroll">
                    {p.untrusted_feedback_excerpt}
                  </pre>
                </section>

                {canReview && p.status === "pending" ? (
                  <KbProposalReviewActions
                    productId={product.id}
                    proposalId={p.id}
                    isSelfCreated={isSelfCreated}
                    isStale={p.stale}
                  />
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
