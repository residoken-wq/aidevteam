import type { AgentMonitorResponse, LiveStatus, Project, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { getWorkerStatusBadge } from "../../lib/worker-status";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { ConnectGuide } from "./connect-guide";
import { CreateWorkerForm, WorkerRowActions } from "./forms";

export const dynamic = "force-dynamic";

export default async function WorkersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Worker[] }>(`/workers?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "worker:write");
  const canReadMonitor = can(me, "agent:read");
  const monitor = data !== null && canReadMonitor ? await apiGet<AgentMonitorResponse>("/agents/monitor") : null;
  const showLiveStatus = canReadMonitor && monitor !== null;
  const liveStatusBySlug = new Map<string, LiveStatus>(
    (monitor?.workers ?? []).map((w) => [w.slug, w.status]),
  );
  const projects = canWrite ? ((await apiGet<{ items: Project[] }>("/projects?limit=100"))?.items ?? []) : [];
  const projectSlugs = projects.map((p) => p.slug);

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Worker" }]}
      title={`Worker${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý worker mock và worker từ xa (remote_coding)."
      createForm={
        data !== null && canWrite ? <CreateWorkerForm projects={projectSlugs} /> : undefined
      }
      actions={
        showArchived ? (
          <Link href="/workers" className="btn btn-secondary btn-sm">
            Ẩn mục đã lưu trữ
          </Link>
        ) : (
          <Link href="/workers?archived=true" className="btn btn-secondary btn-sm">
            Hiện cả mục đã lưu trữ
          </Link>
        )
      }
    >
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem worker trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <EmptyState
              testId="empty-workers"
              title="Chưa có worker nào."
              description={
                canWrite
                  ? "Đăng ký worker ở biểu mẫu phía trên để chạy thử luồng dispatch task."
                  : "Chưa có worker nào trong tổ chức này."
              }
            />
          ) : (
              <TableWrap label="Danh sách worker" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Loại</th>
                      <th className="col-secondary">Thư mục làm việc</th>
                      <th>Dự án</th>
                      <th>Trạng thái</th>
                      {showLiveStatus ? <th>Kết nối</th> : null}
                      <th>Hướng dẫn</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((w) => {
                      const liveStatus: LiveStatus | null = showLiveStatus
                        ? (liveStatusBySlug.get(w.slug) ?? (w.archivedAt || !w.enabled ? "disabled" : "unknown"))
                        : null;
                      const liveBadge = liveStatus ? getWorkerStatusBadge(liveStatus) : null;
                      return (
                        <tr key={w.slug} data-testid={`worker-${w.slug}`}>
                          <td data-label="Mã">{w.slug}</td>
                          <td data-label="Tên">{w.name}</td>
                          <td data-label="Loại">{w.type}</td>
                          <td data-label="Thư mục làm việc" className="col-secondary">
                            <code>{w.workspacePath}</code>
                          </td>
                          <td data-label="Dự án">{w.projectSlug ?? "—"}</td>
                          <td data-label="Trạng thái">{w.archivedAt ? "Đã lưu trữ" : w.enabled ? "Đang bật" : "Đã tắt"}</td>
                          {showLiveStatus && liveBadge && liveStatus ? (
                            <td data-label="Kết nối">
                              <span data-status={liveStatus} className={liveBadge.badgeClass}>
                                {liveBadge.label}
                              </span>
                            </td>
                          ) : null}
                          <td data-label="Hướng dẫn">
                            <ConnectGuide workerSlug={w.slug} workerType={w.type} />
                          </td>
                          {canWrite ? <td data-label="Thao tác">{w.archivedAt ? null : <WorkerRowActions slug={w.slug} name={w.name} enabled={w.enabled} />}</td> : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
