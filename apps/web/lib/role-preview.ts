import { permissionsFor, type Permission } from "@aidevteam/contracts";
import { PERMISSION_AREAS, PERMISSION_LABELS, type PermissionArea } from "./permission-labels";

/** Plain data, so the server page can compute it and hand it to client components without shipping contracts. */
export interface RolePreview {
  count: number;
  allowed: { area: PermissionArea; labels: string[] }[];
  denied: string[];
  elevatedNote: string | null;
  scopeNote: string | null;
}

/** Permissions worth calling out when a role lacks them. Whether it lacks them is always computed. */
export const KEY_PERMISSIONS: readonly Permission[] = [
  "member:write",
  "provider_secret:write",
  "project:assign",
  "project:write",
  "task:write",
  "dispatch:execute",
  "run_tool_approval:decide",
  "support_ticket:read",
  "docs_draft:publish",
  "audit:read",
];

/** Holding any of these makes a role "elevated"; the note names only what is actually held. */
const ELEVATED: readonly (readonly [Permission, string])[] = [
  ["member:write", "quản lý thành viên"],
  ["provider_secret:write", "quản lý khoá bí mật"],
];

/** O-07: no permission records an approval, so this holds for every role. */
export const NO_APPROVAL_NOTE = "Ghi quyết định duyệt UAT hay production trên giao diện (không vai trò nào có quyền này)";

const labelOf = (p: Permission) => PERMISSION_LABELS[p].label;

/** RBAC_MATRIX.md (P2-13): what project_member adds is limited to assigned projects, unless another role is org-wide. */
function projectScopeNote(roles: readonly string[]): string | null {
  if (!roles.includes("project_member")) return null;
  const orgWide = permissionsFor(roles.filter((r) => r !== "project_member"));
  if (orgWide.has("task:write") && orgWide.has("dispatch:execute")) {
    return "Vai trò khác của thành viên này đã cho quyền trên mọi dự án, nên giới hạn theo dự án được giao không áp dụng.";
  }
  if (orgWide.has("project:read")) {
    return "Xem được mọi dự án nhờ vai trò khác, nhưng tạo, sửa và giao task thì chỉ trên dự án được giao quyền ghi.";
  }
  return "Dự án, task và run chỉ xem được trên dự án được giao. Tạo, sửa và giao task cần dự án được giao quyền ghi.";
}

/** Display only: the API enforces permissions. Unknown roles contribute nothing. */
export function buildRolePreview(roles: readonly string[]): RolePreview {
  const held = permissionsFor(roles);
  const elevated = ELEVATED.filter(([p]) => held.has(p)).map(([, phrase]) => phrase);
  return {
    count: held.size,
    allowed: PERMISSION_AREAS.map((area) => ({
      area,
      labels: [...held].filter((p) => PERMISSION_LABELS[p].area === area).map(labelOf),
    })).filter((g) => g.labels.length > 0),
    denied: [...KEY_PERMISSIONS.filter((p) => !held.has(p)).map(labelOf), NO_APPROVAL_NOTE],
    elevatedNote: elevated.length > 0 ? `Vai trò quyền cao: được ${elevated.join(" và ")}. Chỉ gán cho người thật sự cần.` : null,
    scopeNote: projectScopeNote(roles),
  };
}
