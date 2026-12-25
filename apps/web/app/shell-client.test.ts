import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Me } from "../lib/server-api";
import { navSections } from "../lib/nav";

let mockedPathname = "/dashboard";

vi.mock("next/navigation", () => ({
  usePathname: () => mockedPathname,
  useRouter: () => ({ refresh: vi.fn() }),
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
      "run:read",
      "approval:read",
      "support_product:read",
    ]);
    const fullSections = navSections(fullMe);
    expect(getBottomNavItems(fullSections.main)).toEqual([
      { href: "/dashboard", label: "Tổng quan" },
      { href: "/inbox", label: "Việc chờ tôi" },
      { href: "/projects", label: "Dự án" },
      { href: "/runs", label: "Lượt chạy" },
    ]);

    // /inbox needs approval:read (GET /owner-inbox), so it is absent without it.
    const limitedMe = makeMe(["dashboard:read", "project:read"]);
    const limitedSections = navSections(limitedMe);
    expect(getBottomNavItems(limitedSections.main)).toEqual([
      { href: "/dashboard", label: "Tổng quan" },
      { href: "/projects", label: "Dự án" },
    ]);
  });

  it("groupMainNavItems groups permitted items into Làm việc · Theo dõi · Cấu hình", () => {
    const me = makeMe([
      "dashboard:read",
      "project:read",
      "task:read",
      "run:read",
      "approval:read",
      "support_product:read",
      "agent:read",
      "worker:read",
      "provider_account:read",
      "member:read",
    ]);
    const { main } = navSections(me);
    const groups = groupMainNavItems(main);
    expect(groups.map((g) => g.title)).toEqual([
      "Làm việc",
      "Theo dõi",
      "Cấu hình",
    ]);
    expect(groups[0]?.items.map((i) => i.href)).toEqual([
      "/dashboard",
      "/inbox",
      "/projects",
      "/tasks",
    ]);
    expect(groups[1]?.items.map((i) => i.href)).toEqual([
      "/runs",
      "/approvals",
      "/budgets",
      "/support",
    ]);
    expect(groups[2]?.items.map((i) => i.href)).toEqual([
      "/agents",
      "/workers",
      "/provider-accounts",
      "/members",
    ]);
  });

  it("renders bottom nav with permitted items, descriptive tooltips, and aria-current='page' on active route", () => {
    mockedPathname = "/projects";
    const me = makeMe(["dashboard:read", "project:read", "run:read"]);
    const { main, platform } = navSections(me);

    const html = renderToStaticMarkup(
      createElement(ShellClient, { me, main, platform, children: createElement("div", null, "Page body") }),
    );

    expect(html).toContain('data-testid="mobile-bottom-nav"');
    expect(html).toContain('data-testid="mobile-bottom-nav-more"');
    expect(html).toContain("Tổng quan");
    expect(html).not.toContain('href="/inbox"');
    expect(html).toContain("Dự án");
    expect(html).toContain("Lượt chạy");
    expect(html).not.toContain('href="/approvals"');
    // Active /projects link has aria-current="page"
    expect(html).toMatch(/href="\/projects"[^>]*aria-current="page"/);
    // Inactive /dashboard link does not have aria-current="page"
    expect(html).not.toMatch(/href="\/dashboard"[^>]*aria-current="page"/);
    // Sidebar items include explanatory title tooltips
    expect(html).toMatch(/href="\/runs"[^>]*title="Theo dõi[^"]+"/);
  });
});

describe("main nav grouping covers every nav item (SDK-2a regression)", () => {
  it("with every permission, groups are exactly Làm việc / Theo dõi / Cấu hình and no item is left out", () => {
    const allMe = makeMe([
      "agent:read",
      "approval:read",
      "dashboard:read",
      "member:read",
      "project:read",
      "provider_account:read",
      "run:read",
      "run_tool_approval:decide",
      "support_product:read",
      "task:read",
      "worker:read",
    ]);
    const main = navSections(allMe).main;
    const groups = groupMainNavItems(main);
    expect(groups.map((g) => g.title)).toEqual(["Làm việc", "Theo dõi", "Cấu hình"]);
    const grouped = groups.flatMap((g) => g.items.map((i) => i.href)).sort();
    expect(grouped).toEqual(main.map((i) => i.href).sort());
    expect(groups[1]!.items.map((i) => i.href)).toContain("/tool-approvals");
  });
});
