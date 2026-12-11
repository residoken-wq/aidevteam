import type { ReactNode } from "react";

export interface MobileCardField {
  label: string;
  value: ReactNode;
}

export interface MobileCardItem {
  key: string;
  testId?: string;
  title: ReactNode;
  badge?: ReactNode;
  fields: MobileCardField[];
  details?: MobileCardField[];
  actions?: ReactNode;
}

/**
 * Mobile card-list representation of data tables (< 768px).
 * Each row becomes a compact card with title, 2-3 primary fields, status badge,
 * primary actions, and secondary fields tucked inside a native <details> toggle.
 */
export function MobileCardList({
  items,
  ariaLabel,
  testId,
}: {
  items: readonly MobileCardItem[];
  ariaLabel: string;
  testId?: string;
}) {
  if (items.length === 0) return null;

  return (
    <ul className="mobile-card-list" aria-label={ariaLabel} data-testid={testId}>
      {items.map((item) => (
        <li key={item.key} className="mobile-card" data-testid={item.testId}>
          <div className="mobile-card-header">
            <div className="mobile-card-title">{item.title}</div>
            {item.badge ? <div className="mobile-card-badge">{item.badge}</div> : null}
          </div>

          {item.fields.length > 0 ? (
            <dl className="mobile-card-fields">
              {item.fields.map((field) => (
                <div key={field.label} className="mobile-card-field">
                  <dt>{field.label}</dt>
                  <dd>{field.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {item.details && item.details.length > 0 ? (
            <details className="mobile-card-details">
              <summary className="mobile-card-details-summary">Chi tiết</summary>
              <dl className="mobile-card-fields mobile-card-fields-secondary">
                {item.details.map((field) => (
                  <div key={field.label} className="mobile-card-field">
                    <dt>{field.label}</dt>
                    <dd>{field.value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : null}

          {item.actions ? <div className="mobile-card-actions">{item.actions}</div> : null}
        </li>
      ))}
    </ul>
  );
}
