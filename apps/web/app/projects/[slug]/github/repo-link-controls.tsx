"use client";

import type { LinkableGithubRepo, ProjectGithubRepo } from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";

const REPO_LINK_ERROR_MESSAGES: Record<string, string> = {
  repo_linked_other_org:
    "Không thể gắn repository này vì đã được gắn cho một dự án thuộc tổ chức khác (repo_linked_other_org).",
  repo_linked_other_project:
    "Repository này đã được gắn cho một dự án khác trong cùng tổ chức. Hãy gỡ khỏi dự án đó trước (repo_linked_other_project).",
  repo_not_found:
    "Không tìm thấy repository trong danh sách đã đồng bộ của GitHub App (repo_not_found).",
};

export function formatRepoLinkError(status: number, body: unknown): string {
  const msg =
    typeof body === "object" && body !== null && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message
      : null;
  if (msg && Object.prototype.hasOwnProperty.call(REPO_LINK_ERROR_MESSAGES, msg)) {
    return REPO_LINK_ERROR_MESSAGES[msg]!;
  }
  return apiErrorMessage(status, body);
}

async function requestRepoMutation(
  method: "POST" | "DELETE",
  url: string,
  body?: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  if (res.ok) return { ok: true };
  const errBody = await res.json().catch(() => null);
  return { ok: false, error: formatRepoLinkError(res.status, errBody) };
}

export function ProjectGithubRepoManager({
  slug,
  linkedRepos,
  linkableRepos,
}: {
  slug: string;
  linkedRepos: readonly ProjectGithubRepo[];
  linkableRepos: readonly LinkableGithubRepo[];
}) {
  const router = useRouter();
  const errorId = useId();
  const [selectedRepo, setSelectedRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const selectableRepos = linkableRepos.filter((r) => r.linkedProjectSlug !== slug);

  async function onLinkSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedRepo) return;
    setBusy(true);
    setError(null);
    setSuccess(null);

    const res = await requestRepoMutation(
      "POST",
      `/api/projects/${encodeURIComponent(slug)}/github/repos`,
      { fullName: selectedRepo },
    );
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    setSuccess(`Đã gắn repository ${selectedRepo} vào dự án.`);
    setSelectedRepo("");
    router.refresh();
  }

  async function onUnlink(repo: ProjectGithubRepo) {
    if (!window.confirm(`Gỡ repository ${repo.fullName} khỏi dự án?`)) return;
    const [owner, name] = repo.fullName.split("/");
    if (!owner || !name) {
      setError(formatRepoLinkError(404, { message: "repo_not_found" }));
      return;
    }

    setBusy(true);
    setError(null);
    setSuccess(null);

    const res = await requestRepoMutation(
      "DELETE",
      `/api/projects/${encodeURIComponent(slug)}/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    );
    setBusy(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    setSuccess(`Đã gỡ repository ${repo.fullName} khỏi dự án.`);
    router.refresh();
  }

  return (
    <section className="section-block stack" aria-label="Quản lý repository liên kết">
      <h2>Repository đã liên kết</h2>
      {linkedRepos.length === 0 ? (
        <p role="status">Project chưa liên kết repository GitHub.</p>
      ) : (
        <ul className="stack-sm">
          {linkedRepos.map((repo) => (
            <li key={repo.id} data-testid={`repo-${repo.id}`} className="cluster-sm">
              <span>
                <strong>{repo.fullName}</strong>
                {repo.private ? " · Private" : ""}
                {repo.archived ? " · Đã lưu trữ" : ""}
                {repo.removed ? <span className="badge badge-danger ml-2">Đã gỡ khỏi App</span> : null}
              </span>
              <button
                type="button"
                data-testid={`unlink-repo-${repo.id}`}
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => onUnlink(repo)}
              >
                Gỡ
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="card stack-sm" data-testid="link-repo-block">
        <h3>Gắn repo</h3>
        {linkableRepos.length === 0 ? (
          <p role="status" className="muted" data-testid="linkable-repos-empty">
            GitHub App chưa được cấp quyền vào repo nào, hoặc chưa đồng bộ. Cấp quyền cho GitHub App trên GitHub rồi đợi đồng bộ.
          </p>
        ) : selectableRepos.length === 0 ? (
          <p role="status" className="muted">
            Tất cả repository hiện có của GitHub App đã được gắn cho dự án này.
          </p>
        ) : (
          <form onSubmit={onLinkSubmit} className="form-inline" aria-label="Gắn repo GitHub cho dự án">
            <label className="field">
              Repository
              <select
                name="fullName"
                className="select"
                value={selectedRepo}
                onChange={(e) => setSelectedRepo(e.target.value)}
                required
                aria-describedby={error ? errorId : undefined}
              >
                <option value="">-- Chọn repository --</option>
                {selectableRepos.map((r) => (
                  <option key={r.fullName} value={r.fullName} disabled={r.linkedProjectSlug !== null}>
                    {r.fullName}
                    {r.private ? " (Private)" : ""}
                    {r.linkedProjectSlug ? ` — đang gắn ở ${r.linkedProjectSlug}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={busy || !selectedRepo} className="btn btn-primary">
              Gắn
            </button>
          </form>
        )}

        {error ? (
          <p id={errorId} role="alert" className="alert-error">
            {error}
          </p>
        ) : null}
        {success ? (
          <p role="status" className="alert-success">
            {success}
          </p>
        ) : null}
      </div>
    </section>
  );
}
