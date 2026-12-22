"use client";

import type {
  LinkableGithubRepo,
  LinkableGithubReposResponse,
  LinkableGithubReposSyncResult,
  ProjectGithubConnectionStatus,
  ProjectGithubRepo,
} from "@aidevteam/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { apiErrorMessage } from "../../../../lib/api-errors";
import { GithubConnectionStatusCard } from "./github-status-card";

const REPO_LINK_ERROR_MESSAGES: Record<string, string> = {
  repo_linked_other_org:
    "Không thể gắn repository này vì đã được gắn cho một dự án thuộc tổ chức khác (repo_linked_other_org).",
  repo_linked_other_project:
    "Repository này đã được gắn cho một dự án khác trong cùng tổ chức. Hãy gỡ khỏi dự án đó trước (repo_linked_other_project).",
  repo_not_found:
    "Không tìm thấy repository trong danh sách đã đồng bộ của GitHub App (repo_not_found).",
  github_app_not_configured:
    "GitHub App chưa được cấu hình trên máy chủ (github_app_not_configured).",
  github_unavailable:
    "Không thể kết nối hoặc lấy danh sách repository từ GitHub. Vui lòng thử lại sau (github_unavailable).",
  sync_in_progress:
    "Đang có một lượt đồng bộ khác chạy. Vui lòng đợi hoàn tất rồi thử lại (sync_in_progress).",
  sync_cooldown:
    "Vừa đồng bộ xong. Vui lòng đợi ít nhất 30 giây trước khi đồng bộ lại (sync_cooldown).",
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

export async function fetchGithubStatus(
  slug: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<ProjectGithubConnectionStatus | null> {
  const encodedSlug = encodeURIComponent(slug);
  const res = await fetchFn(`/api/projects/${encodedSlug}/github/status`, {
    credentials: "same-origin",
  }).catch(() => null);
  if (!res?.ok) return null;
  const body = (await res.json().catch(() => null)) as ProjectGithubConnectionStatus | null;
  if (!body || typeof body.appConfigured !== "boolean") return null;
  return body;
}

export async function executeSyncGithubRepos(
  slug: string,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<
  | { ok: true; seen: number; upserted: number; message: string; repos?: LinkableGithubRepo[] }
  | { ok: false; error: string }
> {
  const encodedSlug = encodeURIComponent(slug);
  const res = await fetchFn(`/api/projects/${encodedSlug}/github/linkable-repos/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
    credentials: "same-origin",
  }).catch(() => null);

  if (!res) {
    return { ok: false, error: formatRepoLinkError(502, { message: "github_unavailable" }) };
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    return { ok: false, error: formatRepoLinkError(res.status, errBody) };
  }

  const data = (await res.json().catch(() => null)) as Partial<LinkableGithubReposSyncResult> | null;
  const seen = typeof data?.seen === "number" ? data.seen : 0;
  const upserted = typeof data?.upserted === "number" ? data.upserted : 0;

  let repos: LinkableGithubRepo[] | undefined;
  const listRes = await fetchFn(`/api/projects/${encodedSlug}/github/linkable-repos`, {
    credentials: "same-origin",
  }).catch(() => null);
  if (listRes?.ok) {
    const listBody = (await listRes.json().catch(() => null)) as Partial<LinkableGithubReposResponse> | null;
    if (listBody && Array.isArray(listBody.repos)) {
      repos = listBody.repos;
    }
  }

  return {
    ok: true,
    seen,
    upserted,
    message: `Đã đồng bộ ${upserted} repo.`,
    repos,
  };
}

export function SyncGithubReposButton({
  syncing,
  disabled = false,
  onClick,
}: {
  syncing: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="sync-github-repos-btn"
      className="btn btn-secondary btn-sm"
      disabled={disabled || syncing}
      onClick={onClick}
    >
      {syncing ? "Đang đồng bộ…" : "Đồng bộ từ GitHub"}
    </button>
  );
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
  initialStatus = null,
  timezone,
}: {
  slug: string;
  linkedRepos: readonly ProjectGithubRepo[];
  linkableRepos: readonly LinkableGithubRepo[];
  initialStatus?: ProjectGithubConnectionStatus | null;
  timezone?: string | null;
}) {
  const router = useRouter();
  const errorId = useId();
  const [currentLinkableRepos, setCurrentLinkableRepos] = useState<readonly LinkableGithubRepo[]>(linkableRepos);
  const [currentStatus, setCurrentStatus] = useState<ProjectGithubConnectionStatus | null>(initialStatus);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setCurrentLinkableRepos(linkableRepos);
  }, [linkableRepos]);

  useEffect(() => {
    setCurrentStatus(initialStatus);
  }, [initialStatus]);

  const selectableRepos = currentLinkableRepos.filter((r) => r.linkedProjectSlug !== slug);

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

  async function onSyncFromGithub() {
    setSyncing(true);
    setError(null);
    setSuccess(null);

    const res = await executeSyncGithubRepos(slug);
    if (res.ok) {
      const nextStatus = await fetchGithubStatus(slug);
      if (nextStatus) {
        setCurrentStatus(nextStatus);
      }
    }
    setSyncing(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    if (res.repos) {
      setCurrentLinkableRepos(res.repos);
    }
    setSuccess(res.message);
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
                disabled={busy || syncing}
                onClick={() => onUnlink(repo)}
              >
                Gỡ
              </button>
            </li>
          ))}
        </ul>
      )}

      <GithubConnectionStatusCard status={currentStatus} timezone={timezone} />

      <div className="card stack-sm" data-testid="link-repo-block">
        <div className="cluster-between">
          <h3>Gắn repo</h3>
          <SyncGithubReposButton syncing={syncing} disabled={busy} onClick={onSyncFromGithub} />
        </div>
        {currentLinkableRepos.length === 0 ? (
          <p role="status" className="muted" data-testid="linkable-repos-empty">
            Chưa thấy repo nào. Kiểm tra GitHub App đã được cấp quyền vào repo trên GitHub, rồi bấm Đồng bộ từ GitHub.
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
            <button type="submit" disabled={busy || syncing || !selectedRepo} className="btn btn-primary">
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
