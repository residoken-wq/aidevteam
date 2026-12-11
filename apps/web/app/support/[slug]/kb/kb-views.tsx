import type {
  SupportEnvironment,
  SupportKbDocument,
  SupportKbDocumentStatus,
  SupportKbSearchResponse,
  SupportProduct,
  SupportProductEnvironment,
} from "@aidevteam/contracts";
import Link from "next/link";
import { EmptyState, TableWrap } from "../../../components/ui";
import { PageWithCreate } from "../../../components/collapsible-create";
import { FilterToolbar } from "../../../components/filter-toolbar";
import { MobileCardList } from "../../../components/responsive-list";
import { formatUtcAndVn, SupportProductNav } from "../../support-views";
import { CreateKbDraftForm, KbDocActions } from "./kb-actions";

export interface SupportKbViewProps {
  slug: string;
  orgSlug: string | null;
  canRead: boolean;
  canWrite: boolean;
  canViewTickets?: boolean;
  product: SupportProduct | null;
  documents: readonly SupportKbDocument[];
  statusFilter: SupportKbDocumentStatus | "";
  selectedDoc: SupportKbDocument | null;
  environments: readonly SupportProductEnvironment[];
  searchQuery: string;
  searchReleaseVersion: string;
  searchEnvironment: SupportEnvironment | "";
  searchResult: SupportKbSearchResponse | null;
}

const KB_STATUS_LABELS: Record<SupportKbDocumentStatus, string> = {
  draft: "Bản nháp (draft)",
  approved: "Đã duyệt (approved)",
  archived: "Đã lưu trữ (archived)",
};

const KB_STATUS_BADGE: Record<SupportKbDocumentStatus, string> = {
  draft: "badge badge-warning",
  approved: "badge badge-success",
  archived: "badge badge-neutral",
};

function shortSha256(sha: string): string {
  return sha.length > 12 ? `${sha.slice(0, 12)}…` : sha;
}

function formatVersionRange(min: string | null, max: string | null): string {
  if (min === null && max === null) return "Tất cả phiên bản";
  if (min !== null && max !== null) return `${min} – ${max}`;
  if (min !== null) return `>= ${min}`;
  return `<= ${max}`;
}

function buildKbHref(
  slug: string,
  params: {
    status?: string;
    doc?: string;
    q?: string;
    release_version?: string;
    environment?: string;
  },
): string {
  const sp = new URLSearchParams();
  if (params.status) sp.set("status", params.status);
  if (params.doc) sp.set("doc", params.doc);
  if (params.q) sp.set("q", params.q);
  if (params.release_version) sp.set("release_version", params.release_version);
  if (params.environment) sp.set("environment", params.environment);
  const qs = sp.toString();
  const base = `/support/${encodeURIComponent(slug)}/kb`;
  return qs ? `${base}?${qs}` : base;
}

/**
 * Product/version-scoped Knowledge Base view (P8-01 UI).
 * Document bodies and search snippets are always rendered strictly as plain text (never HTML).
 */
