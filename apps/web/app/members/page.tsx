import { ROLE_KEYS, type Member, type RoleKey } from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { buildRolePreview, type RolePreview } from "../../lib/role-preview";
import { roleLabel } from "../../lib/roles";
import { EmptyState, TableWrap } from "../components/ui";
import { PageWithCreate } from "../components/collapsible-create";
import { AssignRoleForm, MemberRowActions } from "./forms";
import { RolePreviewPanel } from "./role-preview-panel";

export const dynamic = "force-dynamic";

const ROLE_PREVIEWS = Object.fromEntries(ROLE_KEYS.map((r) => [r, buildRolePreview([r])])) as Record<RoleKey, RolePreview>;

function EffectivePermissions({ roles }: { roles: string[] }) {
  const preview = buildRolePreview(roles);
  return (
    <details className="effective-permissions">
      <summary>{`Xem ${preview.count} quyền`}</summary>
      <RolePreviewPanel preview={preview} showDenied={false} />
    </details>
  );
}

export default async function MembersPage() {
  const me = await apiGet<Me>("/auth/me");
  const members = await apiGet<Member[]>("/org/members");
  const canWrite = can(me, "member:write");

  return (
    <PageWithCreate
      breadcrumbs={[...homeCrumb(me), { label: "Thành viên" }]}
      title={`Thành viên${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
      subtitle="Quản lý vai trò thành viên trong tổ chức."
      createForm={members !== null && canWrite ? <AssignRoleForm previews={ROLE_PREVIEWS} /> : undefined}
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
              <TableWrap label="Danh sách thành viên tổ chức" responsive>
                <table>
                  <thead>
                    <tr>
                      <th className="num">GitHub ID</th>
                      <th>Login</th>
                      <th>Vai trò</th>
                      {canWrite ? <th>Thao tác</th> : null}
                      <th>Quyền hiệu lực</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((m) => (
                      <tr key={m.githubUserId} data-testid={`member-${m.githubUserId}`}>
                        <td data-label="GitHub ID" className="num" data-capture-mask="">{m.githubUserId}</td>
                        <td data-label="Login" data-capture-mask="">{m.githubLogin ?? "—"}</td>
                        <td data-label="Vai trò">{m.roles.map(roleLabel).join(", ")}</td>
                        {canWrite ? (
                          <td data-label="Thao tác">
                            <MemberRowActions githubUserId={m.githubUserId} roles={m.roles} />
                          </td>
                        ) : null}
                        <td data-label="Quyền hiệu lực"><EffectivePermissions roles={m.roles} /></td>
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
