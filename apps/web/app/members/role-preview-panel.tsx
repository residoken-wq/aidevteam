import type { RolePreview } from "../../lib/role-preview";

/** Read-only list of what a set of roles may do. No headings or aria-labels: it renders inside a form and in table rows. */
export function RolePreviewPanel({ preview, showDenied = true }: { preview: RolePreview; showDenied?: boolean }) {
  return (
    <div className="stack-sm text-sm">
      {preview.elevatedNote ? <p className="banner-warning">{preview.elevatedNote}</p> : null}
      {preview.scopeNote ? <p className="banner-info">{preview.scopeNote}</p> : null}
      <div className="grid">
        {preview.allowed.map((g) => (
          <div key={g.area}>
            <strong>{g.area}</strong>
            <ul>
              {g.labels.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {showDenied ? (
        <div>
          <strong>Không được</strong>
          <ul>
            {preview.denied.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
