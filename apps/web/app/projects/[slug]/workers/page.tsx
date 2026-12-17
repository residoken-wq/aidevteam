import type { Project, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { filterProjectWorkers } from "../../../../lib/project-setup";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { EmptyState, TableWrap } from "../../../components/ui";
import { CreateWorkerForm, WorkerRowActions } from "../../../workers/forms";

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
  const canWrite = can(me, "worker:write") && project.archivedAt === null;

  const workersData = canReadWorkers
    ? await apiGet<{ items: Worker[] }>("/workers?limit=100")
    : null;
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
            <TableWrap label="Danh sách worker của dự án" responsive>
              <table>
                <thead>
                  <tr>
                    <th>Mã</th>
                    <th>Tên</th>
                    <th>Loại</th>
                    <th className="col-secondary">Thư mục làm việc</th>
                    <th>Phạm vi</th>
                    <th>Trạng thái</th>
                    {canWrite ? <th>Thao tác</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {projectWorkers.map((w) => (
                    <tr key={w.slug} data-testid={`worker-${w.slug}`}>
                      <td data-label="Mã">{w.slug}</td>
                      <td data-label="Tên">{w.name}</td>
                      <td data-label="Loại">{w.type}</td>
                      <td data-label="Thư mục làm việc" className="col-secondary">
                        <code>{w.workspacePath}</code>
                      </td>
                      <td data-label="Phạm vi">
                        {w.projectSlug ?? "Dùng chung (toàn tổ chức)"}
                      </td>
                      <td data-label="Trạng thái">
                        {w.archivedAt ? "Đã lưu trữ" : w.enabled ? "Đang bật" : "Đã tắt"}
                      </td>
                      {canWrite ? (
                        <td data-label="Thao tác">
                          {w.archivedAt ? null : (
                            <WorkerRowActions slug={w.slug} name={w.name} enabled={w.enabled} />
                          )}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </>
      )}
    </div>
  );
}
