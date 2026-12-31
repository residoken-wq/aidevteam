import { PERMISSIONS, ROLE_KEYS, ROLE_PERMISSIONS, permissionsFor, type Permission } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { PERMISSION_LABELS } from "./permission-labels";
import { KEY_PERMISSIONS, NO_APPROVAL_NOTE, buildRolePreview } from "./role-preview";

const labelsOf = (ps: Iterable<Permission>) => [...ps].map((p) => PERMISSION_LABELS[p].label).sort();
const allowedOf = (roles: readonly string[]) => buildRolePreview(roles).allowed.flatMap((g) => g.labels).sort();

describe("buildRolePreview (P2-04B)", () => {
  it.each(ROLE_KEYS)("lists exactly ROLE_PERMISSIONS for %s", (role) => {
    expect(allowedOf([role])).toEqual(labelsOf(ROLE_PERMISSIONS[role]));
    expect(buildRolePreview([role]).count).toBe(ROLE_PERMISSIONS[role].size);
  });

  it.each(ROLE_KEYS)("denied list for %s is the key permissions it lacks, plus release approval", (role) => {
    const missing = KEY_PERMISSIONS.filter((p) => !ROLE_PERMISSIONS[role].has(p));
    expect(buildRolePreview([role]).denied).toEqual([...missing.map((p) => PERMISSION_LABELS[p].label), NO_APPROVAL_NOTE]);
  });

  it("groups each area once", () => {
    const areas = buildRolePreview(["org_admin"]).allowed.map((g) => g.area);
    expect(new Set(areas).size).toBe(areas.length);
  });

  it("returns the union for several roles", () => {
    const roles = ["viewer", "project_member"];
    expect(allowedOf(roles)).toEqual(labelsOf(permissionsFor(roles)));
  });

  it("gives nothing to unknown roles (default deny)", () => {
    const p = buildRolePreview(["__proto__", "owner"]);
    expect(p.count).toBe(0);
    expect(p.allowed).toEqual([]);
    expect(p.elevatedNote).toBeNull();
    expect(p.scopeNote).toBeNull();
  });

  it("marks only roles that manage members or secrets as elevated", () => {
    for (const role of ROLE_KEYS) {
      const sensitive = ROLE_PERMISSIONS[role].has("member:write") || ROLE_PERMISSIONS[role].has("provider_secret:write");
      expect(buildRolePreview([role]).elevatedNote !== null).toBe(sensitive);
    }
    expect(buildRolePreview(["org_admin"]).elevatedNote).toContain("quản lý thành viên và quản lý khoá bí mật");
  });

  // RBAC_MATRIX.md, P2-13 paragraph; enforcement in apps/api/src/rbac/project-scope.ts.
  it("explains the project_member assignment limit according to the other roles held", () => {
    expect(buildRolePreview(["viewer"]).scopeNote).toBeNull();
    expect(buildRolePreview(["maintainer"]).scopeNote).toBeNull();
    const alone = buildRolePreview(["project_member"]).scopeNote;
    const withViewer = buildRolePreview(["viewer", "project_member"]).scopeNote;
    const withMaintainer = buildRolePreview(["project_member", "maintainer"]).scopeNote;
    expect(alone).toContain("chỉ xem được trên dự án được giao");
    expect(withViewer).toContain("Xem được mọi dự án");
    expect(withViewer).toContain("chỉ trên dự án được giao quyền ghi");
    expect(withMaintainer).toContain("mọi dự án");
    expect(withMaintainer).not.toContain("chỉ trên");
    expect(buildRolePreview(["project_member", "org_admin"]).scopeNote).toBe(withMaintainer);
  });

  it("only names real permissions as key permissions", () => {
    for (const p of KEY_PERMISSIONS) expect(PERMISSIONS).toContain(p);
  });
});
