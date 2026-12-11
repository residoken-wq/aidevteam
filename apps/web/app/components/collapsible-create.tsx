"use client";

import { useId, useState, type ReactNode } from "react";
import { PageHeader, type BreadcrumbItem } from "./ui";

export interface PageHeaderWithCreateProps {
  breadcrumbs?: BreadcrumbItem[];
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  createForm?: ReactNode;
  defaultOpen?: boolean;
  openLabel?: string;
  closeLabel?: string;
  children?: ReactNode;
}

/**
 * Unified PageHeader with optional collapsible create-form drawer/panel.
 * Defaults to open so existing E2E flows that fill create forms directly continue to work.
 */
export function PageWithCreate({
  breadcrumbs,
  title,
  subtitle,
  actions,
  createForm,
  defaultOpen = true,
  openLabel = "Mở biểu mẫu",
  closeLabel = "Ẩn biểu mẫu",
  children,
}: PageHeaderWithCreateProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={breadcrumbs}
        title={title}
        subtitle={subtitle}
        actions={
          <>
            {createForm ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpen((prev) => !prev)}
                data-testid="toggle-create-panel"
              >
                {open ? closeLabel : openLabel}
              </button>
            ) : null}
            {actions}
          </>
        }
      />
      {createForm && open ? (
        <section id={panelId} className="card collapsible-create-panel">
          {createForm}
        </section>
      ) : null}
      {children}
    </div>
  );
}
