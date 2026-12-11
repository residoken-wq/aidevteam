import type { ReactNode } from "react";
import Link from "next/link";
import { IconInbox } from "./icons";

/**
 * Accessible horizontal scroll container for data tables (UX-01).
 * Works in both Server and Client Components.
 */
export function TableWrap({
  label,
  desktopOnly = false,
  children,
}: {
  label: string;
  desktopOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={desktopOnly ? "table-wrap table-desktop-only" : "table-wrap"}
      tabIndex={0}
      role="region"
      aria-label={label}
    >
      {children}
    </div>
  );
}

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

/**
 * Standard v2 page header with optional breadcrumbs, title, optional subtitle, and right-aligned actions.
 */
export function PageHeader({
  breadcrumbs,
  title,
  subtitle,
  actions,
}: {
  breadcrumbs?: BreadcrumbItem[];
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div className="page-header-main">
        {breadcrumbs && breadcrumbs.length > 0 ? (
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <ol className="breadcrumb-list">
              {breadcrumbs.map((item, idx) => (
                <li key={`${item.label}-${idx}`} className="breadcrumb-item">
                  {idx > 0 ? (
                    <span className="breadcrumb-sep" aria-hidden="true">
                      /
                    </span>
                  ) : null}
                  {item.href ? (
                    <Link href={item.href}>{item.label}</Link>
                  ) : (
                    <span aria-current="page">{item.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <h1>{title}</h1>
        {subtitle ? <p className="page-header-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </div>
  );
}

/**
 * Standard v2 empty state with icon, short title/message, and optional CTA.
 */
export function EmptyState({
  title,
  description,
  action,
  testId,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="empty-state" data-testid={testId}>
      <div className="empty-state-icon">
        <IconInbox size={28} />
      </div>
      <p className="empty-state-title">{title}</p>
      {description ? <p className="empty-state-desc">{description}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}

/**
 * Lightweight CSS-only loading skeleton preserving layout dimensions to prevent CLS.
 */
export function PageSkeleton({
  cards = 0,
  rows = 1,
}: {
  cards?: number;
  rows?: number;
}) {
  return (
    <div className="stack" role="status" aria-busy="true" aria-label="Đang tải nội dung">
      <span className="sr-only">Đang tải nội dung...</span>
      <div className="skeleton skeleton-line" />
      <div className="skeleton skeleton-title" />
      {cards > 0 ? (
        <div className="grid">
          {Array.from({ length: cards }).map((_, idx) => (
            <div key={idx} className="skeleton skeleton-card" />
          ))}
        </div>
      ) : null}
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="skeleton skeleton-table" />
      ))}
    </div>
  );
}
