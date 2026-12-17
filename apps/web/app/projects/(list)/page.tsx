import type { Project } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { homeCrumb } from "../../../lib/nav";
import { EmptyState, TableWrap } from "../../components/ui";
import { PageWithCreate } from "../../components/collapsible-create";
import { CreateProjectForm, ProjectRowActions } from "../project-forms";

export const dynamic = "force-dynamic";

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Project[] }>(`/projects?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "project:write");

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Dự án" }]}
      title={`Dự án${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý danh sách dự án, bảng Kanban và cấu hình tích hợp."
      createForm={data !== null && canWrite ? <CreateProjectForm /> : undefined}
      actions={
        showArchived ? (
          <Link href="/projects" className="btn btn-secondary btn-sm">
            Ẩn dự án đã lưu trữ
          </Link>
        ) : (
          <Link href="/projects?archived=true" className="btn btn-secondary btn-sm">
            Hiện cả dự án đã lưu trữ
          </Link>
        )
      }
    >
      {data === null ? (
        <p role="status">Bạn chưa có quyền xem dự án trong tổ chức này.</p>
      ) : (
        <>
          {data.items.length === 0 ? (
            <EmptyState
              testId="empty-projects"
              title="Chưa có dự án nào."
              description={
                canWrite
                  ? "Tạo dự án mới bằng biểu mẫu ở trên để bắt đầu quản lý task và lượt chạy."
                  : "Chưa có dự án nào trong tổ chức này."
              }
            />
          ) : (
              <TableWrap label="Danh sách dự án" responsive>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th className="col-secondary">Mô tả</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((p) => (
                      <tr key={p.slug} data-testid={`project-${p.slug}`}>
                        <td data-label="Mã">
                          <Link href={`/projects/${p.slug}`}>{p.slug}</Link>
                        </td>
                        <td data-label="Tên">
                          <Link href={`/projects/${p.slug}`}>{p.name}</Link>
                        </td>
                        <td data-label="Mô tả" className="col-secondary">{p.description ?? ""}</td>
                        <td data-label="Trạng thái">{p.archivedAt ? "Đã lưu trữ" : "Đang hoạt động"}</td>
                        {canWrite ? <td data-label="Thao tác">{p.archivedAt ? null : <ProjectRowActions slug={p.slug} name={p.name} />}</td> : null}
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
