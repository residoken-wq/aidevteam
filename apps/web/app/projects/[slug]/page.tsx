import {
  TASK_STATUSES,
  type AgentMonitorResponse,
  type Project,
  type ProjectGithubResponse,
  type RunStatus,
  type RunsResponse,
  type Task,
  type TaskStatus,
  type Worker,
} from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { computeProjectSetup, countTasksByStatus, type SetupStepStatus } from "../../../lib/project-setup";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { EmptyState, TableWrap } from "../../components/ui";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

const STEP_STATUS_LABEL: Record<SetupStepStatus, string> = {
  done: "Xong",
  todo: "Chưa xong",
  unknown: "Không xác định",
};

const STEP_STATUS_BADGE: Record<SetupStepStatus, string> = {
  done: "badge badge-success",
  todo: "badge badge-warning",
  unknown: "badge badge-neutral",
};

const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  BACKLOG: "Backlog",
  TODO: "Cần làm (TODO)",
  IN_PROGRESS: "Đang làm",
  IN_REVIEW: "Đang review",
  DONE: "Hoàn thành",
  CANCELLED: "Đã hủy",
};

const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  QUEUED: "Chờ chạy (QUEUED)",
  RUNNING: "Đang chạy (RUNNING)",
  SUCCEEDED: "Thành công (SUCCEEDED)",
  FAILED: "Thất bại (FAILED)",
  CANCELLED: "Đã hủy (CANCELLED)",
  INTERRUPTED: "Gián đoạn (INTERRUPTED)",
};

export default async function ProjectOverviewPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const [me, project] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${slug}`),
  ]);
  if (project === null) notFound();

  const canReadWorkers = can(me, "worker:read");
  const canReadMonitor = can(me, "agent:read");
  const canReadTasks = can(me, "task:read");
  const canReadRuns = can(me, "run:read");

  const [githubData, workersData, monitorData, tasksData, runsData] = await Promise.all([
    apiGet<ProjectGithubResponse>(`/projects/${slug}/github`),
    canReadWorkers ? apiGet<{ items: Worker[] }>("/workers?limit=100") : Promise.resolve(null),
    canReadWorkers && canReadMonitor
      ? apiGet<AgentMonitorResponse>("/agents/monitor")
      : Promise.resolve(null),
    canReadTasks ? apiGet<{ items: Task[] }>(`/projects/${slug}/tasks?limit=500`) : Promise.resolve(null),
    canReadRuns
      ? apiGet<RunsResponse>(`/runs?project=${encodeURIComponent(slug)}&limit=5`)
      : Promise.resolve(null),
  ]);

  const setup = computeProjectSetup({
    projectSlug: slug,
    githubData,
    workers: workersData ? workersData.items : null,
    tasks: tasksData ? tasksData.items : null,
    monitor: canReadMonitor ? monitorData : null,
  });

  const taskCounts = tasksData ? countTasksByStatus(tasksData.items) : null;
  const encodedSlug = encodeURIComponent(slug);

  return (
    <div className="stack-lg">
      <section className="card stack" data-testid="project-setup-checklist">
        <div className="cluster-between">
          <h2>Thiết lập để giao việc cho agent</h2>
          <span className="badge badge-info" data-testid="setup-progress">
            {setup.completedCount}/{setup.totalCount} xong
          </span>
        </div>

        {setup.nextStepId === null && setup.completedCount === setup.totalCount ? (
          <p role="status" className="alert-success">
            Dự án đã sẵn sàng để soạn hợp đồng và giao việc cho agent.
          </p>
        ) : null}

        <ol className="todo-list">
          {setup.steps.map((step) => (
            <li
              key={step.id}
              data-testid={`setup-step-${step.id}`}
              className={step.isNext ? "todo-item collapsible-create-panel" : "todo-item"}
            >
              <div className="stack-xs">
                <div className="cluster-sm">
                  <strong>
                    {step.stepNumber}. {step.title}
                  </strong>
                  <span
                    className={STEP_STATUS_BADGE[step.status]}
                    data-testid={`setup-step-${step.id}-status`}
                  >
                    {STEP_STATUS_LABEL[step.status]}
                  </span>
                  {step.isNext ? (
                    <span className="badge badge-info" data-testid="setup-next-step-badge">
                      Bước tiếp theo
                    </span>
                  ) : null}
                </div>
                <p className="todo-meta muted">{step.description}</p>
                {step.note ? (
                  <p className="todo-meta text-status-warning" data-testid={`setup-step-${step.id}-note`}>
                    {step.note}
                  </p>
                ) : null}
              </div>

              <Link
                href={step.actionHref}
                data-testid={`setup-step-${step.id}-action`}
                className={step.isNext ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
              >
                {step.actionLabel}
              </Link>
            </li>
          ))}
        </ol>
      </section>

      {taskCounts !== null ? (
        <section className="stack-sm" data-testid="project-task-summary">
          <div className="cluster-between">
            <h2>Tóm tắt task</h2>
            <Link href={`/projects/${encodedSlug}/tasks`} className="btn btn-secondary btn-sm">
              Mở bảng Task
            </Link>
          </div>
          <div className="grid">
            {TASK_STATUSES.map((status) => (
              <div key={status} className="kpi-card">
                <span className="kpi-label">{TASK_STATUS_LABEL[status]}</span>
                <strong className="kpi-value" data-testid={`project-stat-tasks-${status}`}>
                  {taskCounts[status]}
                </strong>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {runsData !== null ? (
        <section className="stack-sm" data-testid="project-recent-runs">
          <div className="cluster-between">
            <h2>5 lượt chạy gần nhất</h2>
            <Link
              href={`/runs?project=${encodedSlug}`}
              className="btn btn-secondary btn-sm"
            >
              Xem tất cả lượt chạy
            </Link>
          </div>
          {runsData.items.length === 0 ? (
            <EmptyState
              testId="empty-project-runs"
              title="Chưa có lượt chạy nào cho dự án này."
              description="Khi task ở trạng thái TODO được giao cho worker, 5 lượt chạy gần nhất sẽ hiển thị tại đây."
            />
          ) : (
            <TableWrap label="5 lượt chạy gần nhất của dự án" responsive>
              <table>
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Worker</th>
                    <th>Trạng thái</th>
                    <th className="num">Lần thử</th>
                    <th className="col-secondary">Xếp hàng lúc</th>
                    <th>Chi tiết</th>
                  </tr>
                </thead>
                <tbody>
                  {runsData.items.map((r) => (
                    <tr key={r.id} data-testid={`project-run-${r.id}`}>
                      <td data-label="Task">
                        <Link href={`/projects/${encodedSlug}/tasks/${r.taskNumber}`}>
                          #{r.taskNumber}
                        </Link>
                      </td>
                      <td data-label="Worker">
                        <code>{r.workerSlug}</code>
                      </td>
                      <td data-label="Trạng thái">{RUN_STATUS_LABEL[r.status]}</td>
                      <td data-label="Lần thử" className="num">
                        #{r.attempt}
                      </td>
                      <td data-label="Xếp hàng lúc" className="col-secondary">
                        <time dateTime={r.queuedAt}>{r.queuedAt}</time>
                      </td>
                      <td data-label="Chi tiết">
                        <Link href={`/runs/${r.id}`}>Chi tiết</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </section>
      ) : null}
    </div>
  );
}
