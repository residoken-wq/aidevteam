"use client";

import type { TaskContract } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../../../lib/api-errors";
import {
  addAcceptanceCriterion,
  contractToFormState,
  formStateToContract,
  removeAcceptanceCriterion,
  validateContractWithZod,
  type ContractFieldKey,
  type ContractFormState,
} from "./contract-form-model";

interface ContractEditFormProps {
  slug: string;
  taskNumber: string;
  initialContract: TaskContract | null;
}

export function ContractEditForm({ slug, taskNumber, initialContract }: ContractEditFormProps) {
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

  function toggleMode() {
    setError(null);
    setIssues(null);
    setFieldErrors({});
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

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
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

    setBusy(true);
    const r = await sendJson<TaskContract>(
      "PUT",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/contract`,
      validation.contract,
    );
    setBusy(false);

    if (!r.ok) {
      setError(r.error);
      if (r.issues && r.issues.length > 0) {
        setIssues(r.issues);
      }
      return;
    }

    setSuccess(true);
    router.push(`/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}`);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Biểu mẫu hợp đồng task" className="card stack">
      <div className="cluster-between">
        <span className="muted text-sm">
          {jsonMode ? "Chế độ JSON nâng cao" : "Biểu mẫu có cấu trúc"}
        </span>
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
              placeholder={"apps/web/**\npackages/contracts/*.ts"}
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