export function SupportKbView({
  slug,
  orgSlug,
  canRead,
  canWrite,
  canViewTickets = false,
  product,
  documents,
  statusFilter,
  selectedDoc,
  environments,
  searchQuery,
  searchReleaseVersion,
  searchEnvironment,
  searchResult,
}: SupportKbViewProps) {
  if (!canRead || product === null) {
    return (
      <div className="stack">
        <p>
          <Link href="/support">← Hỗ trợ khách hàng</Link>
        </p>
        <h1>Tài liệu Knowledge Base {orgSlug ? `— ${orgSlug}` : ""}</h1>
        <p role="status" data-testid="kb-forbidden-message">
          Bạn chưa có quyền xem tài liệu Knowledge Base trong tổ chức này.
        </p>
      </div>
    );
  }

  return (
    <PageWithCreate
      breadcrumbs={[
        { label: "Tổng quan", href: "/dashboard" },
        { label: "Hỗ trợ khách hàng", href: "/support" },
        { label: product.display_name, href: `/support/${encodeURIComponent(slug)}` },
        { label: "Knowledge Base" },
      ]}
      title={`Tài liệu Knowledge Base — ${product.display_name}`}
      actions={
        <Link href="/support" className="btn btn-secondary btn-sm">
          ← Hỗ trợ khách hàng
        </Link>
      }
      createForm={
        canWrite ? (
          <div className="stack-sm" data-testid="kb-create-section">
            <h2>Tạo bản nháp mới</h2>
            <CreateKbDraftForm productId={product.id} />
          </div>
        ) : undefined
      }
    >
      <SupportProductNav slug={product.project_slug} activeTab="kb" canViewTickets={canViewTickets} />

      <section className="section-block stack-sm" data-testid="kb-documents-section">
        <h2>Danh sách tài liệu (bản mới nhất mỗi doc_key)</h2>

        <FilterToolbar activeCount={statusFilter ? 1 : 0} testId="kb-filter-toolbar">
          <form
            method="get"
            action={`/support/${encodeURIComponent(slug)}/kb`}
            aria-label="Lọc tài liệu KB"
            className="toolbar"
            data-testid="kb-filter-form"
          >
            {searchQuery ? <input type="hidden" name="q" value={searchQuery} /> : null}
            {searchReleaseVersion ? (
              <input type="hidden" name="release_version" value={searchReleaseVersion} />
            ) : null}
            {searchEnvironment ? (
              <input type="hidden" name="environment" value={searchEnvironment} />
            ) : null}

            <label className="field">
              Trạng thái{" "}
              <select name="status" defaultValue={statusFilter}>
                <option value="">(Tất cả)</option>
                <option value="draft">Bản nháp (draft)</option>
                <option value="approved">Đã duyệt (approved)</option>
                <option value="archived">Đã lưu trữ (archived)</option>
              </select>
            </label>
            <button type="submit" className="btn-secondary">
              Lọc
            </button>
            {statusFilter ? (
              <Link
                href={buildKbHref(slug, {
                  q: searchQuery,
                  release_version: searchReleaseVersion,
                  environment: searchEnvironment,
                })}
                className="btn btn-secondary"
              >
                Xoá lọc
              </Link>
            ) : null}
          </form>
        </FilterToolbar>

        {documents.length === 0 ? (
          <EmptyState
            testId="kb-documents-empty"
            title="Chưa có tài liệu KB nào phù hợp."
            description={
              canWrite
                ? "Tạo bản nháp tài liệu KB mới bằng biểu mẫu ở trên hoặc xóa bộ lọc."
                : "Chưa có tài liệu Knowledge Base nào phù hợp."
            }
          />
        ) : (
          <>
            <TableWrap label="Danh sách tài liệu Knowledge Base" desktopOnly>
              <table>
                <thead>
                  <tr>
                    <th>Mã tài liệu (doc_key)</th>
                    <th className="num">Revision</th>
                    <th>Tiêu đề</th>
                    <th>Trạng thái</th>
                    <th>Phạm vi phiên bản</th>
                    <th className="num">Người duyệt (GitHub ID)</th>
                    <th>Ngày</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc) => (
                    <tr key={doc.id} data-testid={`kb-doc-row-${doc.doc_key}-r${doc.revision}`}>
                      <td>
                        <code>{doc.doc_key}</code>
                      </td>
                      <td className="num">#{doc.revision}</td>
                      <td>{doc.title}</td>
                      <td>
                        <span className={KB_STATUS_BADGE[doc.status]}>
                          {KB_STATUS_LABELS[doc.status]}
                        </span>
                      </td>
                      <td>
                        <code>
                          {formatVersionRange(doc.min_release_version, doc.max_release_version)}
                        </code>
                      </td>
                      <td className="num">
                        {doc.approved_by !== null ? String(doc.approved_by) : "—"}
                      </td>
                      <td>{formatUtcAndVn(doc.approved_at ?? doc.created_at)}</td>
                      <td>
                        <div className="cluster-sm">
                          <Link
                            href={buildKbHref(slug, {
                              status: statusFilter,
                              doc: doc.id,
                              q: searchQuery,
                              release_version: searchReleaseVersion,
                              environment: searchEnvironment,
                            })}
                            data-testid={`kb-view-${doc.id}`}
                          >
                            Xem nội dung
                          </Link>
                          {canWrite ? <KbDocActions productId={product.id} doc={doc} /> : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            <MobileCardList
              ariaLabel="Danh sách tài liệu Knowledge Base"
              testId="kb-documents-mobile-list"
              items={documents.map((doc) => ({
                key: doc.id,
                testId: `kb-doc-card-${doc.doc_key}-r${doc.revision}`,
                title: doc.title,
                badge: <span className={KB_STATUS_BADGE[doc.status]}>{KB_STATUS_LABELS[doc.status]}</span>,
                fields: [
                  { label: "doc_key", value: <code>{doc.doc_key}</code> },
                  { label: "Revision", value: `#${doc.revision}` },
                  {
                    label: "Phiên bản",
                    value: <code>{formatVersionRange(doc.min_release_version, doc.max_release_version)}</code>,
                  },
                ],
                details: [
                  {
                    label: "Người duyệt",
                    value: doc.approved_by !== null ? String(doc.approved_by) : "—",
                  },
                  { label: "Ngày", value: formatUtcAndVn(doc.approved_at ?? doc.created_at) },
                ],
                actions: (
                  <>
                    <Link
                      href={buildKbHref(slug, {
                        status: statusFilter,
                        doc: doc.id,
                        q: searchQuery,
                        release_version: searchReleaseVersion,
                        environment: searchEnvironment,
                      })}
                      className="btn btn-secondary btn-sm"
                    >
                      Xem nội dung
                    </Link>
                    {canWrite ? <KbDocActions productId={product.id} doc={doc} /> : null}
                  </>
                ),
              }))}
            />
          </>
        )}
      </section>

      {selectedDoc !== null ? (
        <section className="section-block card stack-sm" data-testid="kb-doc-viewer">
          <div className="cluster-between">
            <h2>
              Nội dung tài liệu: {selectedDoc.title} (#{selectedDoc.revision})
            </h2>
            <Link
              href={buildKbHref(slug, {
                status: statusFilter,
                q: searchQuery,
                release_version: searchReleaseVersion,
                environment: searchEnvironment,
              })}
            >
              Đóng
            </Link>
          </div>
          <p className="text-sm muted">
            Mã: <code>{selectedDoc.doc_key}</code> · SHA-256:{" "}
            <code>{shortSha256(selectedDoc.content_sha256)}</code> · Trạng thái:{" "}
            <span>{KB_STATUS_LABELS[selectedDoc.status]}</span>
          </p>
          <pre className="code-block" data-testid="kb-doc-body">
            {selectedDoc.body_markdown}
          </pre>
        </section>
      ) : null}

      <section className="section-block stack-sm" data-testid="kb-search-section">
        <h2>Xem trước tra cứu KB</h2>
        <p className="text-sm muted">
          Chỉ tra cứu trên các bản đã duyệt (<code>approved</code>). Đoạn trích hiển thị dạng văn
          bản thuần (dấu <code>**</code> từ <code>ts_headline</code> được giữ nguyên dạng chữ).
        </p>

        <form
          method="get"
          action={`/support/${encodeURIComponent(slug)}/kb`}
          aria-label="Xem trước tra cứu KB"
          className="form-inline"
          data-testid="kb-search-form"
        >
          {statusFilter ? <input type="hidden" name="status" value={statusFilter} /> : null}

          <label className="field">
            Câu hỏi{" "}
            <input
              type="text"
              name="q"
              defaultValue={searchQuery}
              maxLength={500}
              placeholder="Nhập từ khoá cần tra cứu..."
            />
          </label>
          <label className="field">
            Phiên bản phát hành (release_version){" "}
            <input
              type="text"
              name="release_version"
              defaultValue={searchReleaseVersion}
              maxLength={128}
              placeholder="vd: 1.0.0"
              spellCheck={false}
            />
          </label>
          {environments.length > 0 ? (
            <label className="field">
              Môi trường{" "}
              <select name="environment" defaultValue={searchEnvironment}>
                <option value="">(Tất cả)</option>
                {environments.map((env) => (
                  <option key={env.id} value={env.environment}>
                    {env.environment}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <button type="submit" className="btn-primary">
            Tra cứu
          </button>
        </form>

        {searchResult !== null ? (
          <div className="stack-sm" data-testid="kb-search-results">
            <p className="text-sm muted" data-testid="kb-search-meta">
              Phiên bản áp dụng:{" "}
              <code>{searchResult.release_version ?? "Không chỉ định"}</code> —{" "}
              {searchResult.release_version_verified
                ? "Đã xác minh (bao gồm tài liệu giới hạn phiên bản)"
                : "Chưa xác minh (chỉ trả tài liệu không giới hạn phiên bản)"}
            </p>
            {searchResult.items.length === 0 ? (
              <p data-testid="kb-search-empty">Không tìm thấy trích dẫn phù hợp.</p>
            ) : (
              <TableWrap label="Kết quả xem trước tra cứu KB">
                <table>
                  <thead>
                    <tr>
                      <th>Mã tài liệu (doc_key)</th>
                      <th>Revision</th>
                      <th>Tiêu đề</th>
                      <th>Trích đoạn (văn bản thuần)</th>
                      <th>content_sha256</th>
                    </tr>
                  </thead>
                  <tbody>
                    {searchResult.items.map((item) => (
                      <tr key={item.document_id} data-testid={`kb-citation-${item.doc_key}`}>
                        <td>
                          <code>{item.doc_key}</code>
                        </td>
                        <td className="tabular-nums">#{item.revision}</td>
                        <td>{item.title}</td>
                        <td>
                          <pre className="pre-wrap" data-testid={`kb-snippet-${item.document_id}`}>
                            {item.snippet}
                          </pre>
                        </td>
                        <td>
                          <code>{shortSha256(item.content_sha256)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </div>
        ) : null}
      </section>
    </PageWithCreate>
  );
}
