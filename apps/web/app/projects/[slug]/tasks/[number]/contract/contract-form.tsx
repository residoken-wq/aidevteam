"use client";

import type { TaskContract } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { sendJson } from "../../../../../../lib/api-errors";
import { getContractWarnings } from "../../../../../../lib/contract-warnings";
import {
  TASK_TEMPLATES,
  type TaskTemplateKey,
} from "../../../../../../lib/task-templates";
import {
  addAcceptanceCriterion,
  applyTemplateToFormState,
  contractToFormState,
  detectAppliedTemplate,
  formStateToContract,
  getTemplateSelectionStatus,
  hasContractFormData,
  isContractModified,
  parseAndValidateContractJson,
  removeAcceptanceCriterion,
  submitContractSave,
  validateContractWithZod,
  type ContractFieldKey,
  type ContractFormState,
} from "./contract-form-model";

interface ContractEditFormProps {
  slug: string;
  taskNumber: string;
  initialContract: TaskContract | null;
  isApproved?: boolean;
}

export function ContractReapprovalConfirmDialog({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alertdialog"
      aria-label="Xác nhận lưu và huỷ duyệt"
      className="card-subtle stack-sm"
      data-testid="save-reapproval-confirm"
    >
      <p className="text-sm">
        Bạn đã sửa nội dung hợp đồng đã duyệt. Lưu thay đổi sẽ huỷ duyệt — cần duyệt lại trước khi giao việc cho agent coding. Tiếp tục?
      </p>
      <div className="cluster-sm">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="btn btn-primary btn-sm"
          data-testid="confirm-save-reapproval-btn"
        >
          Lưu và huỷ duyệt
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="btn btn-secondary btn-sm"
          data-testid="cancel-save-reapproval-btn"
        >
          Huỷ
        </button>
      </div>
    </div>
  );
}

