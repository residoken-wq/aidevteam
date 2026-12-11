"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";

export function CreateProjectForm() {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const description = String(data.get("description") ?? "");
    setBusy(true);
    setSuccess(null);
    const r = await sendJson("POST", "/api/projects", {
      slug: String(data.get("slug") ?? ""),
      name: String(data.get("name") ?? ""),
      ...(description ? { description } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    setSuccess("Đã tạo dự án.");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Tạo dự án" className="form-inline card">
      <label className="field">
        Mã (slug) <input name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,62}" title="2–63 ký tự: chữ thường, số và dấu -" placeholder="vd: control-center" aria-describedby={error ? errorId : undefined} />
      </label>
      <label className="field">
        Tên <input name="name" required maxLength={120} />
      </label>
      <label className="field">
        Mô tả <input name="description" maxLength={2000} />
      </label>
      <button type="submit" disabled={busy} className="btn-primary">
        {busy ? "Đang tạo..." : "Tạo dự án"}
      </button>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
    </form>
  );
}

export function ProjectRowActions({ slug, name }: { slug: string; name: string }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  async function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const r = await sendJson("PATCH", `/api/projects/${encodeURIComponent(slug)}`, { name: String(new FormData(e.currentTarget).get("name") ?? "") });
    if (!r.ok) return setError(r.error);
    setError(null);
    setEditing(false);
    router.refresh();
  }

  async function archive() {
    if (!window.confirm(`Lưu trữ dự án "${name}"?`)) return;
    const r = await sendJson("POST", `/api/projects/${encodeURIComponent(slug)}/archive`);
    if (!r.ok) return setError(r.error);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      {editing ? (
        <form onSubmit={rename} aria-label={`Đổi tên ${slug}`} className="form-inline-compact">
          <label className="cluster-sm">
            Tên dự án mới <input name="name" defaultValue={name} required maxLength={120} aria-describedby={error ? errorId : undefined} />
          </label>
          <button type="submit" className="btn-primary">Lưu</button>
          <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>
            Hủy
          </button>
        </form>
      ) : (
        <>
          <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>
            Đổi tên
          </button>
          <button type="button" className="btn-secondary" onClick={archive}>
            Lưu trữ
          </button>
        </>
      )}
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </span>
  );
}
