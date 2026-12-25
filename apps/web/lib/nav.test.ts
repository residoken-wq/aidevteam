import { ROLE_PERMISSIONS } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { homeCrumb, navItems, navSections } from "./nav";
import type { Me } from "./server-api";

function fakeMe(opts: {
  roles?: string[];
  permissions?: string[];
  hasActiveOrg?: boolean;
  platformPermissions?: string[];
}): Me {
  const { roles = [], permissions = [], hasActiveOrg = true, platformPermissions = [] } = opts;
  return {
    githubUserId: 900000001,
    githubLogin: "test-user-01",
    orgs: hasActiveOrg ? [{ slug: "test-org", roles }] : [],
    activeOrg: hasActiveOrg
      ? {
          slug: "test-org",
          roles,
          permissions,
        }
      : null,
    platformPermissions,
  };
}

describe("navItems (AC-1)", () => {
  it("returns all 13 main nav links in Làm việc · Theo dõi · Cấu hình order for org_admin", () => {
    const perms = Array.from(ROLE_PERMISSIONS.org_admin);
    const me = fakeMe({ roles: ["org_admin"], permissions: perms });
    const items = navItems(me);

    expect(items.map((i) => i.label)).toEqual([
      "Tổng quan",
      "Việc chờ tôi",
      "Dự án",
      "Tìm task",
      "Lượt chạy",
      "Duyệt tool agent",
      "Duyệt release",
      "Ngân sách",
      "Hỗ trợ khách hàng",
      "Agent",
      "Worker",
      "Tài khoản provider",
      "Thành viên",
    ]);
    expect(items.every((i) => i.section === "main")).toBe(true);
  });

  it("returns 12 main links for maintainer (excludes Thành viên)", () => {
    const perms = Array.from(ROLE_PERMISSIONS.maintainer);
    const me = fakeMe({ roles: ["maintainer"], permissions: perms });
    const items = navItems(me);

    expect(items.map((i) => i.label)).toEqual([
      "Tổng quan",
      "Việc chờ tôi",
      "Dự án",
      "Tìm task",
      "Lượt chạy",
      "Duyệt tool agent",
      "Duyệt release",
      "Ngân sách",
      "Hỗ trợ khách hàng",
      "Agent",
      "Worker",
      "Tài khoản provider",
    ]);
    expect(items.map((i) => i.href)).not.toContain("/members");
  });

  it("returns main links for viewer including Ngân sách and Hỗ trợ khách hàng (excludes Thành viên and Quản trị tổ chức)", () => {
    const perms = Array.from(ROLE_PERMISSIONS.viewer);
    const me = fakeMe({ roles: ["viewer"], permissions: perms });
    const items = navItems(me);

    expect(items.map((i) => i.label)).toEqual([
      "Tổng quan",
      "Việc chờ tôi",
      "Dự án",
      "Tìm task",
      "Lượt chạy",
      "Duyệt release",
      "Ngân sách",
      "Hỗ trợ khách hàng",
      "Agent",
      "Worker",
      "Tài khoản provider",
    ]);
    expect(items.map((i) => i.href)).not.toContain("/members");
    expect(items.map((i) => i.href)).not.toContain("/platform/orgs");
  });

  it("returns empty list when user has no active org and no platform permissions", () => {
    const me = fakeMe({ hasActiveOrg: false });
    expect(navItems(me)).toEqual([]);
  });

  it("returns only platform links when platform admin has no active org", () => {
    const me = fakeMe({
      hasActiveOrg: false,
      platformPermissions: ["platform:org:read"],
    });
    const items = navItems(me);

    expect(items).toEqual([
      { href: "/platform/orgs", label: "Quản trị tổ chức", section: "platform" },
    ]);
  });

  it("combines org links and platform link when platform admin also has an active org", () => {
    const perms = Array.from(ROLE_PERMISSIONS.viewer);
    const me = fakeMe({
      roles: ["viewer"],
      permissions: perms,
      platformPermissions: ["platform:org:read"],
    });
    const items = navItems(me);

    expect(items.map((i) => i.label)).toEqual([
      "Tổng quan",
      "Việc chờ tôi",
      "Dự án",
      "Tìm task",
      "Lượt chạy",
      "Duyệt release",
      "Ngân sách",
      "Hỗ trợ khách hàng",
      "Agent",
      "Worker",
      "Tài khoản provider",
      "Quản trị tổ chức",
    ]);
    expect(items.find((i) => i.href === "/platform/orgs")?.section).toBe("platform");
  });

  it("returns concise sidebar for project_member (Dự án, Tìm task, Lượt chạy, Agent, Worker) and hides /inbox", () => {
    const perms = Array.from(ROLE_PERMISSIONS.project_member);
    const me = fakeMe({ roles: ["project_member"], permissions: perms });
    const items = navItems(me);

    expect(items.map((i) => i.label)).toEqual(["Dự án", "Tìm task", "Lượt chạy", "Agent", "Worker"]);
    expect(items.map((i) => i.href)).not.toContain("/dashboard");
    expect(items.map((i) => i.href)).not.toContain("/inbox");
    expect(items.map((i) => i.href)).not.toContain("/provider-accounts");
    expect(items.map((i) => i.href)).not.toContain("/budgets");
    expect(items.map((i) => i.href)).not.toContain("/approvals");
    expect(items.map((i) => i.href)).not.toContain("/support");
    expect(items.map((i) => i.href)).not.toContain("/members");
  });

  it("hides Việc chờ tôi (/inbox) when approval:read permission is missing, even with dashboard:read", () => {
    const permsWithoutApproval = Array.from(ROLE_PERMISSIONS.viewer).filter((p) => p !== "approval:read");
    const me = fakeMe({ roles: ["viewer"], permissions: [...new Set([...permsWithoutApproval, "dashboard:read"])] });
    expect(navItems(me).map((i) => i.href)).toContain("/dashboard");
    const items = navItems(me);

    expect(items.map((i) => i.href)).not.toContain("/inbox");
    expect(items.map((i) => i.label)).not.toContain("Việc chờ tôi");
  });

  it("hides Hỗ trợ khách hàng link when support_product:read permission is missing", () => {
    const permsWithoutSupport = Array.from(ROLE_PERMISSIONS.viewer).filter(
      (p) => p !== "support_product:read",
    );
    const me = fakeMe({ roles: ["viewer"], permissions: permsWithoutSupport });
    const items = navItems(me);

    expect(items.map((i) => i.href)).not.toContain("/support");
    expect(items.map((i) => i.label)).not.toContain("Hỗ trợ khách hàng");
  });

  it("default deny: unknown or strange permissions do not add any links", () => {
    const me = fakeMe({
      roles: ["custom"],
      permissions: ["custom:all", "admin:super", "member:delete", "strange:perm"],
    });
    expect(navItems(me)).toEqual([]);
  });

  it("returns empty array for null user", () => {
    expect(navItems(null)).toEqual([]);
  });
});

