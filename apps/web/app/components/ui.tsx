import type { ReactNode } from "react";

/**
 * Accessible horizontal scroll container for data tables (UX-01).
 * Works in both Server and Client Components.
 */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={label}>
      {children}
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
