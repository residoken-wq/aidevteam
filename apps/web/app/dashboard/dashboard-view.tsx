import type {
  Dashboard,
  OwnerInboxResponse,
  PendingReleasesResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { getRunStatusMeta, runStatusBadgeClass } from "../../lib/run-status";
import type { Me } from "../../lib/server-api";
import { can } from "../../lib/server-api";
import { computeOnboardingSteps } from "../../lib/onboarding";
import { EmptyState, PageHeader, TableWrap } from "../components/ui";
import { QuickStartCard } from "./quick-start-card";

export interface DashboardViewProps {
  me: Me | null;
  data: Dashboard | null;
  ownerInbox: OwnerInboxResponse | null;
  pendingReleases: PendingReleasesResponse | null;
  firstProjectSlug?: string | null;
  githubReposCount?: number | null;
  hasAssignedTask?: boolean | null;
}

export function countOpenTasks(tasks: Dashboard["tasks"]): number {
  return tasks.BACKLOG + tasks.TODO + tasks.IN_PROGRESS + tasks.IN_REVIEW;
}

export function countPendingApprovals(
  pendingReleases: PendingReleasesResponse | null,
  ownerInbox: OwnerInboxResponse | null,
): number | null {
  if (pendingReleases !== null) {
    return pendingReleases.items.filter(
      (rel) => rel.status === "waiting_uat" || rel.status === "waiting_production",
    ).length;
  }
  if (ownerInbox !== null) {
    return ownerInbox.releases.count;
  }
  return null;
}

export function DashboardView({
  me,
  data,
  ownerInbox,
  pendingReleases,
  firstProjectSlug = null,
  githubReposCount = null,
  hasAssignedTask = null,
}: DashboardViewProps) {
  const openTasks = data ? countOpenTasks(data.tasks) : null;
  const pendingApprovalCount = countPendingApprovals(pendingReleases, ownerInbox);
  const canReadSupport = can(me, "support_ticket:read") || can(me, "support_product:read");
  const canReadTasks = can(me, "task:read");
  const canReadApprovals = can(me, "approval:read");
  const onboardingSteps = computeOnboardingSteps({
    me,
    dashboard: data,
    firstProjectSlug,
    githubReposCount,
    hasAssignedTask,
  });

  const hasTodoLinks =
    ownerInbox !== null ||
    pendingReleases !== null ||
    (data !== null && canReadTasks) ||
    canReadSupport;

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[{ label: "Tổng quan" }]}
        title={`Tổng quan${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
        subtitle="Theo dõi việc cần làm, dự án, agent, worker và hoạt động gần nhất."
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
          <QuickStartCard steps={onboardingSteps} orgSlug={me?.activeOrg?.slug ?? null} />
          <div className="grid" data-testid="dashboard-kpi-grid">
            {openTasks !== null ? (
              <section className="kpi-card" data-testid="kpi-open-tasks">
                <span className="kpi-label">Task đang mở</span>
                <strong className="kpi-value">{openTasks}</strong>
                <span className="kpi-meta">
                  Đang làm: <strong className="tabular-nums">{data.tasks.IN_PROGRESS}</strong> · Chờ duyệt:{" "}
                  <strong className="tabular-nums">{data.tasks.IN_REVIEW}</strong>
                </span>
              </section>
            ) : null}

            <section className="kpi-card" data-testid="kpi-runs-status">
              <span className="kpi-label">Run đang chạy / lỗi (7d)</span>
              <strong className="kpi-value">
                {data.runs7d.RUNNING} / {data.runs7d.FAILED}
              </strong>
              <span className="kpi-meta">
                Đang chờ: <strong className="tabular-nums">{data.runs7d.QUEUED}</strong> · Thành công:{" "}
                <strong className="tabular-nums">{data.runs7d.SUCCEEDED}</strong>
              </span>
            </section>

            {pendingApprovalCount !== null ? (
              <section className="kpi-card" data-testid="kpi-pending-approvals">
                <span className="kpi-label">Approval chờ</span>
                <strong className="kpi-value">{pendingApprovalCount}</strong>
                <span className="kpi-meta">Release manifest chờ duyệt</span>
              </section>
            ) : null}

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

          <section className="card stack-sm" data-testid="dashboard-todo-section">
            <h2>Việc cần làm của tôi</h2>
            {!hasTodoLinks ? (
              <EmptyState
                testId="empty-dashboard-todo"
                title="Không có mục cần xử lý"
                description="Các mục cần bạn xem xét hoặc phê duyệt sẽ hiển thị tại đây."
              />
            ) : (
              <ul className="todo-list">
                {ownerInbox !== null ? (
                  <li className="todo-item" data-testid="todo-item-inbox">
                    <div>
                      <Link href="/inbox" className="todo-link">
                        Hộp thư việc chờ Owner
                      </Link>
                      <p className="muted todo-meta">
                        Release: {ownerInbox.releases.count} · PR: {ownerInbox.pullRequests.count} · Hợp đồng:{" "}
                        {ownerInbox.taskContracts.count} · Escalation: {ownerInbox.escalations.count}
                      </p>
                    </div>
                    <span className="badge badge-info tabular-nums">{ownerInbox.totalCount}</span>
                  </li>
                ) : null}

                {pendingApprovalCount !== null && canReadApprovals ? (
                  <li className="todo-item" data-testid="todo-item-approvals">
                    <div>
                      <Link href="/approvals" className="todo-link">
                        Duyệt release
                      </Link>
                      <p className="muted todo-meta">Xem manifest chờ duyệt UAT / Production trên PR</p>
                    </div>
                    <span className="badge badge-warning tabular-nums">{pendingApprovalCount}</span>
                  </li>
                ) : null}

                {openTasks !== null && canReadTasks ? (
                  <li className="todo-item" data-testid="todo-item-tasks">
                    <div>
                      <Link href="/tasks" className="todo-link">
                        Task đang mở
                      </Link>
                      <p className="muted todo-meta">
                        Đang làm: {data.tasks.IN_PROGRESS} · Chờ review: {data.tasks.IN_REVIEW}
                      </p>
                    </div>
                    <span className="badge badge-neutral tabular-nums">{openTasks}</span>
                  </li>
                ) : null}

                {canReadSupport ? (
                  <li className="todo-item" data-testid="todo-item-support">
                    <div>
                      <Link href="/support" className="todo-link">
                        Hỗ trợ khách hàng &amp; Ticket
                      </Link>
                      <p className="muted todo-meta">Kiểm tra sản phẩm hỗ trợ, KB và ticket mới</p>
                    </div>
                    <Link href="/support" className="btn btn-secondary btn-sm">
                      Mở hỗ trợ
                    </Link>
                  </li>
                ) : null}
              </ul>
            )}
          </section>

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

          <section className="card" data-testid="dashboard-recent-activity">
            <h2>Hoạt động gần đây</h2>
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
                        <td>
                          {(() => {
                            const meta = getRunStatusMeta(r.status);
                            return (
                              <>
                                <span className={runStatusBadgeClass(meta.tone)}>{meta.label}</span>{" "}
                                <code className="text-xs muted">{r.status}</code>
                              </>
                            );
                          })()}
                        </td>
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
