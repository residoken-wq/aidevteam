import {
  buildCalendarMonthGrid,
  RELEASE_CALENDAR_DISPLAY_NOTE,
  RELEASE_CALENDAR_MONTH_WINDOW,
  shiftReleaseCalendarMonth,
  type Project,
  type ReleaseCalendarDay,
  type ReleaseCalendarResponse,
} from "@aidevteam/contracts";
import Link from "next/link";

function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return y! * 12 + (m! - 1);
}

function buildCalendarHref(month: string, project: string): string {
  const params = new URLSearchParams();
  params.set("month", month);
  if (project) {
    params.set("project", project);
  }
  return `/releases/calendar?${params.toString()}`;
}

export interface ReleaseCalendarViewProps {
  data: ReleaseCalendarResponse | null;
  month: string;
  currentMonth: string;
  selectedProject: string;
  projects: readonly Project[];
  orgSlug: string | null;
  invalidQueryError?: string | null;
}

export function ReleaseCalendarView({
  data,
  month,
  currentMonth,
  selectedProject,
  projects,
  orgSlug,
  invalidQueryError = null,
}: ReleaseCalendarViewProps) {
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : currentMonth;
  const currentIdx = monthIndex(currentMonth);
  const selectedIdx = monthIndex(validMonth);
  const prevMonth = shiftReleaseCalendarMonth(validMonth, -1);
  const nextMonth = shiftReleaseCalendarMonth(validMonth, 1);
  const canGoPrev =
    currentIdx - (selectedIdx - 1) < RELEASE_CALENDAR_MONTH_WINDOW &&
    selectedIdx - 1 <= currentIdx;
  const canGoNext =
    selectedIdx + 1 <= currentIdx &&
    currentIdx - (selectedIdx + 1) < RELEASE_CALENDAR_MONTH_WINDOW;

  const daysByDate = new Map<string, ReleaseCalendarDay>();
  for (const day of data?.days ?? []) {
    daysByDate.set(day.date, day);
  }
  const weeks = buildCalendarMonthGrid(validMonth);

  return (
    <div>
      <p style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
        <Link href="/approvals">← Duyệt release</Link>
        <Link href="/">Trang chủ</Link>
      </p>

      <h1>Lịch release &amp; approval {orgSlug ? `— ${orgSlug}` : ""}</h1>

      <p
        role="status"
        data-testid="release-calendar-note"
        style={{
          border: "1px solid #d0d7de",
          backgroundColor: "#f6f8fa",
          borderRadius: "6px",
          padding: "0.75rem 1rem",
        }}
      >
        <strong>{RELEASE_CALENDAR_DISPLAY_NOTE}</strong>
      </p>

      {invalidQueryError ? (
        <section role="alert" data-testid="release-calendar-invalid-query">
          <p>{invalidQueryError}</p>
          <p>
            <Link href="/releases/calendar">Quay về tháng hiện tại ({currentMonth})</Link>
          </p>
        </section>
      ) : data === null ? (
        <p role="status">
          Bạn chưa có quyền xem lịch release trong tổ chức này (cần quyền{" "}
          <code>approval:read</code>).
        </p>
      ) : (
        <>
          <nav
            aria-label="Chuyển tháng"
            style={{
              display: "flex",
              gap: "1rem",
              alignItems: "center",
              flexWrap: "wrap",
              margin: "1rem 0",
            }}
          >
            {canGoPrev ? (
              <Link
                href={buildCalendarHref(prevMonth, selectedProject)}
                data-testid="calendar-prev-month"
              >
                ← Tháng trước ({prevMonth})
              </Link>
            ) : (
              <span aria-disabled="true">← Tháng trước (ngoài phạm vi 24 tháng)</span>
            )}
            <strong>
              Tháng {data.month} ({data.timezone})
            </strong>
            {canGoNext ? (
              <Link
                href={buildCalendarHref(nextMonth, selectedProject)}
                data-testid="calendar-next-month"
              >
                Tháng sau ({nextMonth}) →
              </Link>
            ) : (
              <span aria-disabled="true">Tháng sau →</span>
            )}
          </nav>

          <form
            method="get"
            action="/releases/calendar"
            data-testid="calendar-project-filter"
            style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginBottom: "1rem", flexWrap: "wrap" }}
          >
            <input type="hidden" name="month" value={data.month} />
            <label htmlFor="calendar-project-select">
              <strong>Dự án:</strong>
            </label>
            <select
              id="calendar-project-select"
              name="project"
              defaultValue={selectedProject}
            >
              <option value="">Tất cả dự án</option>
              {projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name} ({p.slug})
                </option>
              ))}
            </select>
            <button type="submit">Lọc</button>
            {selectedProject ? (
              <Link href={`/releases/calendar?month=${encodeURIComponent(data.month)}`}>
                Xóa lọc dự án
              </Link>
            ) : null}
          </form>

          <table
            data-testid="release-calendar-grid"
            style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}
          >
            <thead>
              <tr>
                <th scope="col">Thứ 2</th>
                <th scope="col">Thứ 3</th>
                <th scope="col">Thứ 4</th>
                <th scope="col">Thứ 5</th>
                <th scope="col">Thứ 6</th>
                <th scope="col">Thứ 7</th>
                <th scope="col">Chủ nhật</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((week, wIdx) => (
                <tr key={wIdx}>
                  {week.map((cell, cIdx) => {
                    if (!cell.date) {
                      return (
                        <td
                          key={`blank-${wIdx}-${cIdx}`}
                          style={{ border: "1px solid #d0d7de", padding: "0.5rem", backgroundColor: "#fafbfc", verticalAlign: "top" }}
                        />
                      );
                    }
                    const day = daysByDate.get(cell.date);
                    return (
                      <td
                        key={cell.date}
                        data-testid={`calendar-day-${cell.date}`}
                        style={{
                          border: "1px solid #d0d7de",
                          padding: "0.5rem",
                          verticalAlign: "top",
                          minHeight: "96px",
                        }}
                      >
                        <div>
                          <strong>{cell.dayOfMonth}</strong>{" "}
                          <small>
                            <code>{cell.date}</code>
                          </small>
                        </div>

                        {day ? (
                          <ul style={{ margin: "0.35rem 0 0", paddingLeft: "1.1rem", fontSize: "0.875rem" }}>
                            {day.trains.map((t, i) => (
                              <li key={`train-${t.project_slug}-${t.train_date}-${i}`}>
                                <Link href="/approvals">
                                  Train: {t.project_slug} ({t.state})
                                </Link>
                              </li>
                            ))}
                            {day.manifests.map((m, i) => (
                              <li key={`manifest-${m.project_slug}-${m.digest}-${i}`}>
                                <Link href="/approvals">
                                  Manifest: {m.project_slug} v{m.release_version} ({m.kind})
                                </Link>
                              </li>
                            ))}
                            {day.approvals.map((a, i) => (
                              <li key={`approval-${a.project_slug}-${a.release_manifest_digest}-${a.environment}-${i}`}>
                                <Link href="/approvals">
                                  Approval: {a.project_slug} [{a.environment}] {a.decision} (#{a.approver_github_user_id})
                                </Link>
                              </li>
                            ))}
                            {day.hotfixes.map((h, i) => (
                              <li key={`hotfix-${h.project_slug}-${h.incident_id}-${i}`}>
                                <Link href={`/projects/${encodeURIComponent(h.project_slug)}/tasks`}>
                                  Hotfix: {h.incident_id} ({h.severity} · {h.state})
                                </Link>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
