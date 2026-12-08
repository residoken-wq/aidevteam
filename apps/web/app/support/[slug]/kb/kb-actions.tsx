"use client";

import type { SupportKbDocument } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";
import { ConfirmDialog } from "../../../../lib/confirm-dialog";

export function CreateKbDraftForm({ productId }: { productId: string }) {
  const router = useRouter();
  const errorId = useId();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const docKey = String(d.get("doc_key") ?? "").trim();
    const title = String(d.get("title") ?? "").trim();
    const bodyMarkdown = String(d.get("body_markdown") ?? "");
    const minVersion = String(d.get("min_release_version") ?? "").trim();
    const maxVersion = String(d.get("max_release_version") ?? "").trim();

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    const r = await sendJson<SupportKbDocument>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/kb/documents`,
      {
        doc_key: docKey,
        title,
        body_markdown: bodyMarkdown,
        ...(minVersion ? { min_release_version: minVersion } : {}),
        ...(maxVersion ? { max_release_version: maxVersion } : {}),
      },
    );

    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    form.reset();
    setSuccess(`Đã tạo bản nháp "${r.data.doc_key}" (revision #${r.data.revision}).`);
    router.refresh();
  }

  return (
    <form
      onSubmit={onSubmit}
      aria-label="Tạo bản nháp tài liệu KB"
      className="card stack"
      data-testid="kb-create-form"
    >
      <div className="form-inline">
        <label className="field">
          Mã tài liệu (doc_key){" "}
          <input
            type="text"
            name="doc_key"
            required
            maxLength={128}
            pattern="[a-z0-9][a-z0-9._-]{0,127}"
            placeholder="vd: login-guide"
            spellCheck={false}
            aria-describedby={error ? errorId : undefined}
          />
        </label>
        <label className="field">
          Tiêu đề{" "}
          <input
            type="text"
            name="title"
            required
            maxLength={200}
            placeholder="Hướng dẫn đăng nhập"
          />
        </label>
        <label className="field">
          Phiên bản tối thiểu (tuỳ chọn){" "}
          <input
            type="text"
            name="min_release_version"
            maxLength={64}
            placeholder="vd: 1.0.0"
            spellCheck={false}
          />
        </label>
        <label className="field">
          Phiên bản tối đa (tuỳ chọn){" "}
          <input
            type="text"
            name="max_release_version"
            maxLength={64}
            placeholder="vd: 2.0.0"
            spellCheck={false}
          />
        </label>
      </div>

      <label className="field">
        Nội dung (văn bản thuần / Markdown){" "}
        <textarea
          name="body_markdown"
          required
          rows={5}
          placeholder="Nhập nội dung tài liệu hỗ trợ (không chứa token, email, SĐT hoặc CCCD)..."
        />
      </label>

      <div className="cluster">
        <button type="submit" className="btn-primary" disabled={submitting} data-testid="kb-create-submit">
          {submitting ? "Đang tạo..." : "Tạo bản nháp"}
        </button>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="alert-error" data-testid="kb-create-error">
          {error}
        </p>
      ) : null}
      {success ? (
        <p role="status" className="alert-success" data-testid="kb-create-success">
          {success}
        </p>
      ) : null}
    </form>
  );
}

export function KbDocActions({
  productId,
  doc,
}: {
  productId: string;
  doc: SupportKbDocument;
}) {
  const router = useRouter();
  const [confirmAction, setConfirmAction] = useState<"approve" | "archive" | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (doc.status !== "draft" && doc.status !== "approved") {
    return null;
  }

  async function handleConfirm() {
    if (!confirmAction) return;
    setLoading(true);
    setError(null);

    const r = await sendJson<SupportKbDocument>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/kb/documents/${encodeURIComponent(doc.id)}/${confirmAction}`,
    );

    setLoading(false);
    setConfirmAction(null);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    router.refresh();
  }

  return (
    <span className="cluster-sm">
      {doc.status === "draft" ? (
        <button
          type="button"
          className="btn-primary btn-sm"
          onClick={() => {
            setError(null);
            setConfirmAction("approve");
          }}
          data-testid={`kb-approve-${doc.id}`}
        >
          Duyệt
        </button>
      ) : null}
      {doc.status === "approved" ? (
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={() => {
            setError(null);
            setConfirmAction("archive");
          }}
          data-testid={`kb-archive-${doc.id}`}
        >
          Lưu trữ
        </button>
      ) : null}
      {error ? (
        <span role="alert" className="alert-error" data-testid={`kb-action-error-${doc.id}`}>
          {error}
        </span>
      ) : null}

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === "approve"
            ? "Xác nhận duyệt tài liệu KB"
            : "Xác nhận lưu trữ tài liệu KB"
        }
        message={
          confirmAction === "approve"
            ? `Duyệt tài liệu "${doc.doc_key}" (revision #${doc.revision})? Các bản đã duyệt cũ hơn cùng mã sẽ tự động được lưu trữ.`
            : `Lưu trữ tài liệu "${doc.doc_key}" (revision #${doc.revision})? Tài liệu sẽ không còn xuất hiện trong kết quả tra cứu.`
        }
        confirmLabel={confirmAction === "approve" ? "Xác nhận duyệt" : "Xác nhận lưu trữ"}
        cancelLabel="Không"
        loading={loading}
        onConfirm={handleConfirm}
        onCancel={() => setConfirmAction(null)}
      />
    </span>
  );
}
