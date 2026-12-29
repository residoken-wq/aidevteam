"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface ProjectTabItem {
  key: "overview" | "tasks" | "contracts" | "planning" | "workers" | "github" | "docs-drafts" | "members";
  label: string;
  href: string;
  exact?: boolean;
}

export function isProjectTabActive(pathname: string, tab: ProjectTabItem): boolean {
  if (tab.exact) return pathname === tab.href;
  return pathname === tab.href || pathname.startsWith(`${tab.href}/`);
}

export function ProjectTabs({
  slug,
  canReadTasks,
  canReadWorkers,
  canAssign,
  canReadDocsDrafts = false,
}: {
  slug: string;
  canReadTasks: boolean;
  canReadWorkers: boolean;
  canAssign: boolean;
  canReadDocsDrafts?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const base = `/projects/${encodeURIComponent(slug)}`;

  const tabs: ProjectTabItem[] = [
    { key: "overview", label: "Tổng quan", href: base, exact: true },
    ...(canReadTasks ? [{ key: "tasks" as const, label: "Task", href: `${base}/tasks` }] : []),
    ...(canReadTasks ? [{ key: "contracts" as const, label: "Hợp đồng", href: `${base}/contracts` }] : []),
    { key: "planning", label: "Kế hoạch", href: `${base}/planning` },
    ...(canReadWorkers ? [{ key: "workers" as const, label: "Worker", href: `${base}/workers` }] : []),
    { key: "github", label: "GitHub", href: `${base}/github` },
    ...(canReadDocsDrafts
      ? [{ key: "docs-drafts" as const, label: "Tài liệu phát hành", href: `${base}/docs-drafts` }]
      : []),
    ...(canAssign ? [{ key: "members" as const, label: "Thành viên", href: `${base}/members` }] : []),
  ];

  return (
    <nav aria-label="Project tabs" className="tabs">
      {tabs.map((tab) => {
        const active = isProjectTabActive(pathname, tab);
        return (
          <Link
            key={tab.key}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={active ? "active-link" : undefined}
            data-testid={`project-tab-${tab.key}`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
