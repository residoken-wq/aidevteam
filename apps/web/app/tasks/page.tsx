import type { Agent, Project, ProjectStatsResponse, TaskSearchResponse } from "@aidevteam/contracts";
import { TASK_PRIORITIES, TASK_STATUSES } from "@aidevteam/contracts";
import Link from "next/link";
import { apiGet, can, type Me } from "../../lib/server-api";
import { homeCrumb } from "../../lib/nav";
import { formatDateTime } from "../../lib/datetime";
import { GuidedEmptyState } from "../../lib/empty-state";
import { PageHeader, TableWrap } from "../components/ui";
import { FilterToolbar } from "../components/filter-toolbar";

export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function TasksSearchPage({ searchParams }: PageProps) {
  const params = await searchParams;

  const q = typeof params.q === "string" ? params.q : "";
  const project = typeof params.project === "string" ? params.project : "";
  const agent = typeof params.agent === "string" ? params.agent : "";
  const priority = typeof params.priority === "string" ? params.priority : "";

  // Normalize status filter into string array
  let selectedStatuses: string[] = [];
  if (Array.isArray(params.status)) {
    selectedStatuses = params.status.flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  } else if (typeof params.status === "string" && params.status) {
    selectedStatuses = params.status.split(",").map((s) => s.trim()).filter(Boolean);
  }

  const limit = typeof params.limit === "string" && !Number.isNaN(Number(params.limit)) ? Math.max(1, Math.min(100, Number(params.limit))) : 50;
  const offset = typeof params.offset === "string" && !Number.isNaN(Number(params.offset)) ? Math.max(0, Number(params.offset)) : 0;

  // Build backend search query URL
  const queryParts: string[] = [];
  if (q.trim()) queryParts.push(`q=${encodeURIComponent(q.trim())}`);
  if (project.trim()) queryParts.push(`project=${encodeURIComponent(project.trim())}`);
  if (agent.trim()) queryParts.push(`agent=${encodeURIComponent(agent.trim())}`);
  if (priority.trim()) queryParts.push(`priority=${encodeURIComponent(priority.trim())}`);
  for (const st of selectedStatuses) {
    queryParts.push(`status=${encodeURIComponent(st)}`);
  }
  queryParts.push(`limit=${limit}`);
  queryParts.push(`offset=${offset}`);

  const me = await apiGet<Me>("/auth/me");
  const canReadTask = can(me, "task:read");
  const canReadProject = can(me, "project:read");
  const canReadAgent = can(me, "agent:read");

  const [searchResults, statsResults, projectsList, agentsList] = await Promise.all([
    canReadTask ? apiGet<TaskSearchResponse>(`/tasks/search?${queryParts.join("&")}`) : null,
    canReadProject ? apiGet<ProjectStatsResponse>("/stats/projects") : null,
    canReadProject ? apiGet<{ items: Project[] }>("/projects") : null,
    canReadAgent ? apiGet<{ items: Agent[] }>("/agents") : null,
  ]);

  // Helper for pagination links preserving current search params
  const buildPageUrl = (newOffset: number) => {
    const pageParams = new URLSearchParams();
    if (q.trim()) pageParams.set("q", q.trim());
    if (project.trim()) pageParams.set("project", project.trim());
    if (agent.trim()) pageParams.set("agent", agent.trim());
    if (priority.trim()) pageParams.set("priority", priority.trim());
    for (const st of selectedStatuses) {
      pageParams.append("status", st);
    }
    pageParams.set("limit", String(limit));
    pageParams.set("offset", String(newOffset));
    return `/tasks?${pageParams.toString()}`;
  };

  const total = searchResults?.total ?? 0;
  const hasPrev = offset > 0;
  const prevOffset = Math.max(0, offset - limit);
  const hasNext = offset + limit < total;
  const nextOffset = offset + limit;

  const activeFilterCount =
    (q.trim() ? 1 : 0) +
    (project.trim() ? 1 : 0) +
    (agent.trim() ? 1 : 0) +
    (priority.trim() ? 1 : 0) +
    selectedStatuses.length;

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[...homeCrumb(me), { label: "Tìm task" }]}
        title={`Tìm task${me?.activeOrg ? ` — ${me.activeOrg.slug}` : ""}`}
        subtitle="Tra cứu và lọc task theo dự án, trạng thái, độ ưu tiên hoặc agent."
      />

      {/* 1. Khối thống kê theo project */}
      <section data-testid="project-stats-section" className="section-block">
        <h2>Thống kê task theo dự án</h2>
        {statsResults === null ? (
          <p role="status">Bạn chưa có quyền xem thống kê dự án.</p>
        ) : statsResults.items.length === 0 ? (
          <p>Chưa có dự án nào.</p>
        ) : (
            <TableWrap label="Thống kê task theo dự án" responsive>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Dự án</th>
                    <th scope="col" className="num col-secondary">BACKLOG</th>
                    <th scope="col" className="num col-secondary">TODO</th>
                    <th scope="col" className="num">IN_PROGRESS</th>
                    <th scope="col" className="num">IN_REVIEW</th>
                    <th scope="col" className="num">DONE</th>
                    <th scope="col" className="num col-secondary">CANCELLED</th>
                    <th scope="col" className="num">Tổng</th>
                  </tr>
                </thead>
                <tbody>
                  {statsResults.items.map((ps) => (
                    <tr key={ps.projectSlug} data-testid={`stats-row-${ps.projectSlug}`}>
                      <td data-label="Dự án">
                        <Link href={`/projects/${ps.projectSlug}/tasks`} title={`Xem Kanban dự án ${ps.projectName}`}>
                          {ps.projectName} ({ps.projectSlug})
                        </Link>
                      </td>
                      <td data-label="BACKLOG" className="num col-secondary">{ps.counts.BACKLOG}</td>
                      <td data-label="TODO" className="num col-secondary">{ps.counts.TODO}</td>
                      <td data-label="IN_PROGRESS" className="num">{ps.counts.IN_PROGRESS}</td>
                      <td data-label="IN_REVIEW" className="num">{ps.counts.IN_REVIEW}</td>
                      <td data-label="DONE" className="num">{ps.counts.DONE}</td>
                      <td data-label="CANCELLED" className="num col-secondary">{ps.counts.CANCELLED}</td>
                      <td data-label="Tổng" className="num">
                        <strong>{ps.total}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
        )}
      </section>

      {/* 2. Form lọc task */}
      <section className="section-block card">
        <h2>Bộ lọc tìm kiếm</h2>
        <FilterToolbar activeCount={activeFilterCount} testId="tasks-filter-toolbar">
          <form method="GET" action="/tasks" role="search" aria-label="Tìm kiếm task" data-testid="task-search-form" className="stack">
          <div className="field">
            <label htmlFor="search-q" className="font-bold">
              Từ khóa tiêu đề:
            </label>
            <input
              id="search-q"
              type="text"
              name="q"
              defaultValue={q}
              maxLength={100}
              placeholder="Nhập tiêu đề cần tìm..."
              className="input-md"
            />
          </div>

          <div className="cluster">
            <div className="field">
              <label htmlFor="search-project" className="font-bold">
                Dự án:
              </label>
              <select id="search-project" name="project" defaultValue={project} className="input-md">
                <option value="">Tất cả dự án</option>
                {projectsList?.items.map((p) => (
                  <option key={p.slug} value={p.slug}>
                    {p.name} ({p.slug})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="search-agent" className="font-bold">
                Agent:
              </label>
              <select id="search-agent" name="agent" defaultValue={agent} className="input-md">
                <option value="">Tất cả agent</option>
                <option value="none">Chưa phân công (none)</option>
                {agentsList?.items.map((a) => (
                  <option key={a.slug} value={a.slug}>
                    {a.name} ({a.slug})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="search-priority" className="font-bold">
                Mức ưu tiên:
              </label>
              <select id="search-priority" name="priority" defaultValue={priority} className="input-md">
                <option value="">Tất cả</option>
                {TASK_PRIORITIES.map((pr) => (
                  <option key={pr} value={pr}>
                    {pr}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <fieldset>
            <legend>Trạng thái:</legend>
            <div className="cluster">
              {TASK_STATUSES.map((st) => (
                <label key={st} htmlFor={`status-${st}`} className="check-label">
                  <input
                    id={`status-${st}`}
                    type="checkbox"
                    name="status"
                    value={st}
                    defaultChecked={selectedStatuses.includes(st)}
                    data-testid={`status-checkbox-${st}`}
                  />
                  {st}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="cluster">
            <button type="submit" data-testid="search-submit-btn" className="btn-primary">
              Lọc kết quả
            </button>
            <Link href="/tasks" data-testid="search-reset-link" className="btn btn-secondary">
              Xóa bộ lọc
            </Link>
          </div>
        </form>
        </FilterToolbar>
      </section>

      {/* 3. Bảng kết quả + phân trang */}
      <section data-testid="task-search-results">
        <h2>Kết quả tìm kiếm</h2>
        {searchResults === null ? (
          <p role="status">Bạn chưa có quyền tìm kiếm task trong tổ chức này.</p>
        ) : (
          <>
            <p data-testid="search-total-count">
              Tổng số task tìm thấy: <strong className="tabular-nums">{searchResults.total}</strong>
            </p>

            {searchResults.items.length === 0 ? (
              activeFilterCount > 0 ? (
                <GuidedEmptyState
                  title="Không tìm thấy task nào phù hợp."
                  description="Thử thay đổi bộ lọc hoặc xóa điều kiện tìm kiếm để xem tất cả task."
                  actionHref="/tasks"
                  actionLabel="Xóa bộ lọc"
                  canAction
                />
              ) : (
                <GuidedEmptyState
                  testId="empty-tasks"
                  title="Chưa có task nào."
                  description="Tạo task trong một dự án để bắt đầu lập kế hoạch và giao việc cho agent."
                  readonlyDescription="Chưa có task nào trong tổ chức này."
                  actionHref="/projects"
                  actionLabel="Đi tới dự án"
                  canAction={canReadProject}
                />
              )
            ) : (
                <TableWrap label="Kết quả tìm kiếm task" responsive>
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Dự án</th>
                        <th scope="col">Mã</th>
                        <th scope="col">Tiêu đề</th>
                        <th scope="col">Trạng thái</th>
                        <th scope="col">Ưu tiên</th>
                        <th scope="col">Agent</th>
                        <th scope="col" className="col-secondary">Cập nhật</th>
                      </tr>
                    </thead>
                    <tbody>
                      {searchResults.items.map((t) => (
                        <tr key={`${t.projectSlug}-${t.number}`} data-testid={`task-row-${t.projectSlug}-${t.number}`}>
                          <td data-label="Dự án">
                            <Link href={`/projects/${t.projectSlug}/tasks`}>{t.projectName}</Link>
                          </td>
                          <td data-label="Mã">
                            <Link href={`/projects/${t.projectSlug}/tasks/${t.number}`} title={`Xem task #${t.number}`}>
                              #{t.number}
                            </Link>
                          </td>
                          <td data-label="Tiêu đề">{t.title}</td>
                          <td data-label="Trạng thái">{t.status}</td>
                          <td data-label="Ưu tiên">{t.priority}</td>
                          <td data-label="Agent">{t.agentSlug ?? "—"}</td>
                          <td data-label="Cập nhật" className="col-secondary">{formatDateTime(t.updatedAt, me?.activeOrg?.timezone)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
            )}

            {/* Phân trang */}
            {total > limit ? (
              <nav aria-label="Phân trang kết quả tìm kiếm" className="pagination-nav">
                {hasPrev ? (
                  <Link href={buildPageUrl(prevOffset)} data-testid="prev-page-link">
                    ← Trang trước
                  </Link>
                ) : (
                  <span className="muted">← Trang trước</span>
                )}
                <span className="tabular-nums">
                  Hiển thị {offset + 1}–{Math.min(offset + limit, total)} trên {total}
                </span>
                {hasNext ? (
                  <Link href={buildPageUrl(nextOffset)} data-testid="next-page-link">
                    Trang sau →
                  </Link>
                ) : (
                  <span className="muted">Trang sau →</span>
                )}
              </nav>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
