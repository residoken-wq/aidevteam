"use client";

import {
  SENTRY_DEFAULT_API_BASE_URL,
  type SupportEnvironment,
  type SupportProduct,
  type SupportProductConnectorConfig,
  type SupportProductEnvironment,
  type SupportProductRelease,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../lib/api-errors";
import { ConfirmDialog } from "../../lib/confirm-dialog";

/**
 * Write forms for Support Product / Environment / Release config (P8-UI-02).
 * Rendered only for callers with support_product:write; the api still enforces RBAC and validation.
 * Secret references are write-only here: inputs are never prefilled with the stored value.
 */

const SECRET_REF_HINT =
  "Chỉ nhập tham chiếu dạng env:AIDEV_SECRET_SUPPORT_… hoặc file:/run/secrets/support-…, không nhập secret.";

function base(slug: string): string {
  return `/api/projects/${encodeURIComponent(slug)}/support-product`;
}

function parseOrigins(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function FormFeedback({
  errorId,
  error,
  success,
  testIdPrefix,
}: {
  errorId: string;
  error: string | null;
  success: string | null;
  testIdPrefix: string;
}) {
  return (
    <>
      {error ? (
        <p id={errorId} role="alert" className="alert-error" data-testid={`${testIdPrefix}-error`}>
          {error}
        </p>
      ) : null}
      {success ? (
        <p role="status" className="alert-success" data-testid={`${testIdPrefix}-success`}>
          {success}
        </p>
      ) : null}
    </>
  );
}

export function CreateSupportProductForm({ projectSlug }: { projectSlug: string }) {
  const router = useRouter();
  const errorId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    setSubmitting(true);
    setError(null);
    const r = await sendJson<SupportProduct>("POST", base(projectSlug), {
      product_slug: String(d.get("product_slug") ?? "").trim(),
      display_name: String(d.get("display_name") ?? "").trim(),
    });
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Tạo sản phẩm hỗ trợ"
      className="card stack"
      data-testid="support-product-create-form"
    >
      <h2>Tạo sản phẩm hỗ trợ</h2>
      <div className="form-inline">
        <label className="field">
          Mã sản phẩm (product_slug){" "}
          <input
            type="text"
            name="product_slug"
            required
            maxLength={63}
            pattern="[a-z0-9][a-z0-9\-]{1,62}"
            defaultValue={projectSlug}
            spellCheck={false}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        <label className="field">
          Tên hiển thị{" "}
          <input type="text" name="display_name" required maxLength={120} placeholder="vd: Hỗ trợ khách hàng" />
        </label>
      </div>
      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting}
          data-testid="support-product-create-submit"
        >
          {submitting ? "Đang tạo..." : "Tạo sản phẩm hỗ trợ"}
        </button>
      </div>
      <FormFeedback errorId={errorId} error={error} success={null} testIdPrefix="support-product-create" />
    </form>
  );
}

export function EditSupportProductForm({ product }: { product: SupportProduct }) {
  const router = useRouter();
  const errorId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson<SupportProduct>("PATCH", base(product.project_slug), {
      display_name: String(d.get("display_name") ?? "").trim(),
      status: String(d.get("status") ?? product.status),
    });
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setSuccess("Đã lưu thông tin sản phẩm hỗ trợ.");
    router.refresh();
  }

  async function onArchive() {
    setArchiving(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson("DELETE", base(product.project_slug));
    setArchiving(false);
    setConfirmArchive(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Sửa sản phẩm hỗ trợ"
      className="card stack"
      data-testid="support-product-edit-form"
    >
      <h3>Sửa thông tin sản phẩm</h3>
      <div className="form-inline">
        <label className="field">
          Tên hiển thị{" "}
          <input
            type="text"
            name="display_name"
            required
            maxLength={120}
            defaultValue={product.display_name}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        <label className="field">
          Trạng thái{" "}
          <select name="status" defaultValue={product.status === "disabled" ? "disabled" : "active"}>
            <option value="active">Đang bật (active)</option>
            <option value="disabled">Đã tắt (disabled)</option>
          </select>
        </label>
      </div>
      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting}
          data-testid="support-product-edit-submit"
        >
          {submitting ? "Đang lưu..." : "Lưu"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setError(null);
            setConfirmArchive(true);
          }}
          data-testid="support-product-archive"
        >
          Lưu trữ sản phẩm
        </button>
      </div>
      <FormFeedback errorId={errorId} error={error} success={success} testIdPrefix="support-product-edit" />
      <ConfirmDialog
        open={confirmArchive}
        title="Xác nhận lưu trữ sản phẩm hỗ trợ"
        message={`Lưu trữ sản phẩm "${product.product_slug}"? Sau khi lưu trữ không thể sửa sản phẩm, môi trường hay đăng ký release nữa.`}
        confirmLabel="Xác nhận lưu trữ"
        cancelLabel="Không"
        loading={archiving}
        onConfirm={onArchive}
        onCancel={() => setConfirmArchive(false)}
      />
    </form>
  );
}

