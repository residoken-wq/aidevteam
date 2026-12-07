import {
  APPROVAL_RECEIPTS_EXPORT_NOTE,
  type AuditSearchResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { can, type Me } from "../../lib/server-api";

export interface AuditFilterValues {
  action: string;
  actor: string;
  target_type: string;
  from: string;
  to: string;
  limit: number;
}

export interface AuditExplorerViewProps {
  me: Me | null;
  data: AuditSearchResponse | null;
  filters: AuditFilterValues;
  exportRange: { from: string; to: string };
  validationError?: string | null;
}

function buildAuditPageHref(filters: AuditFilterValues, beforeId: number): string {
  const params = new URLSearchParams();
  if (filters.action) params.set("action", filters.action);
  if (filters.actor) params.set("actor", filters.actor);
  if (filters.target_type) params.set("target_type", filters.target_type);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  params.set("limit", String(filters.limit));
  params.set("before_id", String(beforeId));
  return `/audit?${params.toString()}`;
}

function buildExportHref(
  format: "json" | "csv",
  range: { from: string; to: string },
): string {
  const params = new URLSearchParams();
  params.set("format", format);
  params.set("from", range.from);
  params.set("to", range.to);
  return `/api/approvals/receipts/export?${params.toString()}`;
}

export function AuditExplorerView({
  me,
  data,
  filters,
  exportRange,
  validationError = null,
}: AuditExplorerViewProps) {
  const canReadAudit = can(me, "audit:read");

  return (
    <div>
      <p style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
        <Link href="/approvals">← Duyệt release</Link>
        <Link href="/releases/calendar">Lịch release</Link>
        <Link href="/">Trang chủ</Link>
      </p>

      <h1>Trình duyệt audit {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>

      {canReadAudit ? (
        <section
          data-testid="receipt-export-section"
          style={{
            border: "1px solid #d0d7de",
            borderRadius: "6px",
            padding: "0.75rem 1rem",
            marginBottom: "1.5rem",
          }}
        >
          <h2>Xuất biên nhận approval bất biến</h2>
          <p>{APPROVAL_RECEIPTS_EXPORT_NOTE}</p>
          <p>
            Khoảng thời gian xuất:{" "}
            <code>
              {exportRange.from} → {exportRange.to}
            </code>{" "}
            (điều chỉnh <code>from</code> / <code>to</code> ở bộ lọc bên dưới rồi nhấn Lọc để đổi khoảng).
          </p>
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
            <a
              href={buildExportHref("json", exportRange)}
              download
              data-testid="export-receipts-json"
            >
              Tải biên nhận JSON
            </a>
            <a
              href={buildExportHref("csv", exportRange)}
              download
              data-testid="export-receipts-csv"
            >
              Tải biên nhận CSV
            </a>
          </div>
        </section>
      ) : null}

      {!canReadAudit ? (
        <p role="status" data-testid="audit-forbidden-message">
          Bạn chưa có quyền xem audit log trong tổ chức này (cần quyền <code>audit:read</code>).
        </p>
      ) : (
        <>
          <section style={{ marginBottom: "1.5rem" }}>
            <h2>Bộ lọc tìm kiếm</h2>
            <form
              method="get"
              action="/audit"
              data-testid="audit-search-form"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: "0.75rem",
                alignItems: "end",
              }}
            >
              <div>
                <label htmlFor="audit-action" style={{ display: "block", fontWeight: "bold" }}>
                  Tiền tố action:
                </label>
                <input
                  id="audit-action"
                  type="text"
                  name="action"
                  defaultValue={filters.action}
                  placeholder="vd: approval."
                />
              </div>

              <div>
                <label htmlFor="audit-actor" style={{ display: "block", fontWeight: "bold" }}>
                  Actor (GitHub user ID):
                </label>
                <input
                  id="audit-actor"
                  type="text"
                  name="actor"
                  defaultValue={filters.actor}
                  placeholder="vd: 900000001"
                />
              </div>

              <div>
                <label htmlFor="audit-target-type" style={{ display: "block", fontWeight: "bold" }}>
                  Target type:
                </label>
                <input
                  id="audit-target-type"
                  type="text"
                  name="target_type"
                  defaultValue={filters.target_type}
                  placeholder="vd: release_approval"
                />
              </div>

              <div>
                <label htmlFor="audit-from" style={{ display: "block", fontWeight: "bold" }}>
                  Từ ngày/giờ (ISO / YYYY-MM-DD):
                </label>
                <input
                  id="audit-from"
                  type="text"
                  name="from"
                  defaultValue={filters.from}
                  placeholder="2026-12-01"
                />
              </div>

              <div>
                <label htmlFor="audit-to" style={{ display: "block", fontWeight: "bold" }}>
                  Đến ngày/giờ (ISO / YYYY-MM-DD):
                </label>
                <input
                  id="audit-to"
                  type="text"
                  name="to"
                  defaultValue={filters.to}
                  placeholder="2026-12-07"
                />
              </div>

              <div>
                <label htmlFor="audit-limit" style={{ display: "block", fontWeight: "bold" }}>
                  Số dòng:
                </label>
                <select id="audit-limit" name="limit" defaultValue={String(filters.limit)}>
                  <option value="50">50</option>
                  <option value="100">100</option>
                  <option value="200">200</option>
                </select>
              </div>

              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
                <button type="submit">Lọc</button>
                <Link href="/audit">Xóa bộ lọc</Link>
              </div>
            </form>
          </section>

          {validationError ? (
            <p role="alert" data-testid="audit-validation-error">
              {validationError}
            </p>
          ) : data === null ? (
            <p role="status">Không thể tải dữ liệu audit.</p>
          ) : (
            <section data-testid="audit-results-section">
              <h2>Sự kiện audit</h2>
              {data.items.length === 0 ? (
                <p>Không có sự kiện audit nào khớp bộ lọc.</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th scope="col">ID</th>
                      <th scope="col">Thời điểm</th>
                      <th scope="col">Action</th>
                      <th scope="col">Actor (GitHub ID)</th>
                      <th scope="col">Target type</th>
                      <th scope="col">Target ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((ev) => (
                      <tr key={ev.id} data-testid={`audit-row-${ev.id}`}>
                        <td>{ev.id}</td>
                        <td>{ev.occurredAt}</td>
                        <td>
                          <code>{ev.action}</code>
                        </td>
                        <td>{ev.actorGithubUserId ?? "—"}</td>
                        <td>{ev.targetType ?? "—"}</td>
                        <td>
                          <code>{ev.targetId ?? "—"}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {data.next_before_id !== null ? (
                <nav aria-label="Phân trang audit" style={{ marginTop: "1rem" }}>
                  <Link
                    href={buildAuditPageHref(filters, data.next_before_id)}
                    data-testid="audit-next-page"
                  >
                    Trang sau →
                  </Link>
                </nav>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}
