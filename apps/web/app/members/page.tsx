import type { Member } from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../lib/server-api";
import { roleLabel } from "../../lib/roles";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { MobileCardList } from "../components/responsive-list";
import { AssignRoleForm, MemberRowActions } from "./forms";

export const dynamic = "force-dynamic";

export default async function MembersPage() {
  const me = await apiGet<Me>("/auth/me");
  const members = await apiGet<Member[]>("/org/members");
  const canWrite = can(me, "member:write");

  return (
    <PageWithCreate
      breadcrumbs={[{ label: "Tổng quan", href: "/dashboard" }, { label: "Thành viên" }]}
      title={`Thành viên${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý vai trò thành viên trong tổ chức."
      createForm={members !== null && canWrite ? <AssignRoleForm /> : undefined}
    >
      {members === null ? (
        <p role="status">Bạn chưa có quyền xem thành viên trong tổ chức này.</p>
      ) : (
        <>
          {members.length === 0 ? (
            <EmptyState
              testId="empty-members"
              title="Chưa có thành viên nào."
              description={
                canWrite
                  ? "Gán vai trò cho thành viên bằng GitHub User ID ở biểu mẫu phía trên."
                  : "Chưa có thành viên nào trong tổ chức này."
              }
            />
          ) : (
            <>
              <TableWrap label="Danh sách thành viên tổ chức" desktopOnly>
                <table>
                  <thead>
                    <tr>
                      <th className="num">GitHub ID</th>
                      <th>Login</th>
                      <th>Vai trò</th>
                      {canWrite ? <th>Thao tác</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((m) => (
                      <tr key={m.githubUserId} data-testid={`member-${m.githubUserId}`}>
                        <td className="num">{m.githubUserId}</td>
                        <td>{m.githubLogin ?? "—"}</td>
                        <td>{m.roles.map(roleLabel).join(", ")}</td>
                        {canWrite ? (
                          <td>
                            <MemberRowActions githubUserId={m.githubUserId} roles={m.roles} />
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              <MobileCardList
                ariaLabel="Danh sách thành viên tổ chức"
                testId="members-mobile-list"
                items={members.map((m) => ({
                  key: String(m.githubUserId),
                  testId: `member-${m.githubUserId}-card`,
                  title: m.githubLogin ?? `ID ${m.githubUserId}`,
                  badge: <span className="badge badge-info">{m.roles.map(roleLabel).join(", ") || "—"}</span>,
                  fields: [
                    { label: "GitHub ID", value: m.githubUserId },
                  ],
                  actions: canWrite ? <MemberRowActions githubUserId={m.githubUserId} roles={m.roles} /> : undefined,
                }))}
              />
            </>
          )}
        </>
      )}
    </PageWithCreate>
  );
}