export function ContractEditForm({
  slug,
  taskNumber,
  initialContract,
  isApproved = false,
}: ContractEditFormProps) {
  const router = useRouter();
  const errorId = useId();
  const [jsonMode, setJsonMode] = useState(false);
  const [formState, setFormState] = useState<ContractFormState>(() =>
    contractToFormState(initialContract),
  );
  const [jsonText, setJsonText] = useState(() =>
    JSON.stringify(formStateToContract(contractToFormState(initialContract)), null, 2),
  );
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ContractFieldKey, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ path?: string; message?: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);

  // Template / copy / paste states (UXR-4, UXR-18)
  const [appliedTemplateKey, setAppliedTemplateKey] = useState<TaskTemplateKey | null>(() =>
    detectAppliedTemplate(initialContract),
  );
  const [templateKey, setTemplateKey] = useState<TaskTemplateKey>(
    () => detectAppliedTemplate(initialContract) ?? "bugfix",
  );
  const [confirmTemplateOpen, setConfirmTemplateOpen] = useState(false);
  const [confirmReapprovalOpen, setConfirmReapprovalOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const copyFallbackRef = useRef<HTMLTextAreaElement | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);

  useEffect(() => {
    if (copyFallbackText !== null && copyFallbackRef.current) {
      copyFallbackRef.current.focus();
      copyFallbackRef.current.select();
    }
  }, [copyFallbackText]);

  function getCurrentJsonString(): string {
    if (jsonMode) {
      return jsonText;
    }
    return JSON.stringify(formStateToContract(formState), null, 2);
  }

  function applySelectedTemplate() {
    const nextState = applyTemplateToFormState(templateKey, formState);
    setFormState(nextState);
    setJsonText(JSON.stringify(formStateToContract(nextState), null, 2));
    setAppliedTemplateKey(templateKey);
    setFieldErrors({});
    setError(null);
    setIssues(null);
    setConfirmTemplateOpen(false);
    setConfirmReapprovalOpen(false);
    setActionStatus("Đã áp dụng mẫu vào biểu mẫu.");
  }

  function handleApplyTemplateClick() {
    setActionStatus(null);
    if (hasContractFormData(formState) || (jsonMode && jsonText.trim().length > 0)) {
      setConfirmTemplateOpen(true);
      return;
    }
    applySelectedTemplate();
  }

  async function handleCopyContract() {
    setCopyStatus(null);
    setCopyFallbackText(null);
    const text = getCurrentJsonString();
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyStatus("Đã sao chép");
        return;
      }
    } catch {
      // Fallback below when clipboard access is blocked
    }
    setCopyFallbackText(text);
  }

  function handleApplyPastedJson() {
    setPasteError(null);
    const res = parseAndValidateContractJson(pasteText);
    if (!res.ok) {
      setPasteError(res.error);
      return;
    }
    const nextState = contractToFormState(res.contract);
    const detected = detectAppliedTemplate(res.contract);
    setFormState(nextState);
    setJsonText(JSON.stringify(res.contract, null, 2));
    setAppliedTemplateKey(detected);
    if (detected) {
      setTemplateKey(detected);
    }
    setFieldErrors({});
    setError(null);
    setIssues(null);
    setPasteOpen(false);
    setPasteText("");
    setActionStatus("Đã điền hợp đồng từ JSON.");
  }

  function toggleMode() {
    setError(null);
    setIssues(null);
    setFieldErrors({});
    setConfirmReapprovalOpen(false);
    if (!jsonMode) {
      // Form -> JSON
      const contract = formStateToContract(formState);
      setJsonText(JSON.stringify(contract, null, 2));
      setJsonMode(true);
    } else {
      // JSON -> Form
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch {
        setError("Cú pháp JSON không hợp lệ — không thể chuyển sang biểu mẫu.");
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setError("JSON hợp đồng phải là một object.");
        return;
      }
      setFormState(contractToFormState(parsed as Partial<TaskContract>));
      setJsonMode(false);
    }
  }

  async function executeSave(confirmed: boolean) {
    setError(null);
    setIssues(null);
    setFieldErrors({});
    setSuccess(false);

    let payload: unknown;
    if (jsonMode) {
      try {
        payload = JSON.parse(jsonText);
      } catch {
        setError("Cú pháp JSON không hợp lệ.");
        return;
      }
    } else {
      payload = formStateToContract(formState);
    }

    const validation = validateContractWithZod(payload);
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setError(validation.generalError);
      return;
    }

    const isModified = isContractModified(initialContract, {
      jsonMode,
      formState,
      jsonText,
    });

    const outcome = await submitContractSave({
      isApproved,
      isModified,
      confirmed,
      saveFn: async () => {
        setBusy(true);
        const r = await sendJson<TaskContract>(
          "PUT",
          `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/contract`,
          validation.contract,
        );
        setBusy(false);
        return r;
      },
    });

    if (outcome.action === "confirm") {
      setConfirmReapprovalOpen(true);
      return;
    }

    setConfirmReapprovalOpen(false);
    if (!outcome.ok) {
      setError(outcome.error);
      if (outcome.issues && outcome.issues.length > 0) {
        setIssues(outcome.issues);
      }
      return;
    }

    setSuccess(true);
    router.push(`/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}`);
    router.refresh();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    await executeSave(false);
  }

  const templateStatus = getTemplateSelectionStatus(appliedTemplateKey, templateKey);

  const warnings = useMemo(() => {
    if (!jsonMode) {
      return getContractWarnings(formStateToContract(formState));
    }
    try {
      const parsed = JSON.parse(jsonText);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const p = parsed as Partial<TaskContract>;
        return getContractWarnings({
          objective: typeof p.objective === "string" ? p.objective : "",
          acceptanceCriteria: Array.isArray(p.acceptanceCriteria) ? p.acceptanceCriteria : [],
          allowedPaths: Array.isArray(p.allowedPaths) ? p.allowedPaths : [],
          testCommands: Array.isArray(p.testCommands) ? p.testCommands : [],
        });
      }
    } catch {
      // Invalid JSON is reported on submit/mode toggle
    }
    return [];
  }, [jsonMode, formState, jsonText]);

  return (
    <form onSubmit={onSubmit} aria-label="Biểu mẫu hợp đồng task" className="card stack">
      <div className="cluster-between">
        <span className="muted text-sm">
          {jsonMode ? "Chế độ JSON nâng cao" : "Biểu mẫu có cấu trúc"}
        </span>
        <div className="cluster-sm">
          <select
            aria-label="Chọn mẫu hợp đồng"
            value={templateKey}
            onChange={(e) => {
              setTemplateKey(e.target.value as TaskTemplateKey);
              setConfirmTemplateOpen(false);
            }}
            disabled={busy}
            data-testid="contract-template-select"
          >
            {TASK_TEMPLATES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleApplyTemplateClick}
            disabled={busy}
            className="btn btn-secondary btn-sm"
            data-testid="apply-template-btn"
          >
            Áp dụng mẫu
          </button>
          <button
            type="button"
            onClick={handleCopyContract}
            disabled={busy}
            className="btn btn-secondary btn-sm"
            data-testid="copy-contract-btn"
          >
            Sao chép hợp đồng
          </button>
          <button
            type="button"
            onClick={() => {
              setPasteOpen((prev) => !prev);
              setPasteError(null);
            }}
            disabled={busy}
            className="btn btn-secondary btn-sm"
            data-testid="paste-contract-btn"
          >
            Dán hợp đồng
          </button>
          <button
            type="button"
            onClick={toggleMode}
            disabled={busy}
            className="btn btn-secondary btn-sm"
            data-testid="toggle-contract-json-mode"
          >
            {jsonMode ? "Chuyển sang biểu mẫu" : "JSON nâng cao"}
          </button>
        </div>
      </div>

      <div className="cluster-between text-sm muted" data-testid="contract-template-status">
        <span>{templateStatus.appliedLabel}</span>
        {templateStatus.pendingNotice ? (
          <span className="badge badge-warning" data-testid="contract-template-unapplied">
            {templateStatus.pendingNotice}
          </span>
        ) : null}
      </div>

      {copyStatus ? (
        <p role="status" className="alert-success text-sm" data-testid="copy-contract-status">
          {copyStatus}
        </p>
      ) : null}

      {actionStatus ? (
        <p role="status" className="alert-success text-sm" data-testid="contract-action-status">
          {actionStatus}
        </p>
      ) : null}

      {confirmTemplateOpen ? (
        <div role="alertdialog" aria-label="Xác nhận áp dụng mẫu" className="card-subtle stack-sm" data-testid="apply-template-confirm">
          <p className="text-sm">
            Biểu mẫu hiện đang có dữ liệu. Áp dụng mẫu sẽ ghi đè mục tiêu và tiêu chí nghiệm thu hiện tại. Tiếp tục?
          </p>
          <div className="cluster-sm">
            <button
              type="button"
              onClick={applySelectedTemplate}
              className="btn btn-primary btn-sm"
              data-testid="confirm-apply-template-btn"
            >
              Xác nhận áp dụng
            </button>
            <button
              type="button"
              onClick={() => setConfirmTemplateOpen(false)}
              className="btn btn-secondary btn-sm"
              data-testid="cancel-apply-template-btn"
            >
              Huỷ
            </button>
          </div>
        </div>
      ) : null}

      {copyFallbackText !== null ? (
        <div className="card-subtle stack-sm" data-testid="copy-contract-fallback-panel">
          <div className="cluster-between">
            <label htmlFor="copy-contract-fallback" className="text-sm">
              Trình duyệt chặn ghi clipboard — hãy nhấn Ctrl+C (hoặc Cmd+C) để sao chép:
            </label>
            <button
              type="button"
              onClick={() => setCopyFallbackText(null)}
              className="btn btn-secondary btn-sm"
            >
              Đóng
            </button>
          </div>
          <textarea
            ref={copyFallbackRef}
            id="copy-contract-fallback"
            readOnly
            rows={8}
            value={copyFallbackText}
            onFocus={(e) => e.currentTarget.select()}
            className="input-mono"
            data-testid="copy-contract-fallback"
          />
        </div>
      ) : null}

      {pasteOpen ? (
        <div className="card-subtle stack-sm" data-testid="paste-contract-panel">
          <label htmlFor="paste-contract-textarea" className="text-sm">
            Dán JSON hợp đồng vào ô dưới đây:
          </label>
          <textarea
            id="paste-contract-textarea"
            rows={8}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder='{"version": 1, "objective": "...", "acceptanceCriteria": [{"id": "AC-1", "text": "..."}]}'
            className="input-mono"
            aria-describedby={pasteError ? "paste-contract-error" : undefined}
            data-testid="paste-contract-textarea"
          />
          {pasteError ? (
            <p id="paste-contract-error" role="alert" className="alert-error text-sm" data-testid="paste-contract-error">
              {pasteError}
            </p>
          ) : null}
          <div className="cluster-sm">
            <button
              type="button"
              onClick={handleApplyPastedJson}
              className="btn btn-primary btn-sm"
              data-testid="paste-contract-apply"
            >
              Áp dụng JSON
            </button>
            <button
              type="button"
              onClick={() => {
                setPasteOpen(false);
                setPasteError(null);
              }}
              className="btn btn-secondary btn-sm"
              data-testid="paste-contract-close"
            >
              Đóng
            </button>
          </div>
        </div>
      ) : null}

      {jsonMode ? (
        <div className="field">
          <label htmlFor="contract-json">Nội dung JSON hợp đồng (TaskContract):</label>
          <textarea
            id="contract-json"
            name="contractJson"
            rows={16}
            cols={80}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            disabled={busy}
            aria-describedby={error ? errorId : undefined}
            className="input-mono"
          />
        </div>
      ) : (
        <div className="stack">
          <div className="field">
            <label htmlFor="contract-objective">Mục tiêu</label>
            <textarea
              id="contract-objective"
              name="objective"
              rows={3}
              value={formState.objective}
              onChange={(e) => setFormState({ ...formState, objective: e.target.value })}
              disabled={busy}
              aria-describedby={fieldErrors.objective ? "err-objective" : "hint-objective"}
            />
            <span id="hint-objective" className="field-hint">
              Mô tả ngắn gọn kết quả cần đạt của task này (tối đa 2000 ký tự).
            </span>
            {fieldErrors.objective ? (
              <span id="err-objective" role="alert" className="field-error">
                {fieldErrors.objective}
              </span>
            ) : null}
          </div>

          <fieldset className="stack-sm">
            <legend>Tiêu chí nghiệm thu</legend>
            <span className="field-hint">
              Danh sách tiêu chí để agent và người review kiểm tra đạt yêu cầu (tự đánh số AC-1, AC-2…).
            </span>
            {formState.acceptanceCriteria.map((ac, idx) => (
              <div key={ac.id} className="cluster-sm">
                <label htmlFor={`ac-input-${idx}`} className="tabular-nums">
                  <strong>{ac.id}</strong>
                </label>
                <input
                  id={`ac-input-${idx}`}
                  type="text"
                  value={ac.text}
                  onChange={(e) => {
                    const next = formState.acceptanceCriteria.map((item, i) =>
                      i === idx ? { ...item, text: e.target.value } : item,
                    );
                    setFormState({ ...formState, acceptanceCriteria: next });
                  }}
                  disabled={busy}
                  placeholder={`Nội dung ${ac.id}...`}
                  aria-label={`Tiêu chí ${ac.id}`}
                  data-testid={`contract-ac-input-${idx}`}
                />
                <button
                  type="button"
                  onClick={() =>
                    setFormState({
                      ...formState,
                      acceptanceCriteria: removeAcceptanceCriterion(formState.acceptanceCriteria, idx),
                    })
                  }
                  disabled={busy || formState.acceptanceCriteria.length <= 1}
                  className="btn btn-secondary btn-sm"
                  aria-label={`Xoá ${ac.id}`}
                  data-testid={`contract-ac-remove-${idx}`}
                >
                  Xoá
                </button>
              </div>
            ))}
            <div>
              <button
                type="button"
                onClick={() =>
                  setFormState({
                    ...formState,
                    acceptanceCriteria: addAcceptanceCriterion(formState.acceptanceCriteria),
                  })
                }
                disabled={busy || formState.acceptanceCriteria.length >= 30}
                className="btn btn-secondary btn-sm"
                data-testid="contract-ac-add"
              >
                + Thêm tiêu chí
              </button>
            </div>
            {fieldErrors.acceptanceCriteria ? (
              <span role="alert" className="field-error">
                {fieldErrors.acceptanceCriteria}
              </span>
            ) : null}
          </fieldset>

          <div className="field">
            <label htmlFor="contract-allowed-paths">File được phép sửa</label>
            <textarea
              id="contract-allowed-paths"
              name="allowedPaths"
              rows={3}
              value={formState.allowedPathsText}
              onChange={(e) => setFormState({ ...formState, allowedPathsText: e.target.value })}
              disabled={busy}
              className="input-mono"
              placeholder="Ví dụ: src/visitor/** — đường dẫn theo repo của dự án"
              aria-describedby={fieldErrors.allowedPaths ? "err-allowed-paths" : "hint-allowed-paths"}
            />
            <span id="hint-allowed-paths" className="field-hint">
              Mỗi dòng một glob. Agent chỉ được sửa file có sẵn khớp các glob này; để trống = không giới hạn ngoài danh sách cấm.
            </span>
            {fieldErrors.allowedPaths ? (
              <span id="err-allowed-paths" role="alert" className="field-error">
                {fieldErrors.allowedPaths}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="contract-forbidden-paths">File cấm sửa</label>
            <textarea
              id="contract-forbidden-paths"
              name="forbiddenPaths"
              rows={2}
              value={formState.forbiddenPathsText}
              onChange={(e) => setFormState({ ...formState, forbiddenPathsText: e.target.value })}
              disabled={busy}
              className="input-mono"
              placeholder={"docs/**\napps/api/**"}
              aria-describedby={fieldErrors.forbiddenPaths ? "err-forbidden-paths" : "hint-forbidden-paths"}
            />
            <span id="hint-forbidden-paths" className="field-hint">
              Mỗi dòng một glob cấm bổ sung (hệ thống luôn chặn .env, .git, .ssh, secrets...).
            </span>
            {fieldErrors.forbiddenPaths ? (
              <span id="err-forbidden-paths" role="alert" className="field-error">
                {fieldErrors.forbiddenPaths}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="contract-test-commands">Lệnh test</label>
            <textarea
              id="contract-test-commands"
              name="testCommands"
              rows={2}
              value={formState.testCommandsText}
              onChange={(e) => setFormState({ ...formState, testCommandsText: e.target.value })}
              disabled={busy}
              className="input-mono"
              placeholder={"pnpm test\npnpm lint"}
              aria-describedby={fieldErrors.testCommands ? "err-test-commands" : "hint-test-commands"}
            />
            <span id="hint-test-commands" className="field-hint">
              Mỗi dòng một lệnh, tách argv theo khoảng trắng (không hỗ trợ dấu nháy).
            </span>
            {fieldErrors.testCommands ? (
              <span id="err-test-commands" role="alert" className="field-error">
                {fieldErrors.testCommands}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="contract-out-of-scope">Ngoài phạm vi</label>
            <textarea
              id="contract-out-of-scope"
              name="outOfScope"
              rows={2}
              value={formState.outOfScopeText}
              onChange={(e) => setFormState({ ...formState, outOfScopeText: e.target.value })}
              disabled={busy}
              placeholder="Không sửa migration DB"
              aria-describedby={fieldErrors.outOfScope ? "err-out-of-scope" : "hint-out-of-scope"}
            />
            <span id="hint-out-of-scope" className="field-hint">
              Mỗi dòng một hạng mục agent không được làm trong task này.
            </span>
            {fieldErrors.outOfScope ? (
              <span id="err-out-of-scope" role="alert" className="field-error">
                {fieldErrors.outOfScope}
              </span>
            ) : null}
          </div>

          <div className="field">
            <label htmlFor="contract-notes">Ghi chú</label>
            <textarea
              id="contract-notes"
              name="notes"
              rows={2}
              value={formState.notes}
              onChange={(e) => setFormState({ ...formState, notes: e.target.value })}
              disabled={busy}
              aria-describedby={fieldErrors.notes ? "err-notes" : "hint-notes"}
            />
            <span id="hint-notes" className="field-hint">
              Lưu ý bổ sung cho agent hoặc người review (tuỳ chọn).
            </span>
            {fieldErrors.notes ? (
              <span id="err-notes" role="alert" className="field-error">
                {fieldErrors.notes}
              </span>
            ) : null}
          </div>
        </div>
      )}

      {warnings.length > 0 ? (
        <div className="banner-warning stack-sm" role="status" data-testid="contract-warnings">
          <strong className="text-sm">Cảnh báo chất lượng hợp đồng (không chặn lưu):</strong>
          <ul className="text-sm">
            {warnings.map((w) => (
              <li key={w.code}>{w.message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {isApproved ? (
        <p className="banner-warning text-sm" role="status" data-testid="contract-approved-save-notice">
          Hợp đồng này đã được duyệt. Lưu thay đổi sẽ huỷ duyệt — cần duyệt lại trước khi giao việc cho agent coding.
        </p>
      ) : null}

      {confirmReapprovalOpen ? (
        <ContractReapprovalConfirmDialog
          busy={busy}
          onConfirm={() => {
            void executeSave(true);
          }}
          onCancel={() => setConfirmReapprovalOpen(false)}
        />
      ) : null}

      <div className="sticky-form-actions">
        <button type="submit" disabled={busy} className="btn-primary">
          {busy ? "Đang lưu..." : "Lưu hợp đồng"}
        </button>
      </div>

      {success ? <p role="status" className="alert-success">Lưu hợp đồng thành công.</p> : null}

      {error ? (
        <div id={errorId} role="alert" className="alert-error mt-2">
          <p>{error}</p>
          {issues ? (
            <ul>
              {issues.map((issue, idx) => (
                <li key={idx}>
                  {issue.path ? <strong>{issue.path}: </strong> : null}
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
