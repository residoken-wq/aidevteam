"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { NavItem } from "../lib/nav";
import { roleLabel } from "../lib/roles";
import { isEmbedPath } from "../lib/security-headers";
import type { Me } from "../lib/server-api";
import { NavLink } from "./nav-link";

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const selector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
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
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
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
            ☰
          </button>
          <Link href="/" className="app-brand">
            AI Dev Team Control Center
          </Link>
          {me.activeOrg ? (
            <span className="app-org-info">
              {me.activeOrg.slug} ({me.activeOrg.roles.map(roleLabel).join(", ")})
            </span>
          ) : null}
        </div>
        <div className="app-header-right">
          <Link href="/profile" className="app-user-info">
            {me.githubLogin ?? `GitHub #${me.githubUserId}`}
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
          className={drawerOpen ? "app-sidebar is-open" : "app-sidebar"}
          aria-label="Thanh điều hướng"
        >
          <div className="sidebar-mobile-header">
            <span className="font-semibold">Điều hướng</span>
            <button
              ref={closeBtnRef}
              type="button"
              className="btn-secondary"
              data-testid="mobile-nav-close"
              aria-label="Đóng menu điều hướng"
              onClick={() => closeDrawer(true)}
            >
              Đóng
            </button>
          </div>
          {main.length > 0 ? (
            <nav aria-label="Điều hướng chính" className="nav-main">
              <ul className="nav-list">
                {main.map((item) => (
                  <li key={item.href} className="nav-item">
                    <NavLink href={item.href} onNavigate={() => closeDrawer(false)}>
                      {item.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
          {platform.length > 0 ? (
            <nav aria-label="Quản trị nền tảng" className="nav-platform">
              <div className="nav-section-title">Quản trị nền tảng</div>
              <ul className="nav-list">
                {platform.map((item) => (
                  <li key={item.href} className="nav-item">
                    <NavLink href={item.href} onNavigate={() => closeDrawer(false)}>
                      {item.label}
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
    </div>
  );
}
