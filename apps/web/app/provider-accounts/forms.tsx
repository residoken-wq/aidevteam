"use client";

import { PROVIDERS } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";
import { SECRET_REF_HINT, validateSecretRefClient } from "../../lib/secret-ref-hint";

export function CreateProviderAccountForm() {
  const router = useRouter();
  const errorId = useId();
  const secretHintId = useId();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSuccess(null);
    const form = e.currentTarget;
    const d = new FormData(form);
    const secretRef = String(d.get("secretRef") ?? "");
    const refInput = form.elements.namedItem("secretRef");
    const clientWarning = validateSecretRefClient(secretRef);
    if (clientWarning) {
      if (refInput instanceof HTMLInputElement) refInput.value = "";
      setError(clientWarning);
      return;
    }
    const description = String(d.get("description") ?? "");
    const r = await sendJson("POST", "/api/provider-accounts", {
      slug: String(d.get("slug") ?? ""),
      name: String(d.get("name") ?? ""),
      provider: String(d.get("provider") ?? ""),
      secretRef,
      ...(description ? { description } : {}),
    });
    // Always clear the reference field: if a real secret was pasted by mistake it must not stay on screen.
    if (refInput instanceof HTMLInputElement) refInput.value = "";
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
        <div className="field">
          <label className="field">
            Tham chiếu secret{" "}
            <input
              name="secretRef"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder={SECRET_REF_HINT}
              size={36}
              aria-describedby={error ? `${secretHintId} ${errorId}` : secretHintId}
            />
          </label>
          <p id={secretHintId} className="field-hint">
            Đây chỉ là <strong>tên/đường dẫn</strong> tới secret trên server, Control Center <strong>không</strong> lưu giá trị secret. Không dán API key vào đây; định dạng hợp lệ: <code>{SECRET_REF_HINT}</code> (tên biến chỉ gồm chữ in hoa, số, <code>_</code>; tên file gồm chữ thường, số, <code>.</code>, <code>_</code>, <code>-</code>).
          </p>
        </div>
        <label className="field">
          Mô tả <input name="description" maxLength={2000} />
        </label>
        <button type="submit" className="btn-primary">Tạo tài khoản</button>
      </div>
      {error ? <p id={errorId} role="alert" className="alert-error">{error}</p> : null}
      {success ? <p role="status" className="alert-success">{success}</p> : null}
    </form>
  );
}

export function ProviderAccountRowActions({ slug, name }: { slug: string; name: string }) {
  const router = useRouter();
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  async function rotate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem("secretRef") as HTMLInputElement;
    const clientWarning = validateSecretRefClient(input.value);
    if (clientWarning) {
      input.value = "";
      setError(clientWarning);
      return;
    }
    const r = await sendJson("PATCH", `/api/provider-accounts/${encodeURIComponent(slug)}`, { secretRef: input.value });
    input.value = "";
    if (!r.ok) return setError(r.error);
    setError(null);
    setRotating(false);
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
      {rotating ? (
        <form onSubmit={rotate} aria-label={`Đổi tham chiếu ${slug}`} className="form-inline-compact">
          <label className="cluster-sm">
            Tham chiếu secret mới <input name="secretRef" required autoComplete="off" spellCheck={false} placeholder={SECRET_REF_HINT} aria-describedby={error ? errorId : undefined} />
          </label>
          <button type="submit" className="btn-primary">Lưu</button>
          <button type="button" className="btn-secondary" onClick={() => setRotating(false)}>
            Hủy
          </button>
        </form>
      ) : (
        <>
          <button type="button" className="btn-secondary" onClick={() => setRotating(true)}>
            Đổi tham chiếu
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
