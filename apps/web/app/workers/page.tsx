import type { Project, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { CreateWorkerForm, WorkerRowActions } from "./forms";

export const dynamic = "force-dynamic";

export default async function WorkersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Worker[] }>(`/workers?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "worker:write");
  const projects = canWrite ? ((await apiGet<{ items: Project[] }>("/projects?limit=100"))?.items ?? []) : [];
  const projectSlugs = projects.map((p) => p.slug);

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Worker" }]}
      title={`Worker${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Release 0.1 chỉ có worker loại mock; chưa chạy agent thật."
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
      <p className="muted">
        Worker là nơi chạy việc: <code>mock</code> chạy giả để thử, <code>remote_coding</code> là agent code thật trên VPS runner; gắn worker vào dự án để giao task.
      </p>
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
                  ? "Đăng ký worker mock ở biểu mẫu phía trên để chạy thử luồng dispatch task."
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
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((w) => (
                      <tr key={w.slug} data-testid={`worker-${w.slug}`}>
                        <td data-label="Mã">{w.slug}</td>
                        <td data-label="Tên">{w.name}</td>
                        <td data-label="Loại">{w.type}</td>
                        <td data-label="Thư mục làm việc" className="col-secondary">
                          <code>{w.workspacePath}</code>
                        </td>
                        <td data-label="Dự án">{w.projectSlug ?? "—"}</td>
                        <td data-label="Trạng thái">{w.archivedAt ? "Đã lưu trữ" : w.enabled ? "Đang bật" : "Đã tắt"}</td>
                        {canWrite ? <td data-label="Thao tác">{w.archivedAt ? null : <WorkerRowActions slug={w.slug} name={w.name} enabled={w.enabled} />}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
