import {
  DOCS_DRAFT_STATES,
  DOCS_DRAFT_STATUS_BANNER,
  type DocsDraft,
  type DocsDraftPerson,
  type DocsDraftState,
} from "@aidevteam/contracts";
import Link from "next/link";
import { formatDateTime } from "../../../../lib/datetime";
import { FilterToolbar } from "../../../components/filter-toolbar";
import { EmptyState, TableWrap } from "../../../components/ui";
import { DocsDraftGenerateForm, DocsDraftTransitionActions } from "./docs-draft-actions";

const STATE_LABEL: Record<DocsDraftState, string> = {
  DRAFT: "Bản nháp (DRAFT)",
  REVIEWED: "Đã rà soát (REVIEWED)",
  PUBLISHED: "Đã xuất bản (PUBLISHED)",
};

const STATE_BADGE: Record<DocsDraftState, string> = {
  DRAFT: "badge badge-warning",
  REVIEWED: "badge badge-info",
  PUBLISHED: "badge badge-success",
};

function personName(p: DocsDraftPerson): string {
  return p.githubLogin ?? `GitHub ID ${p.githubUserId}`;
}

function buildListHref(slug: string, state?: DocsDraftState | ""): string {
  const base = `/projects/${encodeURIComponent(slug)}/docs-drafts`;
  return state ? `${base}?state=${encodeURIComponent(state)}` : base;
}

export function DocsDraftsForbiddenView({ slug }: { slug: string }) {
  return (
    <div className="stack">
      <p>
        <Link href={`/projects/${encodeURIComponent(slug)}`}>← Quay lại dự án</Link>
      </p>
      <h2>Tài liệu phát hành</h2>
      <p role="status" data-testid="docs-drafts-forbidden">
        Bạn chưa có quyền xem bản nháp tài liệu phát hành trong tổ chức này.
      </p>
    </div>
  );
}

export interface DocsDraftsListViewProps {
  slug: string;
  projectName: string;
  drafts: readonly DocsDraft[];
  stateFilter: DocsDraftState | "";
  canGenerate: boolean;
  timezone?: string | null;
}

