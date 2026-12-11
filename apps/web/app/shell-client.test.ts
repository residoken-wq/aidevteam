import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Me } from "../lib/server-api";
import { navSections } from "../lib/nav";

let mockedPathname = "/dashboard";

vi.mock("next/navigation", () => ({
  usePathname: () => mockedPathname,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));

import { getBottomNavItems, groupMainNavItems, ShellClient } from "./shell-client";

function makeMe(permissions: string[]): Me {
  return {
    id: "u1",
    githubUserId: 900000001,
    githubLogin: "test-user-01",
    platformRoles: [],
    activeOrg: {
      id: "org-1",
      slug: "demo-org",
      name: "Demo Org",
      roles: ["org_admin"],
      permissions,
    },
    orgs: [],
  } as unknown as Me;
}

describe("ShellClient & Mobile Bottom Nav (UX-02)", () => {
  it("getBottomNavItems filters bottom nav links according to lib/nav.ts permissions", () => {
    const fullMe = makeMe([
      "dashboard:read",
      "project:read",
      "task:read",
      "approval:read",
      "support_product:read",
    ]);
    const fullSections = navSections(fullMe);
    expect(getBottomNavItems(fullSections.main)).toEqual([
      { href: "/dashboard", label: "Tổng quan" },
      { href: "/tasks", label: "Task" },
      { href: "/approvals", label: "Duyệt" },
      { href: "/support", label: "Hỗ trợ" },
    ]);

    const limitedMe = makeMe(["dashboard:read", "task:read"]);
    const limitedSections = navSections(limitedMe);
    expect(getBottomNavItems(limitedSections.main)).toEqual([
      { href: "/dashboard", label: "Tổng quan" },
      { href: "/tasks", label: "Task" },
    ]);
  });

  it("groupMainNavItems groups permitted items into clear v2 sections", () => {
    const me = makeMe([
      "dashboard:read",
      "project:read",
      "task:read",
      "agent:read",
      "worker:read",
      "approval:read",
      "support_product:read",
      "member:read",
    ]);
    const { main } = navSections(me);
    const groups = groupMainNavItems(main);
    expect(groups.map((g) => g.title)).toEqual([
      "Tổng quan",
      "Công việc",
      "Agent & Worker",
      "Release & Duyệt",
      "Hỗ trợ KH",
      "Quản trị",
    ]);
  });

  it("renders bottom nav with permitted items and aria-current='page' on active route", () => {
    mockedPathname = "/tasks";
    const me = makeMe(["dashboard:read", "task:read", "support_product:read"]);
    const { main, platform } = navSections(me);

    const html = renderToStaticMarkup(
      createElement(
        ShellClient,
        { me, main, platform },
        createElement("div", null, "Page body"),
      ),
    );

    expect(html).toContain('data-testid="mobile-bottom-nav"');
    expect(html).toContain('data-testid="mobile-bottom-nav-more"');
    expect(html).toContain("Tổng quan");
    expect(html).toContain("Task");
    expect(html).toContain("Hỗ trợ");
    expect(html).not.toContain('href="/approvals"');
    // Active /tasks link has aria-current="page"
    expect(html).toMatch(/href="\/tasks"[^>]*aria-current="page"/);
    // Inactive /dashboard link does not have aria-current="page"
    expect(html).not.toMatch(/href="\/dashboard"[^>]*aria-current="page"/);
  });
});
