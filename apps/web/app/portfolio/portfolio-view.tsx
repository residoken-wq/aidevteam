import type { PortfolioItem, PortfolioResponse, PortfolioWindow } from "@aidevteam/contracts";
import Link from "next/link";

export interface PortfolioProjectOption {
  slug: string;
  name: string;
}

export interface PortfolioViewProps {
  data: PortfolioResponse | null;
  availableProjects: readonly PortfolioProjectOption[];
  selectedWindow: PortfolioWindow;
  selectedProjects: readonly string[];
  orgSlug: string | null;
  invalidQueryError?: string | null;
}

function formatRate(rate: number | null): string {
  if (rate === null) return "—";
  return `${(rate * 100).toFixed(1)}%`;
}

function shortDigest(digest: string): string {
  return digest.length > 19 ? `${digest.slice(0, 19)}…` : digest;
}

function formatUtcAndVn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const utc = d.toISOString();
  const vn = d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  return `${utc} (giờ Việt Nam: ${vn} UTC+7)`;
}

function safeInternalPath(path: string): string {
  return path.startsWith("/") && !path.startsWith("//") ? path : "/dashboard";
}

function PortfolioRow({ item }: { item: PortfolioItem }) {
  const projectHref = safeInternalPath(item.links.project);
  const tasksHref = safeInternalPath(item.links.tasks);
  const metricsHref = safeInternalPath(item.links.metrics);
  const approvalsHref = safeInternalPath(item.links.approvals);

  return (
    <tr data-testid={`portfolio-row-${item.project.slug}`} style={{ borderBottom: "1px solid #eee" }}>
      <td style={{ padding: "0.5rem" }}>
        <Link href={projectHref} data-testid={`portfolio-link-project-${item.project.slug}`}>
          <strong>{item.project.name}</strong>
        </Link>
        <div style={{ fontSize: "0.8rem", color: "#57606a" }}>
          <code>{item.project.slug}</code>
        </div>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={tasksHref} data-testid={`portfolio-link-tasks-${item.project.slug}`}>
          <strong>{item.tasks.total}</strong> task
        </Link>
        <div style={{ fontSize: "0.8rem", color: "#57606a" }}>
          TODO: {item.tasks.TODO} · Đang làm: {item.tasks.IN_PROGRESS} · Review: {item.tasks.IN_REVIEW} · Xong:{" "}
          {item.tasks.DONE}
        </div>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={metricsHref} data-testid={`portfolio-link-active-runs-${item.project.slug}`}>
          RUNNING: {item.runs.active.running} · QUEUED: {item.runs.active.queued}
        </Link>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={metricsHref} data-testid={`portfolio-link-finished-runs-${item.project.slug}`}>
          {item.runs.finished} run ({item.runs.succeeded} đạt / {item.runs.failed} lỗi / {item.runs.cancelled} hủy)
        </Link>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={metricsHref} data-testid={`portfolio-link-failure-rate-${item.project.slug}`}>
          <strong>{formatRate(item.runs.failure_rate)}</strong>
        </Link>
        {item.runs.failure_rate === null ? (
          <div style={{ fontSize: "0.8rem", color: "#57606a" }}>chưa có run kết thúc</div>
        ) : null}
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={approvalsHref} data-testid={`portfolio-link-train-${item.project.slug}`}>
          {item.releases.last_train
            ? `${item.releases.last_train.train_date} (${item.releases.last_train.state})`
            : "—"}
        </Link>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={approvalsHref} data-testid={`portfolio-link-manifest-${item.project.slug}`}>
          {item.releases.last_manifest ? (
            <>
              v{item.releases.last_manifest.release_version}{" "}
              <code>{shortDigest(item.releases.last_manifest.digest)}</code>
            </>
          ) : (
            "—"
          )}
        </Link>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={approvalsHref} data-testid={`portfolio-link-hotfixes-${item.project.slug}`}>
          {item.releases.open_hotfixes}
        </Link>
      </td>

      <td style={{ padding: "0.5rem" }}>
        <Link href={approvalsHref} data-testid={`portfolio-link-approvals-${item.project.slug}`}>
          UAT: {item.releases.approvals_in_window.uat} · Prod: {item.releases.approvals_in_window.production}
        </Link>
      </td>
    </tr>
  );
}

/**
 * Read-only executive portfolio view (P7-04).
 * Uses only GET form / links for filtering; never renders POST forms or composite health scores.
 */
