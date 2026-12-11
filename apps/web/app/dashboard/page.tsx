import type { Dashboard } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<Dashboard>("/dashboard");

  return (
    <div className="stack">
      <PageHeader
        title={`Tổng quan${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
        subtitle="Theo dõi dự án, agent, worker và các lượt chạy gần nhất."
        actions={
          <>
            <Link href="/portfolio" data-testid="link-portfolio" className="btn btn-secondary btn-sm">
              Danh mục dự án
            </Link>
            <Link href="/metrics" className="btn btn-secondary btn-sm">
              Số liệu thực thi run
            </Link>
            {can(me, "provider_account:read") ? (
              <Link href="/usage" data-testid="link-usage-analytics" className="btn btn-secondary btn-sm">
                Phân tích usage &amp; chi phí ước tính
              </Link>
            ) : null}
          </>
        }
      />

      {data === null ? (
        <p role="status">Bạn chưa có quyền xem tổng quan trong tổ chức này.</p>
      ) : (
        <div className="stack">
          <div className="grid">
            <section className="kpi-card">
              <span className="kpi-label">Dự án đang dùng</span>
              <strong data-testid="stat-projects-active" className="kpi-value">
                {data.projects.active}
              </strong>
              <span className="kpi-meta">Dự án đang hoạt động</span>
            </section>

            <section className="kpi-card">
              <span className="kpi-label">Agent</span>
              <strong data-testid="stat-agents-enabled" className="kpi-value">
                {data.agents.enabled}
              </strong>
              <span className="kpi-meta">
                Đang bật · Đã tắt:{" "}
                <strong data-testid="stat-agents-disabled" className="tabular-nums">
                  {data.agents.disabled}
                </strong>
              </span>
            </section>

            <section className="kpi-card">
              <span className="kpi-label">Worker</span>
              <strong data-testid="stat-workers-enabled" className="kpi-value">
                {data.workers.enabled}
              </strong>
              <span className="kpi-meta">
                Đang bật · Đã tắt:{" "}
                <strong data-testid="stat-workers-disabled" className="tabular-nums">
                  {data.workers.disabled}
                </strong>
              </span>
            </section>
          </div>

          <section>
            <h2>Task</h2>
            <TableWrap label="Thống kê số lượng task theo trạng thái">
              <table>
                <thead>
                  <tr>
                    <th>BACKLOG</th>
                    <th>TODO</th>
                    <th>IN_PROGRESS</th>
                    <th>IN_REVIEW</th>
                    <th>DONE</th>
                    <th>CANCELLED</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td data-testid="stat-tasks-BACKLOG">{data.tasks.BACKLOG}</td>
                    <td data-testid="stat-tasks-TODO">{data.tasks.TODO}</td>
                    <td data-testid="stat-tasks-IN_PROGRESS">{data.tasks.IN_PROGRESS}</td>
                    <td data-testid="stat-tasks-IN_REVIEW">{data.tasks.IN_REVIEW}</td>
                    <td data-testid="stat-tasks-DONE">{data.tasks.DONE}</td>
                    <td data-testid="stat-tasks-CANCELLED">{data.tasks.CANCELLED}</td>
                  </tr>
                </tbody>
              </table>
            </TableWrap>
          </section>

          <section>
            <h2>Lượt chạy (7 ngày qua)</h2>
            <TableWrap label="Thống kê lượt chạy trong 7 ngày qua">
              <table>
                <thead>
                  <tr>
                    <th>QUEUED</th>
                    <th>RUNNING</th>
                    <th>SUCCEEDED</th>
                    <th>FAILED</th>
                    <th>CANCELLED</th>
                    <th>INTERRUPTED</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td data-testid="stat-runs7d-QUEUED">{data.runs7d.QUEUED}</td>
                    <td data-testid="stat-runs7d-RUNNING">{data.runs7d.RUNNING}</td>
                    <td data-testid="stat-runs7d-SUCCEEDED">{data.runs7d.SUCCEEDED}</td>
                    <td data-testid="stat-runs7d-FAILED">{data.runs7d.FAILED}</td>
                    <td data-testid="stat-runs7d-CANCELLED">{data.runs7d.CANCELLED}</td>
                    <td data-testid="stat-runs7d-INTERRUPTED">{data.runs7d.INTERRUPTED}</td>
                  </tr>
                </tbody>
              </table>
            </TableWrap>
          </section>

          <section className="card">
            <h2>Lượt chạy gần nhất</h2>
            {data.recentRuns.length === 0 ? (
              <EmptyState
                testId="empty-recent-runs"
                title="Chưa có dữ liệu"
                description="Các lượt chạy mới sẽ hiển thị tại đây khi worker bắt đầu thực thi."
              />
            ) : (
              <TableWrap label="Danh sách lượt chạy gần nhất">
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Dự án</th>
                      <th>Task</th>
                      <th>Trạng thái</th>
                      <th>Thời gian kết thúc</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentRuns.map((r) => (
                      <tr key={r.id} data-testid={`recent-run-${r.id}`}>
                        <td>
                          <Link href={`/runs/${r.id}`}>{r.id}</Link>
                        </td>
                        <td>{r.projectSlug}</td>
                        <td>#{r.taskNumber}</td>
                        <td>{r.status}</td>
                        <td>{r.finishedAt ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
