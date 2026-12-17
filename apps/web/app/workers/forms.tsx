"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";

export function CreateWorkerForm({
  projects = [],
  fixedProjectSlug,
}: {
  projects?: string[];
  fixedProjectSlug?: string;
}) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSuccess(null);
    const form = e.currentTarget;
    const d = new FormData(form);
    const description = String(d.get("description") ?? "");
    const projectSlug = fixedProjectSlug ?? String(d.get("projectSlug") ?? "");
    const r = await sendJson("POST", "/api/workers", {
      slug: String(d.get("slug") ?? ""),
      name: String(d.get("name") ?? ""),
      type: d.get("type") === "remote_coding" ? "remote_coding" : "mock",
      workspacePath: String(d.get("workspacePath") ?? ""),
      ...(projectSlug ? { projectSlug } : {}),
      ...(description ? { description } : {}),
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    setSuccess("Đã tạo worker.");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Tạo worker" className="card stack">
      <div className="form-inline">
        <label className="field">
          Mã (slug) <input name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,62}" aria-describedby={error ? errorId : undefined} />
        </label>
        <label className="field">
          Tên <input name="name" required maxLength={120} />
        </label>
        <label className="field">
          Loại{" "}
          <select name="type" defaultValue="mock">
            <option value="mock">mock (giả lập)</option>
            <option value="remote_coding">remote_coding (agent code thật trên VPS runner, D-6)</option>
          </select>
        </label>
        <label className="field">
          Thư mục làm việc <input name="workspacePath" required maxLength={255} spellCheck={false} placeholder="/srv/workspaces/<tên>" />
        </label>
        <label className="field">
          Dự án{" "}
          {fixedProjectSlug ? (
            <>
              <input type="hidden" name="projectSlug" value={fixedProjectSlug} />
              <select
                value={fixedProjectSlug}
                disabled
                aria-label="Dự án"
                data-testid="worker-fixed-project"
              >
                <option value={fixedProjectSlug}>{fixedProjectSlug}</option>
              </select>
            </>
          ) : (
            <select name="projectSlug" defaultValue="">
              <option value="">(không gắn)</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </label>
        <label className="field">
          Mô tả <input name="description" maxLength={2000} />
        </label>
        <button type="submit" className="btn-primary">Tạo worker</button>
      </div>
      <p>
        <small className="muted">Đường dẫn tuyệt đối, tối thiểu 2 cấp, không trùng/lồng với worker đang hoạt động, không nằm trong thư mục hệ thống.</small>
      </p>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
    </form>
  );
}

export function WorkerRowActions({ slug, name, enabled }: { slug: string; name: string; enabled: boolean }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const r = await sendJson("PATCH", `/api/workers/${encodeURIComponent(slug)}`, { enabled: !enabled });
    if (!r.ok) return setError(r.error);
    setError(null);
    router.refresh();
  }

  async function archive() {
    if (!window.confirm(`Lưu trữ worker "${name}"? Thư mục làm việc sẽ được giải phóng.`)) return;
    const r = await sendJson("POST", `/api/workers/${encodeURIComponent(slug)}/archive`);
    if (!r.ok) return setError(r.error);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      <button type="button" className="btn-secondary" onClick={toggle} aria-describedby={error ? errorId : undefined}>
        {enabled ? "Tắt" : "Bật"}
      </button>
      <button type="button" className="btn-secondary" onClick={archive}>
        Lưu trữ
      </button>
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </span>
  );
}
