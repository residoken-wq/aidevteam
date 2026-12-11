import type { Project } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { EmptyState, TableWrap } from "../../components/ui";
import { PageWithCreate } from "../../components/collapsible-create";
import { MobileCardList } from "../../components/responsive-list";
import { CreateProjectForm, ProjectRowActions } from "../project-forms";

export const dynamic = "force-dynamic";

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const data = await apiGet<{ items: Project[] }>(`/projects?archived=${showArchived ? "true" : "false"}`);
  const canWrite = can(me, "project:write");

  return (
    <PageWithCreate
      breadcrumbs={[{ label: "Tổng quan", href: "/dashboard" }, { label: "Dự án" }]}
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
            <>
              <TableWrap label="Danh sách dự án" desktopOnly>
                <table>
                  <thead>
                    <tr>
                      <th>Mã</th>
                      <th>Tên</th>
                      <th>Mô tả</th>
                      <th>Trạng thái</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((p) => (
                      <tr key={p.slug} data-testid={`project-${p.slug}`}>
                        <td>
                          <Link href={`/projects/${p.slug}/tasks`}>{p.slug}</Link>
                        </td>
                        <td>{p.name}</td>
                        <td>{p.description ?? ""}</td>
                        <td>{p.archivedAt ? "Đã lưu trữ" : "Đang hoạt động"}</td>
                        {canWrite ? <td>{p.archivedAt ? null : <ProjectRowActions slug={p.slug} name={p.name} />}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileCardList
                ariaLabel="Danh sách dự án"
                testId="projects-mobile-list"
                items={data.items.map((p) => ({
                  key: p.slug,
                  testId: `project-${p.slug}-card`,
                  title: <Link href={`/projects/${p.slug}/tasks`}>{p.name}</Link>,
                  badge: (
                    <span className={p.archivedAt ? "badge badge-neutral" : "badge badge-success"}>
                      {p.archivedAt ? "Đã lưu trữ" : "Đang hoạt động"}
                    </span>
                  ),
                  fields: [
                    { label: "Mã", value: <code>{p.slug}</code> },
                  ],
                  details: p.description ? [{ label: "Mô tả", value: p.description }] : undefined,
                  actions: (
                    <>
                      <Link href={`/projects/${p.slug}/tasks`} className="btn btn-secondary btn-sm">
                        Mở Kanban
                      </Link>
                      {canWrite && !p.archivedAt ? <ProjectRowActions slug={p.slug} name={p.name} /> : null}
                    </>
                  ),
                }))}
              />
            </>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
