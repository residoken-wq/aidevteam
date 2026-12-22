"use client";

import { PROVIDERS } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";

export function CreateProviderAccountForm() {
  const router = useRouter();
  const errorId = useId();
  const hintId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSuccess(null);
    const form = e.currentTarget;
    const d = new FormData(form);
    const description = String(d.get("description") ?? "");
    const r = await sendJson("POST", "/api/provider-accounts", {
      slug: String(d.get("slug") ?? ""),
      name: String(d.get("name") ?? ""),
      provider: String(d.get("provider") ?? ""),
      ...(description ? { description } : {}),
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    setSuccess("Đã tạo tài khoản provider.");
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Tạo tài khoản provider" className="card stack">
      <div className="form-inline">
        <label className="field">
          Mã (slug) <input name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,62}" aria-describedby={error ? errorId : undefined} />
        </label>
        <label className="field">
          Tên <input name="name" required maxLength={120} />
        </label>
        <label className="field">
          Provider{" "}
          <select name="provider" required defaultValue="anthropic">
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Mô tả <input name="description" maxLength={2000} aria-describedby={hintId} />
        </label>
        <button type="submit" className="btn-primary">Tạo tài khoản</button>
      </div>
      <p id={hintId} className="field-hint">
        Tài khoản mới có trạng thái secret <strong>Chưa có</strong>. Platform Operator đặt bằng admin CLI.
      </p>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
    </form>
  );
}

export function ProviderAccountRowActions({
  slug,
  name,
  description = null,
}: {
  slug: string;
  name: string;
  description?: string | null;
}) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  async function saveEdit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const nextName = String(d.get("name") ?? "").trim();
    const nextDescriptionRaw = String(d.get("description") ?? "");
    const r = await sendJson("PATCH", `/api/provider-accounts/${encodeURIComponent(slug)}`, {
      name: nextName,
      description: nextDescriptionRaw.trim() === "" ? null : nextDescriptionRaw,
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    setEditing(false);
    router.refresh();
  }

  async function archive() {
    if (!window.confirm(`Lưu trữ tài khoản provider "${name}"?`)) return;
    const r = await sendJson("POST", `/api/provider-accounts/${encodeURIComponent(slug)}/archive`);
    if (!r.ok) return setError(r.error);
    router.refresh();
  }

  return (
    <span className="cluster-sm">
      {editing ? (
        <form onSubmit={saveEdit} aria-label={`Sửa tài khoản ${slug}`} className="form-inline-compact">
          <label className="cluster-sm">
            Tên <input name="name" required maxLength={120} defaultValue={name} aria-describedby={error ? errorId : undefined} />
          </label>
          <label className="cluster-sm">
            Mô tả <input name="description" maxLength={2000} defaultValue={description ?? ""} />
          </label>
          <button type="submit" className="btn-primary">Lưu</button>
          <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>
            Hủy
          </button>
        </form>
      ) : (
        <>
          <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>
            Sửa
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

export function ChangeLicenseForm({ slug, currentStatus }: { slug: string; currentStatus: string }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);

  async function onChangeLicense(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const r = await sendJson("POST", `/api/provider-accounts/${encodeURIComponent(slug)}/license`, {
      licenseStatus: String(d.get("licenseStatus") ?? ""),
    });
    if (!r.ok) return setError(r.error);
    setError(null);
    router.refresh();
  }

  return (
    <form onSubmit={onChangeLicense} aria-label={`Đổi giấy phép ${slug}`} className="form-inline-compact">
      <select name="licenseStatus" aria-label={`Giấy phép ${slug}`} defaultValue={currentStatus} aria-describedby={error ? errorId : undefined}>
        <option value="approved">Đã duyệt</option>
        <option value="unverified">Chưa xác minh</option>
        <option value="prohibited">Cấm</option>
      </select>
      <button type="submit" className="btn-secondary">Đổi giấy phép</button>
      {error ? <span id={errorId} role="alert" className="alert-error"> {error}</span> : null}
    </form>
  );
}
