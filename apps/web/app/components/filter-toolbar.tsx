"use client";

import { useId, useState, type ReactNode } from "react";
import { IconChevronDown, IconFilter } from "./icons";

/**
 * Responsive filter toolbar:
 * - Desktop (>= 768px): always expanded inline.
 * - Mobile (< 768px): collapses behind a "Bộ lọc" toggle button (>= 44px touch target).
 */
export function FilterToolbar({
  children,
  label = "Bộ lọc",
  activeCount = 0,
  defaultOpen = false,
  testId,
}: {
  children?: ReactNode;
  label?: string;
  activeCount?: number;
  defaultOpen?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();

  return (
    <div className="filter-toolbar" data-testid={testId}>
      <button
        type="button"
        className="btn btn-secondary filter-toolbar-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((prev) => !prev)}
        data-testid={testId ? `${testId}-toggle` : "filter-toolbar-toggle"}
      >
        <span className="cluster-sm">
          <IconFilter size={16} />
          <span>{label}</span>
          {activeCount > 0 ? (
            <span className="badge badge-info tabular-nums">{activeCount}</span>
          ) : null}
        </span>
        <IconChevronDown size={16} className={open ? "filter-chevron-open" : undefined} />
      </button>

      <div id={panelId} className={`filter-toolbar-panel${open ? " is-open" : ""}`}>
        {children}
      </div>
    </div>
  );
}
