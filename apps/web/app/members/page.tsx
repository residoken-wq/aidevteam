import type { Member } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { roleLabel } from "../../lib/roles";
import { TableWrap } from "../components/ui";
import { MobileCardList } from "../components/responsive-list";
import { AssignRoleForm, MemberRowActions } from "./forms";

export const dynamic = "force-dynamic";

export default async function MembersPage() {
  const me = await apiGet<Me>("/auth/me");
  const members = await apiGet<Member[]>("/org/members");
  const canWrite = can(me, "member:write");

  return (
    <div className="stack">
      <p>
        <Link href="/">← Trang chủ</Link>
      </p>
      <h1>Thành viên {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>
      {members === null ? (
        <p role="status">Bạn chưa có quyền xem thành viên trong tổ chức này.</p>
      ) : (
        <>
          {canWrite ? <AssignRoleForm /> : null}
          {members.length === 0 ? (
            <p>Chưa có thành viên nào.</p>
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
    </div>
  );
}
