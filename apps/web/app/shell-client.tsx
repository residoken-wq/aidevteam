"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { NavItem } from "../lib/nav";
import { roleLabel } from "../lib/roles";
import { isEmbedPath } from "../lib/security-headers";
import type { Me } from "../lib/server-api";
import { IconMenu, IconPanelLeft, IconUser, IconX, NavIcon } from "./components/icons";
import { NavLink } from "./nav-link";
import { OrgSwitcher } from "./org-switcher";

export interface NavGroup {
  title: string;
  items: NavItem[];
}

const MAIN_NAV_GROUPS: Array<{ title: string; hrefs: string[] }> = [
  { title: "Làm việc", hrefs: ["/dashboard", "/inbox", "/projects", "/tasks"] },
  { title: "Theo dõi", hrefs: ["/runs", "/tool-approvals", "/approvals", "/budgets", "/support"] },
  { title: "Cấu hình", hrefs: ["/agents", "/workers", "/provider-accounts", "/members"] },
];

const NAV_TOOLTIPS: Record<string, string> = {
  "/dashboard": "Tổng quan tiến độ, việc cần làm và hoạt động gần đây của tổ chức.",
  "/inbox": "Danh sách release, pull request, hợp đồng task và escalation đang chờ bạn xử lý.",
  "/projects": "Quản lý danh sách dự án, kho mã nguồn và bảng Kanban của từng dự án.",
  "/tasks": "Tìm kiếm, lọc và theo dõi toàn bộ task trong các dự án.",
  "/runs": "Theo dõi lịch sử và trạng thái các lượt chạy của agent và worker.",
  "/tool-approvals": "Xem và quyết định các yêu cầu dùng tool đang chờ người duyệt của agent.",
  "/approvals": "Xem và duyệt các yêu cầu phát hành (release) lên UAT và Production.",
  "/budgets": "Theo dõi hạn mức ngân sách tháng, chi phí đã dùng và đang giữ chỗ theo tổ chức và tài khoản provider.",
  "/support": "Quản lý sản phẩm hỗ trợ khách hàng, cơ sở tri thức và ticket.",
  "/agents": "Cấu hình vai trò AI (dev, reviewer…), năng lực và tài khoản provider sử dụng.",
  "/workers": "Quản lý nơi chạy việc (mock thử nghiệm hoặc remote_coding trên VPS) và gắn vào dự án.",
  "/provider-accounts": "Quản lý tài khoản dịch vụ AI (Claude…) và trạng thái cấu hình secret mà agent dùng.",
  "/members": "Quản lý thành viên và phân quyền trong tổ chức.",
  "/platform/orgs": "Quản trị danh sách các tổ chức trên toàn nền tảng.",
};

const BOTTOM_NAV_TARGETS: Array<{ href: string; shortLabel: string }> = [
  { href: "/dashboard", shortLabel: "Tổng quan" },
  { href: "/inbox", shortLabel: "Việc chờ tôi" },
  { href: "/projects", shortLabel: "Dự án" },
  { href: "/runs", shortLabel: "Lượt chạy" },
];

export function groupMainNavItems(main: NavItem[]): NavGroup[] {
  const byHref = new Map(main.map((item) => [item.href, item]));
  const assigned = new Set<string>();
  const groups: NavGroup[] = [];

  for (const def of MAIN_NAV_GROUPS) {
    const items: NavItem[] = [];
    for (const href of def.hrefs) {
      const found = byHref.get(href);
      if (found) {
        items.push(found);
        assigned.add(href);
      }
    }
    if (items.length > 0) {
      groups.push({ title: def.title, items });
    }
  }

  const remaining = main.filter((item) => !assigned.has(item.href));
  if (remaining.length > 0) {
    groups.push({ title: "Khác", items: remaining });
  }

  return groups;
}

