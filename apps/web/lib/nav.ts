import type { Me } from "./server-api";
import { can, canPlatform } from "./server-api";

export interface NavItem {
  href: string;
  label: string;
  section: "main" | "platform";
}

export function navItems(me: Me | null): NavItem[] {
  if (!me) return [];

  const items: NavItem[] = [];

  if (me.activeOrg) {
    if (can(me, "dashboard:read")) {
      items.push({ href: "/dashboard", label: "Tổng quan", section: "main" });
    }
    // GET /owner-inbox requires approval:read (apps/api/src/owner-inbox/owner-inbox.controller.ts).
    if (can(me, "approval:read")) {
      items.push({ href: "/inbox", label: "Việc chờ tôi", section: "main" });
    }
    if (can(me, "project:read")) {
      items.push({ href: "/projects", label: "Dự án", section: "main" });
    }
    if (can(me, "task:read")) {
      items.push({ href: "/tasks", label: "Tìm task", section: "main" });
    }
    if (can(me, "run:read")) {
      items.push({ href: "/runs", label: "Lượt chạy", section: "main" });
    }
    // SDK-2a: GET /tool-approvals requires run_tool_approval:decide (maintainer, org_admin).
    if (can(me, "run_tool_approval:decide")) {
      items.push({ href: "/tool-approvals", label: "Duyệt tool agent", section: "main" });
    }
    if (can(me, "approval:read")) {
      items.push({ href: "/approvals", label: "Duyệt release", section: "main" });
    }
    if (can(me, "provider_account:read")) {
      items.push({ href: "/budgets", label: "Ngân sách", section: "main" });
    }
    if (can(me, "support_product:read")) {
      items.push({ href: "/support", label: "Hỗ trợ khách hàng", section: "main" });
    }
    if (can(me, "agent:read")) {
      items.push({ href: "/agents", label: "Agent", section: "main" });
    }
    if (can(me, "worker:read")) {
      items.push({ href: "/workers", label: "Worker", section: "main" });
    }
    if (can(me, "provider_account:read")) {
      items.push({ href: "/provider-accounts", label: "Tài khoản provider", section: "main" });
    }
    if (can(me, "member:read")) {
      items.push({ href: "/members", label: "Thành viên", section: "main" });
    }
  }

  if (canPlatform(me, "platform:org:read")) {
    items.push({ href: "/platform/orgs", label: "Quản trị tổ chức", section: "platform" });
  }

  return items;
}

export function navSections(me: Me | null): { main: NavItem[]; platform: NavItem[] } {
  const all = navItems(me);
  return {
    main: all.filter((i) => i.section === "main"),
    platform: all.filter((i) => i.section === "platform"),
  };
}

/**
 * Root breadcrumb pointing at the dashboard, only for users who can open it.
 * project_member has no `dashboard:read`, so a link there would be a dead end.
 */
export function homeCrumb(me: Me | null): { label: string; href: string }[] {
  return me?.activeOrg && can(me, "dashboard:read") ? [{ label: "Tổng quan", href: "/dashboard" }] : [];
}