export function CreateSupportEnvironmentForm({
  projectSlug,
  availableEnvironments,
}: {
  projectSlug: string;
  availableEnvironments: readonly SupportEnvironment[];
}) {
  const router = useRouter();
  const errorId = useId();
  const hintId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (availableEnvironments.length === 0) return null;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson<SupportProductEnvironment>("POST", `${base(projectSlug)}/environments`, {
      environment: String(d.get("environment") ?? ""),
      allowed_origins: parseOrigins(String(d.get("allowed_origins") ?? "")),
      identity_verification_secret_ref: String(d.get("identity_verification_secret_ref") ?? "").trim(),
    });
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    form.reset();
    setSuccess(`Đã thêm môi trường ${r.data.environment}.`);
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Thêm môi trường hỗ trợ"
      className="card stack"
      data-testid="support-env-create-form"
    >
      <h3>Thêm môi trường</h3>
      <div className="form-inline">
        <label className="field">
          Environment{" "}
          <select name="environment" required defaultValue={availableEnvironments[0]}>
            {availableEnvironments.map((env) => (
              <option key={env} value={env}>
                {env}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Tham chiếu secret xác thực danh tính{" "}
          <input
            type="text"
            name="identity_verification_secret_ref"
            required
            maxLength={128}
            autoComplete="off"
            spellCheck={false}
            placeholder="env:AIDEV_SECRET_SUPPORT_…"
            aria-describedby={hintId}
          />
        </label>
      </div>
      <p id={hintId} className="muted">
        {SECRET_REF_HINT}
      </p>
      <label className="field">
        Allowed origins (mỗi dòng một origin){" "}
        <textarea
          name="allowed_origins"
          required
          rows={3}
          spellCheck={false}
          placeholder="https://app.example.com"
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      <div className="cluster">
        <button type="submit" className="btn-primary" disabled={submitting} data-testid="support-env-create-submit">
          {submitting ? "Đang thêm..." : "Thêm môi trường"}
        </button>
      </div>
      <FormFeedback errorId={errorId} error={error} success={success} testIdPrefix="support-env-create" />
    </form>
  );
}

export function EditSupportEnvironmentForm({
  projectSlug,
  environment,
}: {
  projectSlug: string;
  environment: SupportProductEnvironment;
}) {
  const router = useRouter();
  const errorId = useId();
  const hintId = useId();
  const env = environment.environment;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const secretRef = String(d.get("identity_verification_secret_ref") ?? "").trim();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson<SupportProductEnvironment>(
      "PATCH",
      `${base(projectSlug)}/environments/${encodeURIComponent(env)}`,
      {
        allowed_origins: parseOrigins(String(d.get("allowed_origins") ?? "")),
        ...(secretRef ? { identity_verification_secret_ref: secretRef } : {}),
      },
    );
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    const secretInput = form.elements.namedItem("identity_verification_secret_ref");
    if (secretInput instanceof HTMLInputElement) secretInput.value = "";
    setSuccess(`Đã lưu môi trường ${env}.`);
    router.refresh();
  }

  async function onDelete() {
    setDeleting(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson("DELETE", `${base(projectSlug)}/environments/${encodeURIComponent(env)}`);
    setDeleting(false);
    setConfirmDelete(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label={`Sửa môi trường ${env}`}
      className="card stack"
      data-testid={`support-env-edit-form-${env}`}
    >
      <h4>Sửa môi trường {env}</h4>
      <label className="field">
        Allowed origins (mỗi dòng một origin){" "}
        <textarea
          name="allowed_origins"
          required
          rows={3}
          spellCheck={false}
          defaultValue={environment.allowed_origins.join("\n")}
          aria-describedby={error ? errorId : undefined}
        />
      </label>
      <label className="field">
        Tham chiếu secret mới (để trống nếu giữ nguyên){" "}
        <input
          type="text"
          name="identity_verification_secret_ref"
          maxLength={128}
          autoComplete="off"
          spellCheck={false}
          placeholder="env:AIDEV_SECRET_SUPPORT_…"
          aria-describedby={hintId}
        />
      </label>
      <p id={hintId} className="muted">
        {SECRET_REF_HINT}
      </p>
      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting}
          data-testid={`support-env-edit-submit-${env}`}
        >
          {submitting ? "Đang lưu..." : "Lưu môi trường"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setError(null);
            setConfirmDelete(true);
          }}
          data-testid={`support-env-delete-${env}`}
        >
          Xoá môi trường
        </button>
      </div>
      <FormFeedback errorId={errorId} error={error} success={success} testIdPrefix={`support-env-edit-${env}`} />
      <ConfirmDialog
        open={confirmDelete}
        title={`Xác nhận xoá môi trường ${env}`}
        message={`Xoá môi trường "${env}"? Publishable key của môi trường này sẽ ngừng hoạt động. Không xoá được nếu môi trường đã có release hoặc hội thoại.`}
        confirmLabel="Xác nhận xoá"
        cancelLabel="Không"
        loading={deleting}
        onConfirm={onDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </form>
  );
}

export function RegisterSupportReleaseForm({
  projectSlug,
  environment,
}: {
  projectSlug: string;
  environment: SupportEnvironment;
}) {
  const router = useRouter();
  const errorId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const deployedLocal = String(d.get("deployed_at") ?? "");
    const deployedDate = new Date(deployedLocal);
    if (!deployedLocal || Number.isNaN(deployedDate.getTime())) {
      setError("Thời điểm deploy không hợp lệ.");
      return;
    }
    const digest = String(d.get("release_manifest_digest") ?? "").trim();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    const r = await sendJson<SupportProductRelease>(
      "POST",
      `${base(projectSlug)}/environments/${encodeURIComponent(environment)}/releases`,
      {
        release_version: String(d.get("release_version") ?? "").trim(),
        target_sha: String(d.get("target_sha") ?? "").trim(),
        ...(digest ? { release_manifest_digest: digest } : {}),
        deployed_at: deployedDate.toISOString(),
      },
    );
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    form.reset();
    setSuccess(`Đã đăng ký release ${r.data.release_version} cho môi trường ${environment}.`);
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label={`Đăng ký release môi trường ${environment}`}
      className="card stack"
      data-testid={`support-release-create-form-${environment}`}
    >
      <h4>Đăng ký release cho {environment}</h4>
      <div className="form-inline">
        <label className="field">
          Phiên bản (semver){" "}
          <input
            type="text"
            name="release_version"
            required
            maxLength={64}
            spellCheck={false}
            placeholder="vd: 1.0.0"
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        <label className="field">
          Commit SHA (40 ký tự hex){" "}
          <input
            type="text"
            name="target_sha"
            required
            minLength={40}
            maxLength={40}
            pattern="[0-9a-f]{40}"
            spellCheck={false}
          />
        </label>
        <label className="field">
          Release manifest digest (tuỳ chọn){" "}
          <input
            type="text"
            name="release_manifest_digest"
            maxLength={71}
            pattern="sha256:[0-9a-f]{64}"
            spellCheck={false}
            placeholder="sha256:…"
          />
        </label>
        <label className="field">
          Thời điểm deploy (giờ máy bạn){" "}
          <input type="datetime-local" name="deployed_at" required />
        </label>
      </div>
      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting}
          data-testid={`support-release-create-submit-${environment}`}
        >
          {submitting ? "Đang đăng ký..." : "Đăng ký release"}
        </button>
      </div>
      <FormFeedback
        errorId={errorId}
        error={error}
        success={success}
        testIdPrefix={`support-release-create-${environment}`}
      />
    </form>
  );
}

