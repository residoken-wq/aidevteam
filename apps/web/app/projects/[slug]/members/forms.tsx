"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

export function AssignProjectMemberForm({ slug }: { slug: string }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const githubUserId = Number(d.get("githubUserId"));
    const access = String(d.get("access") ?? "read");

    setBusy(true);
    const r = await sendJson("POST", `/api/projects/${encodeURIComponent(slug)}/members`, {
      githubUserId,
      access,
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Giao dự án cho thành viên" className="form-inline card">
      <label className="field">
        GitHub ID <input name="githubUserId" type="number" required min="1" step="1" aria-describedby={error ? errorId : undefined} />
      </label>
      <label className="field">
        Quyền truy cập{" "}
        <select name="access" required defaultValue="read">
          <option value="read">Chỉ xem (read)</option>
          <option value="write">Chỉnh sửa / Dispatch (write)</option>
        </select>
      </label>
      <button type="submit" disabled={busy} className="btn-primary">
        Giao dự án
      </button>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
    </form>
  );
}

export function ProjectMemberRowActions({ slug, githubUserId }: { slug: string; githubUserId: number }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  async function unassign() {
    if (!window.confirm(`Gỡ thành viên ${githubUserId} khỏi dự án?`)) return;
    const r = await sendJson("DELETE", `/api/projects/${encodeURIComponent(slug)}/members`, {
      githubUserId,
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      <button
        type="button"
        data-testid={`unassign-${githubUserId}`}
        onClick={unassign}
        className="btn-secondary"
        aria-describedby={error ? errorId : undefined}
      >
        Gỡ khỏi dự án
      </button>
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </span>
  );
}
