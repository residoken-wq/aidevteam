"use client";

import {
  KB_FEEDBACK_EXCERPT_MAX_CHARS,
  KB_FEEDBACK_KINDS,
  type KbFeedbackKind,
  type SupportKbDocument,
  type SupportKbProposalRecord,
} from "@aidevteam/contracts";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../lib/api-errors";

const KIND_LABELS: Record<KbFeedbackKind, string> = {
  missing_step: "Thiếu bước hướng dẫn (missing_step)",
  outdated_step: "Bước đã lỗi thời (outdated_step)",
  unclear: "Nội dung chưa rõ ràng (unclear)",
  wrong_version: "Sai phạm vi phiên bản (wrong_version)",
};

export interface ProposeKbEditFormProps {
  productId: string;
  productSlug: string;
  ticketId: string;
  documents: readonly SupportKbDocument[];
}

export function ProposeKbEditForm({
  productId,
  productSlug,
  ticketId,
  documents,
}: ProposeKbEditFormProps) {
  const router = useRouter();
  const errorId = useId();
  const [open, setOpen] = useState(false);
  const [documentId, setDocumentId] = useState<string>(documents[0]?.id ?? "");
  const [kind, setKind] = useState<KbFeedbackKind>("missing_step");
  const [excerpt, setExcerpt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<SupportKbProposalRecord | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!documentId) {
      setError("Vui lòng chọn một tài liệu KB.");
      return;
    }

    setSubmitting(true);
    setError(null);

    const trimmedExcerpt = excerpt.trim();
    const payload: Record<string, unknown> = {
      ticket_id: ticketId,
      document_id: documentId,
      kind,
    };
    if (trimmedExcerpt.length > 0) {
      payload.excerpt = trimmedExcerpt;
    }

    const r = await sendJson<SupportKbProposalRecord>(
      "POST",
      `/api/support/products/${encodeURIComponent(productId)}/kb/proposals`,
      payload,
    );

    setSubmitting(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }

    setCreated(r.data);
    setOpen(false);
    router.refresh();
  }

  return (
    <section className="section-block card stack-sm" data-testid="propose-kb-edit-section">
      <div className="row-between">
        <h2>Đề xuất sửa KB từ ticket</h2>
        <button
          type="button"
          className="btn-secondary"
          data-testid="propose-kb-edit-toggle"
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "Đóng biểu mẫu" : "Đề xuất sửa KB"}
        </button>
      </div>

      {created ? (
        <p role="status" className="banner-success" data-testid="propose-kb-edit-success">
          Đã tạo đề xuất sửa KB (mã <code>{created.id}</code>).{" "}
          <Link href={`/support/${encodeURIComponent(productSlug)}/kb/proposals`}>
            Xem danh sách đề xuất sửa KB
          </Link>
        </p>
      ) : null}

      {open ? (
        documents.length === 0 ? (
          <p className="text-sm muted" data-testid="propose-kb-edit-no-docs">
            Sản phẩm này chưa có tài liệu KB nào. Hãy tạo tài liệu KB trước khi gửi đề xuất.
          </p>
        ) : (
          <form onSubmit={onSubmit} className="stack-sm" data-testid="propose-kb-edit-form">
            <label className="field">
              <span>Chọn tài liệu KB</span>
              <select
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
                disabled={submitting}
                data-testid="propose-kb-edit-doc-select"
              >
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.doc_key} (rev {doc.revision} — {doc.status}) — {doc.title}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Loại phản hồi</span>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as KbFeedbackKind)}
                disabled={submitting}
                data-testid="propose-kb-edit-kind-select"
              >
                {KB_FEEDBACK_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Trích đoạn phản hồi (tuỳ chọn, tối đa {KB_FEEDBACK_EXCERPT_MAX_CHARS} ký tự)</span>
              <textarea
                rows={4}
                maxLength={KB_FEEDBACK_EXCERPT_MAX_CHARS}
                value={excerpt}
                onChange={(e) => setExcerpt(e.target.value)}
                placeholder="Để trống để dùng nội dung mô tả hiện tại của ticket."
                disabled={submitting}
                data-testid="propose-kb-edit-excerpt"
              />
            </label>

            {error ? (
              <p id={errorId} role="alert" className="banner-error" data-testid="propose-kb-edit-error">
                {error}
              </p>
            ) : null}

            <div>
              <button
                type="submit"
                className="btn-primary"
                disabled={submitting}
                aria-describedby={error ? errorId : undefined}
                data-testid="propose-kb-edit-submit"
              >
                {submitting ? "Đang gửi đề xuất…" : "Gửi đề xuất sửa KB"}
              </button>
            </div>
          </form>
        )
      ) : null}
    </section>
  );
}
