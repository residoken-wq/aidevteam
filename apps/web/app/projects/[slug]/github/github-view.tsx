import {
  CLAUDE_REVIEW_CHECK_NAME,
  GITHUB_FAILURE_CHECK_CONCLUSIONS,
  safeGithubHtmlUrl,
  type ProjectGithubCheck,
  type ProjectGithubCheckSummary,
  type ProjectGithubPrState,
  type ProjectGithubResponse,
} from "@aidevteam/contracts";
import Link from "next/link";

const SUMMARY_LABEL: Record<ProjectGithubCheckSummary, string> = {
  success: "Đạt",
  failure: "Lỗi",
  pending: "Đang chạy",
  none: "Chưa có check",
};

const SUMMARY_STYLE: Record<ProjectGithubCheckSummary, { color: string; fontWeight: number }> = {
  success: { color: "#1a7f37", fontWeight: 600 },
  failure: { color: "#cf222e", fontWeight: 700 },
  pending: { color: "#9a6700", fontWeight: 600 },
  none: { color: "#57606a", fontWeight: 500 },
};

const STATE_OPTIONS: Array<{ value: ProjectGithubPrState; label: string }> = [
  { value: "open", label: "Đang mở" },
  { value: "closed", label: "Đã đóng" },
  { value: "all", label: "Tất cả" },
];

function isCheckFailure(check: ProjectGithubCheck): boolean {
  return (
    check.status === "completed" &&
    check.conclusion !== null &&
    GITHUB_FAILURE_CHECK_CONCLUSIONS.has(check.conclusion)
  );
}

function prBadges(pr: { draft: boolean; merged: boolean; state: "open" | "closed" }): string[] {
  const badges: string[] = [];
  if (pr.draft) badges.push("Draft");
  if (pr.merged) badges.push("Merged");
  if (pr.state === "closed") badges.push("Closed");
  return badges;
}

export function ProjectGithubView({
  slug,
  state,
  data,
}: {
  slug: string;
  state: ProjectGithubPrState;
  data: ProjectGithubResponse;
}) {
  return (
    <div>
      <section style={{ marginBottom: "1.5rem" }}>
        <h2>Repository đã liên kết</h2>
        {data.repos.length === 0 ? (
          <p role="status">
            Project chưa liên kết repository GitHub. Liên kết bằng CLI admin (<code>admin repo link</code>)
          </p>
        ) : (
          <ul>
            {data.repos.map((repo) => (
              <li key={repo.id} data-testid={`repo-${repo.id}`}>
                <strong>{repo.fullName}</strong>
                {repo.private ? " · Private" : ""}
                {repo.archived ? " · Đã lưu trữ" : ""}
                {repo.removed ? (
                  <span
                    style={{
                      marginLeft: "0.5rem",
                      color: "#cf222e",
                      fontWeight: 600,
                    }}
                  >
                    Đã gỡ khỏi App
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.repos.length > 0 ? (
        <section>
          <h2>Pull Request</h2>
          <nav aria-label="Lọc trạng thái PR" style={{ marginBottom: "1rem" }}>
            {STATE_OPTIONS.map((opt) => {
              const active = state === opt.value;
              return (
                <Link
                  key={opt.value}
                  href={`/projects/${slug}/github?state=${opt.value}`}
                  aria-current={active ? "page" : undefined}
                  style={{
                    marginRight: "1rem",
                    fontWeight: active ? 700 : 400,
                  }}
                >
                  {opt.label}
                </Link>
              );
            })}
          </nav>

          {data.pulls.length === 0 ? (
            <p role="status">Không có Pull Request nào phù hợp với bộ lọc hiện tại.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>PR</th>
                  <th>Tiêu đề</th>
                  <th>Nhánh</th>
                  <th>SHA</th>
                  <th>Tác giả</th>
                  <th>Cập nhật</th>
                  <th>Tổng hợp</th>
                  <th>Chi tiết check</th>
                </tr>
              </thead>
              <tbody>
                {data.pulls.map((pr) => {
                  const safeUrl = safeGithubHtmlUrl(pr.htmlUrl);
                  const badges = prBadges(pr);
                  return (
                    <tr key={`${pr.repoId}-${pr.number}`} data-testid={`pr-${pr.repoId}-${pr.number}`}>
                      <td>
                        <div>
                          <strong>#{pr.number}</strong>
                        </div>
                        <div style={{ fontSize: "0.85em", color: "#57606a" }}>{pr.repoFullName}</div>
                        {safeUrl ? (
                          <div>
                            <a href={safeUrl} rel="noopener noreferrer" target="_blank">
                              Mở trên GitHub
                            </a>
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <span>{pr.title}</span>
                        {badges.length > 0 ? (
                          <div style={{ marginTop: "0.25rem", fontSize: "0.85em", color: "#57606a" }}>
                            {badges.join(" · ")}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <code>
                          {pr.headRef} → {pr.baseRef}
                        </code>
                      </td>
                      <td>
                        <code title={pr.headSha}>{pr.headSha.slice(0, 7)}</code>
                      </td>
                      <td>{pr.authorLogin ?? "—"}</td>
                      <td>
                        <time dateTime={pr.ghUpdatedAt}>{pr.ghUpdatedAt}</time>
                      </td>
                      <td
                        data-testid={`pr-${pr.repoId}-${pr.number}-summary`}
                        style={SUMMARY_STYLE[pr.summary]}
                      >
                        {SUMMARY_LABEL[pr.summary]}
                      </td>
                      <td>
                        {pr.checks.length === 0 && pr.statuses.length === 0 ? (
                          <span>—</span>
                        ) : (
                          <ul style={{ margin: 0, paddingLeft: "1.1rem" }}>
                            {pr.checks.map((c) => {
                              const failed = isCheckFailure(c);
                              const statusText = c.conclusion ? `${c.status} / ${c.conclusion}` : c.status;
                              const isUntrustedClaudeReview =
                                c.name === CLAUDE_REVIEW_CHECK_NAME && c.trusted !== true;
                              return (
                                <li
                                  key={c.id}
                                  data-check-failure={failed ? "true" : "false"}
                                  style={failed ? { color: "#cf222e", fontWeight: 600 } : undefined}
                                >
                                  <span>{c.name}</span>
                                  {c.appSlug ? <span> ({c.appSlug})</span> : null}
                                  <span>: {statusText}</span>
                                  {isUntrustedClaudeReview ? (
                                    <span
                                      data-testid={`check-untrusted-${c.id}`}
                                      style={{
                                        marginLeft: "0.35rem",
                                        padding: "0.05rem 0.3rem",
                                        backgroundColor: "#ffebe9",
                                        color: "#cf222e",
                                        border: "1px solid #cf222e",
                                        borderRadius: "3px",
                                        fontSize: "0.8em",
                                        fontWeight: 600,
                                      }}
                                    >
                                      Không tin cậy (App khác)
                                    </span>
                                  ) : null}
                                </li>
                              );
                            })}
                            {pr.statuses.map((s) => {
                              const failed = s.state === "failure" || s.state === "error";
                              return (
                                <li
                                  key={`status-${s.context}`}
                                  data-check-failure={failed ? "true" : "false"}
                                  style={failed ? { color: "#cf222e", fontWeight: 600 } : undefined}
                                >
                                  <span>{s.context}</span>
                                  <span>: {s.state}</span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </div>
  );
}