describe("navSections", () => {
  it("splits main and platform items correctly", () => {
    const perms = Array.from(ROLE_PERMISSIONS.maintainer);
    const me = fakeMe({
      roles: ["maintainer"],
      permissions: perms,
      platformPermissions: ["platform:org:read"],
    });
    const sections = navSections(me);

    expect(sections.main.map((i) => i.label)).toEqual([
      "Tổng quan",
      "Việc chờ tôi",
      "Dự án",
      "Tìm task",
      "Lượt chạy",
      "Duyệt tool agent",
      "Duyệt release",
      "Ngân sách",
      "Hỗ trợ khách hàng",
      "Agent",
      "Worker",
      "Tài khoản provider",
    ]);
    expect(sections.platform.map((i) => i.label)).toEqual(["Quản trị tổ chức"]);
  });
});

describe("homeCrumb", () => {
  it("links to the dashboard for roles with dashboard:read", () => {
    const me = fakeMe({ roles: ["viewer"], permissions: Array.from(ROLE_PERMISSIONS.viewer) });
    expect(homeCrumb(me)).toEqual([{ label: "Tổng quan", href: "/dashboard" }]);
  });

  it("returns no crumb for project_member, who cannot open the dashboard", () => {
    const me = fakeMe({ roles: ["project_member"], permissions: Array.from(ROLE_PERMISSIONS.project_member) });
    expect(homeCrumb(me)).toEqual([]);
  });

  it("returns no crumb without a session or active org", () => {
    expect(homeCrumb(null)).toEqual([]);
    expect(homeCrumb(fakeMe({ hasActiveOrg: false }))).toEqual([]);
  });
});