export function PortfolioView({
  data,
  availableProjects,
  selectedWindow,
  selectedProjects,
  orgSlug,
  invalidQueryError = null,
}: PortfolioViewProps) {
  return (
    <div>
      <p>
        <Link href="/">← Trang chủ</Link> · <Link href="/dashboard">Tổng quan</Link> ·{" "}
        <Link href="/metrics">Số liệu thực thi run</Link> · <Link href="/approvals">Approval Center</Link>
      </p>

      <h1>Danh mục dự án (Portfolio) {orgSlug ? `— ${orgSlug}` : ""}</h1>

      <p data-testid="portfolio-disclaimer" style={{ fontWeight: 600 }}>
        Số liệu đếm từ dữ liệu Control Center; không phải chỉ số SLA.
      </p>
      <p style={{ fontSize: "0.9rem", color: "#57606a" }}>
        Tổ chức đang xem lấy theo phiên hiện tại (chuyển tổ chức tại <Link href="/">Trang chủ</Link>).
      </p>

      <section style={{ marginBottom: "1.5rem", border: "1px solid #d0d7de", borderRadius: "6px", padding: "0.75rem 1rem" }}>
        <h2>Bộ lọc (chỉ đọc)</h2>
        <form method="get" action="/portfolio" data-testid="portfolio-filter-form">
          <div style={{ marginBottom: "0.75rem" }}>
            <label htmlFor="portfolio-window" style={{ fontWeight: 600, marginRight: "0.5rem" }}>
              Cửa sổ thời gian:
            </label>
            <select id="portfolio-window" name="window" defaultValue={selectedWindow}>
              <option value="7d">7 ngày (7d)</option>
              <option value="30d">30 ngày (30d)</option>
            </select>
          </div>

          {availableProjects.length > 0 ? (
            <fieldset style={{ marginBottom: "0.75rem", border: "1px solid #d0d7de", padding: "0.5rem" }}>
              <legend style={{ fontWeight: 600 }}>Chọn dự án (bỏ trống = tất cả):</legend>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem" }}>
                {availableProjects.map((proj) => (
                  <label
                    key={proj.slug}
                    htmlFor={`portfolio-proj-${proj.slug}`}
                    style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}
                  >
                    <input
                      id={`portfolio-proj-${proj.slug}`}
                      type="checkbox"
                      name="project"
                      value={proj.slug}
                      defaultChecked={selectedProjects.includes(proj.slug)}
                    />
                    {proj.name} (<code>{proj.slug}</code>)
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
            <button type="submit" data-testid="portfolio-filter-submit">
              Áp dụng bộ lọc
            </button>
            <Link href="/portfolio" data-testid="portfolio-filter-reset">
              Xóa bộ lọc
            </Link>
          </div>
        </form>
      </section>

      {invalidQueryError ? (
        <p role="alert" data-testid="portfolio-invalid-query">
          {invalidQueryError}
        </p>
      ) : data === null ? (
        <p role="status" data-testid="portfolio-forbidden">
          Bạn chưa có quyền xem danh mục dự án trong tổ chức này (cần quyền <code>dashboard:read</code>).
        </p>
      ) : (
        <>
          <p data-testid="portfolio-generated-at" style={{ fontSize: "0.9rem", color: "#57606a" }}>
            Cập nhật lúc {formatUtcAndVn(data.generated_at)} · Cửa sổ: <code>{data.window}</code> (
            <code>{data.range_utc.from}</code> → <code>{data.range_utc.to}</code>)
          </p>

          {data.items.length === 0 ? (
            <p data-testid="portfolio-empty">Không có dự án nào phù hợp bộ lọc trong tổ chức này.</p>
          ) : (
            <table data-testid="portfolio-table" style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ borderBottom: "2px solid #d0d7de", textAlign: "left" }}>
                  <th style={{ padding: "0.5rem" }}>Dự án</th>
                  <th style={{ padding: "0.5rem" }}>Task</th>
                  <th style={{ padding: "0.5rem" }}>Run đang hoạt động</th>
                  <th style={{ padding: "0.5rem" }}>Run kết thúc ({data.window})</th>
                  <th style={{ padding: "0.5rem" }}>Tỉ lệ lỗi</th>
                  <th style={{ padding: "0.5rem" }}>Release train gần nhất</th>
                  <th style={{ padding: "0.5rem" }}>Manifest gần nhất</th>
                  <th style={{ padding: "0.5rem" }}>Hotfix mở</th>
                  <th style={{ padding: "0.5rem" }}>Approval ({data.window})</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <PortfolioRow key={item.project.slug} item={item} />
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
