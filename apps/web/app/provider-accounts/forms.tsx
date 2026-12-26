"use client";

import {
  PROVIDERS,
  type ProviderAccount,
  type ProviderAccountSecretClearResponse,
  type ProviderAccountSecretSetResponse,
  type ProviderUsageMode,
  type SecretRefStatus,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";
import { ConfirmDialog } from "../../lib/confirm-dialog";
import { performStepUp, type StepUpResult } from "../../lib/passkeys";

export interface SecretActionDeps {
  performStepUpFn?: () => Promise<StepUpResult>;
  sendJsonFn?: typeof sendJson;
}

/**
 * Submit a write-only provider API key after WebAuthn passkey step-up.
 * Always clears the key state via `clearInput()` immediately upon submission,
 * whether step-up or the API request succeeds or fails.
 */
export async function submitProviderSecret(params: {
  slug: string;
  apiKey: string;
  clearInput: () => void;
  deps?: SecretActionDeps;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const value = params.apiKey;
  params.clearInput();
  if (!value) {
    return { ok: false, error: "Vui lòng nhập API key." };
  }
  const stepUp = params.deps?.performStepUpFn ?? performStepUp;
  const step = await stepUp();
  if (!step.ok) {
    return { ok: false, error: step.error };
  }
  const send = params.deps?.sendJsonFn ?? sendJson;
  const res = await send<ProviderAccountSecretSetResponse>(
    "PUT",
    `/api/provider-accounts/${encodeURIComponent(params.slug)}/secret`,
    { apiKey: value },
  );
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return { ok: true };
}

/**
 * Clear a provider API key after user confirmation and WebAuthn passkey step-up.
 */
export async function deleteProviderSecretAction(params: {
  slug: string;
  deps?: SecretActionDeps;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const stepUp = params.deps?.performStepUpFn ?? performStepUp;
  const step = await stepUp();
  if (!step.ok) {
    return { ok: false, error: step.error };
  }
  const send = params.deps?.sendJsonFn ?? sendJson;
  const res = await send<ProviderAccountSecretClearResponse>(
    "DELETE",
    `/api/provider-accounts/${encodeURIComponent(params.slug)}/secret`,
  );
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return { ok: true };
}

/**
 * Switch a provider account's usageMode (api | assisted) after user confirmation and WebAuthn passkey step-up (GEM-5).
 */
export async function changeProviderUsageModeAction(params: {
  slug: string;
  usageMode: ProviderUsageMode;
  deps?: SecretActionDeps;
}): Promise<{ ok: true; data: ProviderAccount } | { ok: false; error: string }> {
  const stepUp = params.deps?.performStepUpFn ?? performStepUp;
  const step = await stepUp();
  if (!step.ok) {
    return { ok: false, error: step.error };
  }
  const send = params.deps?.sendJsonFn ?? sendJson;
  const res = await send<ProviderAccount>(
    "PUT",
    `/api/provider-accounts/${encodeURIComponent(params.slug)}/usage-mode`,
    { usageMode: params.usageMode },
  );
  if (!res.ok) {
    return { ok: false, error: res.error };
  }
  return { ok: true, data: res.data };
}

export function CreateProviderAccountForm({ canChangeUsageMode = false }: { canChangeUsageMode?: boolean }) {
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
        Tài khoản Anthropic mới mặc định ở chế độ API; các provider khác (gồm Google) mặc định ở chế độ Hỗ trợ. Với
        tài khoản chế độ API (Anthropic hoặc Google), sau khi duyệt giấy phép, <code>org_admin</code> tự đặt API key
        trên UI (cần passkey — thiết lập tại mục Bảo mật tài khoản trong Hồ sơ).{" "}
        {canChangeUsageMode
          ? "org_admin có thể đổi chế độ trực tiếp trên danh sách (cần passkey)."
          : "Đổi chế độ: liên hệ org_admin hoặc Platform Operator."}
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

export function ProviderSecretActions({
  slug,
  provider,
  secretRefStatus,
  defaultFormOpen = false,
}: {
  slug: string;
  provider?: ProviderAccount["provider"];
  secretRefStatus: SecretRefStatus;
  defaultFormOpen?: boolean;
}) {
  const providerLabel = provider === "google" ? "Google (Gemini)" : provider === "anthropic" ? "Anthropic" : "provider";
  const router = useRouter();
  const errorId = useId();
  const inputId = useId();
  const [formOpen, setFormOpen] = useState(defaultFormOpen);
  const [apiKey, setApiKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isConfigured = secretRefStatus === "configured";

  async function onSubmitSecret(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const result = await submitProviderSecret({
        slug,
        apiKey,
        clearInput: () => setApiKey(""),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setFormOpen(false);
      setNotice(isConfigured ? "Đã thay API key." : "Đã đặt API key.");
      router.refresh();
    } finally {
      setApiKey("");
      setSubmitting(false);
    }
  }

  async function onConfirmDelete() {
    if (deleting) return;
    setError(null);
    setNotice(null);
    setDeleting(true);
    try {
      const result = await deleteProviderSecretAction({ slug });
      if (!result.ok) {
        setError(result.error);
        setConfirmDeleteOpen(false);
        return;
      }
      setConfirmDeleteOpen(false);
      setFormOpen(false);
      setNotice("Đã xoá API key.");
      router.refresh();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="stack-xs" data-testid={`secret-actions-${slug}`}>
      <div className="cluster-sm">
        <button
          type="button"
          className="btn-secondary btn-sm"
          data-testid={isConfigured ? `rotate-secret-${slug}` : `set-secret-${slug}`}
          onClick={() => {
            setError(null);
            setNotice(null);
            setApiKey("");
            setFormOpen((prev) => !prev);
          }}
        >
          {isConfigured ? "Thay key" : "Đặt key"}
        </button>
        {isConfigured ? (
          <button
            type="button"
            className="btn-danger btn-sm"
            data-testid={`delete-secret-${slug}`}
            onClick={() => {
              setError(null);
              setNotice(null);
              setConfirmDeleteOpen(true);
            }}
          >
            Xoá key
          </button>
        ) : null}
      </div>

      {formOpen ? (
        <form
          onSubmit={onSubmitSecret}
          aria-label={`${isConfigured ? "Thay" : "Đặt"} API key cho ${slug}`}
          className="form-inline-compact"
        >
          <label htmlFor={inputId} className="sr-only">
            API key {providerLabel}
          </label>
          <input
            id={inputId}
            name="apiKey"
            type="password"
            autoComplete="off"
            required
            minLength={16}
            maxLength={512}
            placeholder={`Nhập API key ${providerLabel}...`}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            disabled={submitting}
            aria-describedby={error ? errorId : undefined}
          />
          <button type="submit" className="btn-primary btn-sm" disabled={submitting}>
            {submitting ? "Đang xác thực..." : isConfigured ? "Lưu key mới" : "Lưu key"}
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={submitting}
            onClick={() => {
              setApiKey("");
              setFormOpen(false);
            }}
          >
            Hủy
          </button>
        </form>
      ) : null}

      {error ? (
        <span id={errorId} role="alert" className="alert-error">
          {error}
        </span>
      ) : null}
      {notice ? (
        <span role="status" className="alert-success">
          {notice}
        </span>
      ) : null}

      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Xoá API key?"
        message={`Sau khi xoá, tài khoản provider "${slug}" sẽ không còn API key được mã hoá. Cần xác thực lại bằng passkey để hoàn tất.`}
        confirmLabel="Xoá key"
        cancelLabel="Không"
        loading={deleting}
        onConfirm={onConfirmDelete}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}

export function ProviderUsageModeActions({
  slug,
  currentMode,
  defaultConfirmOpen = false,
}: {
  slug: string;
  currentMode: ProviderUsageMode;
  defaultConfirmOpen?: boolean;
}) {
  const router = useRouter();
  const errorId = useId();
  const [confirmOpen, setConfirmOpen] = useState(defaultConfirmOpen);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const nextMode: ProviderUsageMode = currentMode === "api" ? "assisted" : "api";
  const nextLabel = nextMode === "api" ? "API" : "Hỗ trợ";
  const message =
    nextMode === "api"
      ? `Chuyển tài khoản "${slug}" sang chế độ API: nền tảng gọi provider bằng key và tính vào ngân sách. Cần xác thực lại bằng passkey để hoàn tất.`
      : `Chuyển tài khoản "${slug}" từ API (nền tảng gọi provider bằng key và tính vào ngân sách) sang chế độ Hỗ trợ (người dùng tự chạy, không gọi bằng key và không tính thêm vào ngân sách). Cần xác thực lại bằng passkey để hoàn tất.`;

  async function onConfirmChange() {
    if (submitting) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const result = await changeProviderUsageModeAction({
        slug,
        usageMode: nextMode,
      });
      if (!result.ok) {
        setError(result.error);
        setConfirmOpen(false);
        return;
      }
      setConfirmOpen(false);
      setNotice(`Đã đổi chế độ sang ${nextLabel}.`);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <span className="stack-xs" data-testid={`usage-mode-actions-${slug}`}>
      <button
        type="button"
        className="btn-secondary btn-sm"
        data-testid={`change-usage-mode-${slug}`}
        onClick={() => {
          setError(null);
          setNotice(null);
          setConfirmOpen(true);
        }}
      >
        Đổi chế độ
      </button>
      {error ? (
        <span id={errorId} role="alert" className="alert-error">
          {error}
        </span>
      ) : null}
      {notice ? (
        <span role="status" className="alert-success">
          {notice}
        </span>
      ) : null}
      <ConfirmDialog
        open={confirmOpen}
        title={`Đổi chế độ sang ${nextLabel}?`}
        message={message}
        confirmLabel="Đổi chế độ"
        cancelLabel="Không"
        loading={submitting}
        onConfirm={onConfirmChange}
        onCancel={() => setConfirmOpen(false)}
      />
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
