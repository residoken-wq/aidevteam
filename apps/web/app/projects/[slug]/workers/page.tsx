import type { AgentMonitorResponse, Project, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { filterProjectWorkers } from "../../../../lib/project-setup";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { EmptyState } from "../../../components/ui";
import { CreateWorkerForm } from "../../../workers/forms";
import { WorkersTable } from "../../../workers/workers-table";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export default async function ProjectWorkersPage({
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
  const canWrite = can(me, "worker:write") && project.archivedAt === null;

  const [workersData, monitor] = canReadWorkers
    ? await Promise.all([
        apiGet<{ items: Worker[] }>("/workers?limit=100"),
        canReadMonitor ? apiGet<AgentMonitorResponse>("/agents/monitor") : Promise.resolve(null),
      ])
    : [null, null];
  const projectWorkers = workersData ? filterProjectWorkers(workersData.items, slug) : [];

  return (
    <div className="stack">
      <div className="stack-xs">
        <div className="cluster-between">
          <h2>Worker của dự án</h2>
          <Link href="/workers" className="btn btn-secondary btn-sm">
            Tất cả worker
          </Link>
        </div>
        <p className="muted text-sm">
          <code>mock</code> = chạy giả để thử, <code>remote_coding</code> = agent code thật trên VPS runner.
        </p>
      </div>

      {!canReadWorkers || workersData === null ? (
        <p role="status">Bạn chưa có quyền xem worker trong tổ chức này.</p>
      ) : (
        <>
          {project.archivedAt ? (
            <p role="status">Dự án đã lưu trữ: chỉ xem, không tạo hoặc sửa worker.</p>
          ) : null}

          {canWrite ? <CreateWorkerForm fixedProjectSlug={slug} /> : null}

          {projectWorkers.length === 0 ? (
            <EmptyState
              testId="empty-project-workers"
              title="Chưa có worker đang bật nào cho dự án này."
              description={
                canWrite
                  ? "Tạo worker mới cho dự án ở biểu mẫu phía trên để sẵn sàng chạy task."
                  : "Chưa có worker khả dụng cho dự án này."
              }
            />
          ) : (
            <WorkersTable
              workers={projectWorkers}
              tableLabel="Danh sách worker của dự án"
              projectColumnHeader="Phạm vi"
              projectFallback="Dùng chung (toàn tổ chức)"
              monitor={canReadMonitor ? monitor : null}
              canWrite={canWrite}
              responsive
            />
          )}
        </>
      )}
    </div>
  );
}