export function DocsDraftsListView({
  slug,
  projectName,
  drafts,
  stateFilter,
  canGenerate,
  timezone,
}: DocsDraftsListViewProps) {
  const encodedSlug = encodeURIComponent(slug);

  return (
    <div className="stack">
      <h2>Bản nháp tài liệu phát hành — {projectName}</h2>

      {canGenerate ? <DocsDraftGenerateForm slug={slug} /> : null}

      <FilterToolbar label="Lọc bản nháp theo trạng thái">
        <div className="cluster">
          {[
            { label: "Tất cả", value: "" as const },
            ...DOCS_DRAFT_STATES.map((s) => ({ label: STATE_LABEL[s], value: s })),
          ].map((opt) => {
            const active = stateFilter === opt.value;
            return (
              <Link
                key={opt.value || "all"}
                href={buildListHref(slug, opt.value)}
                className={active ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
                aria-current={active ? "page" : undefined}
              >
                {opt.label}
              </Link>
            );
          })}
        </div>
      </FilterToolbar>

      {drafts.length === 0 ? (
        <EmptyState
          testId="empty-docs-drafts"
          title="Chưa có bản nháp tài liệu nào."
          description={
            canGenerate
              ? "Dùng biểu mẫu Sinh bản nháp ở trên để tạo bản nháp DRAFT cho một release."
              : "Maintainer hoặc org_admin có thể sinh bản nháp khi cờ DOCS_DRAFT_ENABLED được bật."
          }
        />
      ) : (
        <TableWrap label="Danh sách bản nháp tài liệu phát hành" responsive>
          <table>
            <thead>
              <tr>
                <th>Phiên bản</th>
                <th>Target SHA</th>
                <th>Trạng thái</th>
                <th>Model</th>
                <th className="col-secondary">Tạo lúc</th>
                <th>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              {drafts.map((draft) => (
                <tr key={draft.id} data-testid={`docs-draft-row-${draft.id}`}>
                  <td data-label="Phiên bản">
                    <strong>{draft.releaseVersion}</strong>
                  </td>
                  <td data-label="Target SHA">
                    <code>{draft.targetSha.slice(0, 12)}</code>
                  </td>
                  <td data-label="Trạng thái">
                    <div className="stack-xs">
                      <span className={STATE_BADGE[draft.state]} data-testid={`docs-draft-state-${draft.id}`}>
                        {STATE_LABEL[draft.state]}
                      </span>
                      {draft.state === "DRAFT" ? (
                        <span className="text-sm text-status-warning">
                          {DOCS_DRAFT_STATUS_BANNER}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td data-label="Model">
                    <code>{draft.model}</code>
                  </td>
                  <td data-label="Tạo lúc" className="col-secondary">
                    <time dateTime={draft.createdAt}>{formatDateTime(draft.createdAt, timezone)}</time>
                  </td>
                  <td data-label="Chi tiết">
                    <Link
                      href={`/projects/${encodedSlug}/docs-drafts/${encodeURIComponent(draft.id)}`}
                      data-testid={`docs-draft-detail-link-${draft.id}`}
                    >
                      Xem chi tiết
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}

export interface DocsDraftDetailViewProps {
  slug: string;
  draft: DocsDraft;
  viewerGithubUserId: number | null;
  canReview: boolean;
  canPublish: boolean;
  timezone?: string | null;
}

/**
 * Detail view for a release documentation draft (P9-01C).
 * Every field returned by the model is rendered strictly as plain React text, never as HTML.
 */
export function DocsDraftDetailView({
  slug,
  draft,
  viewerGithubUserId,
  canReview,
  canPublish,
  timezone,
}: DocsDraftDetailViewProps) {
  const { content } = draft;
  const encodedSlug = encodeURIComponent(slug);

  return (
    <div className="stack" data-testid={`docs-draft-detail-${draft.id}`}>
      <div className="cluster-between">
        <Link href={`/projects/${encodedSlug}/docs-drafts`} className="btn btn-secondary btn-sm">
          ← Danh sách bản nháp
        </Link>
        <span className={STATE_BADGE[draft.state]} data-testid="docs-draft-detail-state">
          {STATE_LABEL[draft.state]}
        </span>
      </div>

      {draft.state === "DRAFT" ? (
        <div
          role="status"
          className="banner-warning"
          data-testid="docs-draft-unapproved-banner"
        >
          <strong>{DOCS_DRAFT_STATUS_BANNER}</strong> — Nội dung do AI soạn thảo chỉ mang tính
          tham khảo, cần người rà soát trước khi đánh dấu xuất bản.
        </div>
      ) : null}

      {draft.state !== "DRAFT" && !draft.publication && !draft.review?.current ? (
        <div role="status" className="banner-warning" data-testid="docs-draft-review-stale-banner">
          Chưa có lượt rà soát nào gắn với digest nội dung hiện tại (bản ghi cũ hoặc nội dung đã đổi).
          Cần một người không phải tác giả rà soát lại trước khi xuất bản.
        </div>
      ) : null}

      {draft.state === "PUBLISHED" ? (
        <div role="status" className="banner-info" data-testid="docs-draft-published-banner">
          Đã đánh dấu xuất bản trong Control Center. Thao tác này chỉ cập nhật trạng thái bản ghi,
          không tự ghi file lên repo hay gọi GitHub.
        </div>
      ) : null}

      {draft.contentTruncated ? (
        <div role="status" className="banner-warning" data-testid="docs-draft-truncated-banner">
          Model không nhận đủ dữ liệu PR của release (vượt giới hạn ký tự hoặc PR chưa được đồng bộ);
          hãy đối chiếu bản nháp với danh sách PR trong release manifest.
        </div>
      ) : null}

      <section className="card stack-sm" data-testid="docs-draft-metadata">
        <div className="cluster-between">
          <h2>Bản nháp release {draft.releaseVersion}</h2>
          <DocsDraftTransitionActions
            slug={slug}
            draft={draft}
            viewerGithubUserId={viewerGithubUserId}
            canReview={canReview}
            canPublish={canPublish}
          />
        </div>
        <dl className="detail-dl">
          <dt>Phiên bản phát hành</dt>
          <dd data-testid="docs-draft-release-version">{draft.releaseVersion}</dd>
          <dt>Target SHA</dt>
          <dd>
            <code data-testid="docs-draft-target-sha">{draft.targetSha}</code>
          </dd>
          <dt>Model</dt>
          <dd>
            <code data-testid="docs-draft-model">{draft.model}</code>
          </dd>
          <dt>Tạo lúc</dt>
          <dd>
            <time dateTime={draft.createdAt}>{formatDateTime(draft.createdAt, timezone)}</time>
          </dd>
          <dt>Cập nhật lúc</dt>
          <dd>
            <time dateTime={draft.updatedAt}>{formatDateTime(draft.updatedAt, timezone)}</time>
          </dd>
          <dt>Tác giả</dt>
          <dd data-testid="docs-draft-authors">{draft.authors.map(personName).join(", ")}</dd>
          <dt>Digest nội dung</dt>
          <dd>
            {draft.contentDigest ? (
              <code data-testid="docs-draft-content-digest">{draft.contentDigest}</code>
            ) : (
              "Chưa có (không tìm thấy release manifest khớp)"
            )}
          </dd>
          <dt>Digest release manifest</dt>
          <dd>{draft.releaseManifestDigest ? <code>{draft.releaseManifestDigest}</code> : "Chưa có"}</dd>
          <dt>Người rà soát</dt>
          <dd data-testid="docs-draft-reviewer">
            {draft.review ? (
              <>
                {personName(draft.review.reviewer)} ·{" "}
                <time dateTime={draft.review.reviewedAt}>
                  {formatDateTime(draft.review.reviewedAt, timezone)}
                </time>
                {draft.review.current ? null : " · không còn khớp nội dung hiện tại"}
              </>
            ) : (
              "Chưa có"
            )}
          </dd>
          <dt>Người xuất bản</dt>
          <dd data-testid="docs-draft-publisher">
            {draft.publication ? (
              <>
                {personName(draft.publication.publisher)} ·{" "}
                <time dateTime={draft.publication.publishedAt}>
                  {formatDateTime(draft.publication.publishedAt, timezone)}
                </time>{" "}
                · phiên bản tài liệu {draft.publication.version}
              </>
            ) : (
              "Chưa có"
            )}
          </dd>
        </dl>
      </section>

      <section className="card stack-sm" data-testid="docs-draft-release-notes">
        <h3>1. Ghi chú phát hành — {content.releaseNotes.title}</h3>
        <p className="pre-wrap">{content.releaseNotes.summary}</p>

        {content.releaseNotes.highlights.length > 0 ? (
          <div className="stack-xs">
            <h4>Điểm nổi bật</h4>
            <ul className="stack-xs">
              {content.releaseNotes.highlights.map((item, idx) => (
                <li key={`${item.category}-${idx}`}>
                  <code>[{item.category}]</code> {item.description}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {content.releaseNotes.knownIssues.length > 0 ? (
          <div className="stack-xs">
            <h4>Vấn đề đã biết</h4>
            <ul className="stack-xs">
              {content.releaseNotes.knownIssues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {content.releaseNotes.rollbackNotes ? (
          <div className="stack-xs">
            <h4>Ghi chú rollback</h4>
            <p className="pre-wrap">{content.releaseNotes.rollbackNotes}</p>
          </div>
        ) : null}
      </section>

      <section className="card stack-sm" data-testid="docs-draft-faq">
        <h3>2. Câu hỏi thường gặp (FAQ)</h3>
        {content.faqEntries.length === 0 ? (
          <p className="muted text-sm">Không có mục FAQ nào được gợi ý.</p>
        ) : (
          <div className="stack-sm">
            {content.faqEntries.map((entry, idx) => (
              <article key={idx} className="stack-xs">
                <h4>{entry.question}</h4>
                <p className="pre-wrap">{entry.answer}</p>
                <p className="text-sm muted">
                  Vai trò ảnh hưởng:{" "}
                  {entry.affectedRoles.length > 0 ? entry.affectedRoles.join(", ") : "Không rõ"}
                  {entry.screenPath ? (
                    <>
                      {" · "}Màn hình: <code>{entry.screenPath}</code>
                    </>
                  ) : null}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="card stack-sm" data-testid="docs-draft-user-doc-changes">
        <h3>3. Bảng đối chiếu thay đổi tài liệu người dùng</h3>
        {content.userDocChanges.length === 0 ? (
          <p className="muted text-sm">Không có thay đổi tài liệu người dùng nào được gợi ý.</p>
        ) : (
          <TableWrap label="Đối chiếu thay đổi tài liệu người dùng" responsive>
            <table>
              <thead>
                <tr>
                  <th>Thay đổi</th>
                  <th>Màn hình</th>
                  <th>Vai trò</th>
                  <th>Mục USER_GUIDE</th>
                  <th>Cần cập nhật /guide</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {content.userDocChanges.map((row, idx) => (
                  <tr key={idx}>
                    <td data-label="Thay đổi">{row.changeSummary}</td>
                    <td data-label="Màn hình">
                      <code>{row.screenPath}</code>
                    </td>
                    <td data-label="Vai trò">{row.affectedRoles.join(", ")}</td>
                    <td data-label="Mục USER_GUIDE">{row.userGuideSection}</td>
                    <td data-label="Cần cập nhật /guide">{row.updateGuidePage ? "Có" : "Không"}</td>
                    <td data-label="Trạng thái">
                      <code>{row.status}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>
    </div>
  );
}
