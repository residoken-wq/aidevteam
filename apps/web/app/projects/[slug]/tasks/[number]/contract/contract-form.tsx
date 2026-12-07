"use client";

import type { TaskContract } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { sendJson } from "../../../../../../lib/api-errors";

interface ContractEditFormProps {
  slug: string;
  taskNumber: string;
  initialContract: TaskContract | null;
}

const DEFAULT_SKELETON: TaskContract = {
  version: 1,
  objective: "",
  acceptanceCriteria: [{ id: "AC-1", text: "" }],
  allowedPaths: [],
  forbiddenPaths: [],
  testCommands: [["pnpm", "test"]],
  outOfScope: [],
  notes: "",
};

export function ContractEditForm({ slug, taskNumber, initialContract }: ContractEditFormProps) {
  const router = useRouter();
  const errorId = useId();
  const [jsonText, setJsonText] = useState(() =>
    JSON.stringify(initialContract ?? DEFAULT_SKELETON, null, 2),
  );
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<Array<{ path?: string; message?: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setIssues(null);
    setSuccess(false);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setError("Cú pháp JSON không hợp lệ.");
      return;
    }

    setBusy(true);
    const r = await sendJson<TaskContract>(
      "PUT",
      `/api/projects/${encodeURIComponent(slug)}/tasks/${taskNumber}/contract`,
      parsed,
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
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Biểu mẫu hợp đồng task" className="stack-sm">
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

      <div className="mt-2">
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