export function getBottomNavItems(main: NavItem[]): Array<{ href: string; label: string }> {
  const allowedHrefs = new Set(main.map((item) => item.href));
  return BOTTOM_NAV_TARGETS.filter((t) => allowedHrefs.has(t.href)).map((t) => ({
    href: t.href,
    label: t.shortLabel,
  }));
}

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed",
  );
}

export function ShellClient({
  me,
  main,
  platform,
  children,
}: {
  me: Me;
  main: NavItem[];
  platform: NavItem[];
  children?: ReactNode;
}) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tabletExpanded, setTabletExpanded] = useState(false);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const shouldReturnFocusRef = useRef(false);

  const closeDrawer = useCallback((returnFocus: boolean) => {
    shouldReturnFocusRef.current = returnFocus;
    setDrawerOpen(false);
  }, []);

  // Close mobile drawer whenever route changes
  useEffect(() => {
    shouldReturnFocusRef.current = false;
    setDrawerOpen(false);
  }, [pathname]);

  // Close drawer automatically if viewport widens past mobile breakpoint
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) {
        shouldReturnFocusRef.current = false;
        setDrawerOpen(false);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Lock body scroll, move focus in/out, handle Esc and Tab focus trap while mobile drawer is open
  useEffect(() => {
    if (typeof document === "undefined") return;

    if (!drawerOpen) {
      document.body.classList.remove("drawer-open");
      if (shouldReturnFocusRef.current) {
        shouldReturnFocusRef.current = false;
        toggleBtnRef.current?.focus();
      }
      return;
    }

    document.body.classList.add("drawer-open");
    requestAnimationFrame(() => {
      const focusables = getFocusableElements(sidebarRef.current);
      if (closeBtnRef.current) {
        closeBtnRef.current.focus();
      } else if (focusables.length > 0) {
        focusables[0]!.focus();
      }
    });

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeDrawer(true);
        return;
      }
      if (e.key === "Tab") {
        const focusables = getFocusableElements(sidebarRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !sidebarRef.current?.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || active === last || !sidebarRef.current?.contains(active)) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.classList.remove("drawer-open");
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerOpen, closeDrawer]);

  if (pathname === "/login" || isEmbedPath(pathname)) {
    return <>{children}</>;
  }

  const memberships =
    me.memberships ??
    me.orgs.map((o) => ({
      slug: o.slug,
      name: o.slug,
      roles: o.roles,
    }));
  const mainGroups = groupMainNavItems(main);
  const bottomItems = getBottomNavItems(main);
  const sidebarClassName = [
    "app-sidebar",
    drawerOpen ? "is-open" : "",
    tabletExpanded ? "is-tablet-expanded" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Bỏ qua tới nội dung chính
      </a>
      <header className="app-header">
        <div className="app-header-left">
          <button
            ref={toggleBtnRef}
            type="button"
            className="nav-toggle-btn"
            data-testid="mobile-nav-toggle"
            aria-expanded={drawerOpen}
            aria-controls="app-sidebar-nav"
            aria-label={drawerOpen ? "Đóng menu điều hướng" : "Mở menu điều hướng"}
            onClick={() => {
              if (drawerOpen) {
                closeDrawer(true);
              } else {
                setDrawerOpen(true);
              }
            }}
          >
            <IconMenu size={20} />
          </button>
          <Link href="/" className="app-brand">
            AI Dev Team Control Center
          </Link>
          <OrgSwitcher
            memberships={memberships}
            activeOrgSlug={me.activeOrg?.slug ?? null}
          />
          {me.activeOrg ? (
            <span className="app-org-info" data-testid="header-active-org">
              {me.activeOrg.slug} ({me.activeOrg.roles.map(roleLabel).join(", ")})
            </span>
          ) : null}
        </div>
        <div className="app-header-right">
          <Link href="/profile" className="app-user-info cluster-sm">
            <IconUser size={16} />
            <span>{me.githubLogin ?? `GitHub #${me.githubUserId}`}</span>
          </Link>
          <form method="post" action="/auth/logout" className="logout-form">
            <button type="submit" className="logout-button">
              Đăng xuất
            </button>
          </form>
        </div>
      </header>
      <div className="app-body">
        <div
          className={drawerOpen ? "sidebar-backdrop is-open" : "sidebar-backdrop"}
          data-testid="mobile-nav-backdrop"
          aria-hidden="true"
          onClick={() => closeDrawer(true)}
        />
        <aside
          id="app-sidebar-nav"
          ref={sidebarRef}
          className={sidebarClassName}
          aria-label="Thanh điều hướng"
        >
          <div className="sidebar-mobile-header">
            <span className="font-semibold">Điều hướng</span>
            <button
              ref={closeBtnRef}
              type="button"
              className="btn-secondary btn-sm"
              data-testid="mobile-nav-close"
              aria-label="Đóng menu điều hướng"
              onClick={() => closeDrawer(true)}
            >
              <IconX size={16} />
              <span>Đóng</span>
            </button>
          </div>
          <div className="sidebar-tablet-header">
            <button
              type="button"
              className="btn-ghost btn-sm"
              data-testid="tablet-nav-expand"
              aria-expanded={tabletExpanded}
              aria-label={tabletExpanded ? "Thu gọn thanh điều hướng" : "Mở rộng thanh điều hướng"}
              title={tabletExpanded ? "Thu gọn thanh điều hướng" : "Mở rộng thanh điều hướng"}
              onClick={() => setTabletExpanded((prev) => !prev)}
            >
              <IconPanelLeft size={18} />
            </button>
          </div>
          {mainGroups.length > 0 ? (
            <nav aria-label="Điều hướng chính" className="nav-main">
              {mainGroups.map((group) => (
                <div key={group.title} className="nav-group">
                  <div className="nav-section-title">{group.title}</div>
                  <ul className="nav-list">
                    {group.items.map((item) => (
                      <li key={item.href} className="nav-item">
                        <NavLink
                          href={item.href}
                          title={NAV_TOOLTIPS[item.href] ?? item.label}
                          ariaLabel={item.label}
                          onNavigate={() => closeDrawer(false)}
                        >
                          <NavIcon href={item.href} className="nav-icon" size={18} />
                          <span className="nav-label">{item.label}</span>
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          ) : null}
          {platform.length > 0 ? (
            <nav aria-label="Quản trị nền tảng" className="nav-platform">
              <div className="nav-section-title">Quản trị</div>
              <ul className="nav-list">
                {platform.map((item) => (
                  <li key={item.href} className="nav-item">
                    <NavLink
                      href={item.href}
                      title={NAV_TOOLTIPS[item.href] ?? item.label}
                      ariaLabel={item.label}
                      onNavigate={() => closeDrawer(false)}
                    >
                      <NavIcon href={item.href} className="nav-icon" size={18} />
                      <span className="nav-label">{item.label}</span>
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </aside>
        <main id="main-content" className="app-main-content" tabIndex={-1}>
          {children}
        </main>
      </div>
      {(bottomItems.length > 0 || main.length > 0 || platform.length > 0) ? (
        <nav aria-label="Điều hướng nhanh" className="mobile-bottom-nav" data-testid="mobile-bottom-nav">
          {bottomItems.map((item) => (
            <NavLink
              key={item.href}
              href={item.href}
              className="mobile-bottom-nav-item"
              ariaLabel={item.label}
            >
              <NavIcon href={item.href} size={18} />
              <span className="mobile-bottom-nav-label">{item.label}</span>
            </NavLink>
          ))}
          <button
            type="button"
            className="mobile-bottom-nav-item"
            data-testid="mobile-bottom-nav-more"
            aria-expanded={drawerOpen}
            aria-controls="app-sidebar-nav"
            aria-label="Thêm mục điều hướng"
            onClick={() => setDrawerOpen((prev) => !prev)}
          >
            <IconMenu size={18} />
            <span className="mobile-bottom-nav-label">Thêm</span>
          </button>
        </nav>
      ) : null}
    </div>
  );
}