export interface SentryConnectorConfigFormPayload {
  enabled: boolean;
  api_base_url: string;
  provider_org_slug: string;
  provider_project_ref: string;
  provider_environment: string | null;
  read_token_secret_ref: string;
}

export async function putSentryConnectorConfig(
  productId: string,
  envId: string,
  payload: SentryConnectorConfigFormPayload,
) {
  return sendJson<SupportProductConnectorConfig>(
    "PUT",
    `/api/support/products/${encodeURIComponent(productId)}/environments/${encodeURIComponent(envId)}/connectors/sentry`,
    payload,
  );
}

export function SentryConnectorConfigForm({
  productId,
  environment,
  currentConfig,
}: {
  productId: string;
  environment: SupportProductEnvironment;
  currentConfig: SupportProductConnectorConfig | null;
}) {
  const router = useRouter();
  const errorId = useId();
  const hintId = useId();
  const env = environment.environment;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const providerEnv = String(d.get("provider_environment") ?? "").trim();
    const payload: SentryConnectorConfigFormPayload = {
      enabled: d.get("enabled") === "on",
      api_base_url: String(d.get("api_base_url") ?? "").trim(),
      provider_org_slug: String(d.get("provider_org_slug") ?? "").trim(),
      provider_project_ref: String(d.get("provider_project_ref") ?? "").trim(),
      provider_environment: providerEnv.length > 0 ? providerEnv : null,
      read_token_secret_ref: String(d.get("read_token_secret_ref") ?? "").trim(),
    };

    setSubmitting(true);
    setError(null);
    setSuccess(null);
    const r = await putSentryConnectorConfig(productId, environment.id, payload);
    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    const secretInput = form.elements.namedItem("read_token_secret_ref");
    if (secretInput instanceof HTMLInputElement) secretInput.value = "";
    setSuccess(`Đã lưu cấu hình Connector Sentry cho môi trường ${env}.`);
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label={`Cấu hình Connector Sentry cho ${env}`}
      className="card stack"
      data-testid={`sentry-connector-form-${env}`}
    >
      <h4>Cấu hình Connector Sentry ({env})</h4>
      <label className="cluster">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={currentConfig?.enabled ?? false}
          data-testid={`sentry-connector-enabled-input-${env}`}
        />
        <span>Bật Connector Sentry cho môi trường {env}</span>
      </label>
      <div className="form-inline">
        <label className="field">
          API Base URL{" "}
          <input
            type="text"
            name="api_base_url"
            required
            maxLength={255}
            defaultValue={currentConfig?.api_base_url ?? SENTRY_DEFAULT_API_BASE_URL}
            spellCheck={false}
            placeholder={SENTRY_DEFAULT_API_BASE_URL}
            aria-describedby={error ? errorId : undefined}
            data-testid={`sentry-connector-api-base-url-${env}`}
          />
        </label>
        <label className="field">
          Sentry Org Slug{" "}
          <input
            type="text"
            name="provider_org_slug"
            required
            maxLength={128}
            defaultValue={currentConfig?.provider_org_slug ?? ""}
            spellCheck={false}
            placeholder="vd: my-sentry-org"
            data-testid={`sentry-connector-org-slug-${env}`}
          />
        </label>
        <label className="field">
          Sentry Project Ref (ID số){" "}
          <input
            type="text"
            name="provider_project_ref"
            required
            maxLength={128}
            defaultValue={currentConfig?.provider_project_ref ?? ""}
            spellCheck={false}
            placeholder="vd: 4500000000000001"
            data-testid={`sentry-connector-project-ref-${env}`}
          />
        </label>
        <label className="field">
          Sentry Environment (tuỳ chọn){" "}
          <input
            type="text"
            name="provider_environment"
            maxLength={64}
            defaultValue={currentConfig?.provider_environment ?? ""}
            spellCheck={false}
            placeholder={`vd: ${env}`}
            data-testid={`sentry-connector-provider-env-${env}`}
          />
        </label>
      </div>
      <label className="field">
        Tham chiếu secret chỉ đọc (<code>read_token_secret_ref</code>){" "}
        <input
          type="text"
          name="read_token_secret_ref"
          required
          maxLength={128}
          autoComplete="off"
          spellCheck={false}
          placeholder="env:AIDEV_SECRET_SUPPORT_… hoặc file:/run/secrets/support-…"
          aria-describedby={hintId}
          data-testid={`sentry-connector-secret-ref-input-${env}`}
        />
      </label>
      <p id={hintId} className="muted">
        {SECRET_REF_HINT}
      </p>
      <div className="cluster">
        <button
          type="submit"
          className="btn-primary"
          disabled={submitting}
          data-testid={`sentry-connector-submit-${env}`}
        >
          {submitting ? "Đang lưu..." : "Lưu cấu hình Sentry"}
        </button>
      </div>
      <FormFeedback
        errorId={errorId}
        error={error}
        success={success}
        testIdPrefix={`sentry-connector-${env}`}
      />
    </form>
  );
}
