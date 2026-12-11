"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { roleLabel } from "../../lib/roles";
import { sendJson } from "../../lib/api-errors";

export function AssignRoleForm() {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSuccess(null);
    const form = e.currentTarget;
    const d = new FormData(form);
    const githubUserId = Number(d.get("githubUserId"));
    const role = String(d.get("role") ?? "");

    const r = await sendJson("POST", "/api/org/members/roles", {
      githubUserId,
      role,
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    setSuccess("Đã gán vai trò.");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Gán vai trò" className="form-inline card">
      <label className="field">
        GitHub ID <input name="githubUserId" type="number" required min="1" step="1" aria-describedby={error ? errorId : undefined} />
      </label>
      <label className="field">
        Vai trò{" "}
        <select name="role" required defaultValue="viewer">
          <option value="viewer">Chỉ xem (viewer)</option>
          <option value="maintainer">Vận hành (maintainer)</option>
          <option value="org_admin">Quản trị tổ chức (org_admin)</option>
          <option value="project_member">Thành viên dự án (project_member)</option>
        </select>
      </label>
      <button type="submit" className="btn-primary">Gán vai trò</button>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
    </form>
  );
}

export function MemberRowActions({ githubUserId, roles }: { githubUserId: number; roles: string[] }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  async function revoke(role: string) {
    const r = await sendJson("DELETE", "/api/org/members/roles", {
      githubUserId,
      role,
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      {roles.map((r) => (
        <button
          key={r}
          type="button"
          data-testid={`revoke-${githubUserId}-${r}`}
          onClick={() => revoke(r)}
          className="btn-secondary"
          aria-describedby={error ? errorId : undefined}
        >
          Gỡ {roleLabel(r)}
        </button>
      ))}
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </span>
  );
}
