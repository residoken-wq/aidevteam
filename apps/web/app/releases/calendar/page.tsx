import {
  getCurrentMonthInTimezone,
  ProjectSlugSchema,
  resolveReleaseCalendarMonth,
  type Project,
  type ReleaseCalendarResponse,
} from "@aidevteam/contracts";
import { resolveOrgTimezone } from "../../../lib/datetime";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { ReleaseCalendarView } from "./calendar-view";

export const dynamic = "force-dynamic";

export default async function ReleaseCalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const rawMonth = typeof sp.month === "string" && sp.month.trim() ? sp.month.trim() : undefined;
  const rawProject = typeof sp.project === "string" ? sp.project.trim() : "";

  const me = await apiGet<Me>("/auth/me");
  const orgTimezone = resolveOrgTimezone(me?.activeOrg?.timezone);
  const currentMonth = getCurrentMonthInTimezone(orgTimezone);
  const resolvedMonth = resolveReleaseCalendarMonth(rawMonth, new Date(), orgTimezone);
  const projectsRes = can(me, "project:read")
    ? await apiGet<{ items: Project[] }>("/projects")
    : null;
  const projects = projectsRes?.items ?? [];

  if (!resolvedMonth.ok) {
    return (
      <ReleaseCalendarView
        data={null}
        month={currentMonth}
        currentMonth={currentMonth}
        selectedProject=""
        projects={projects}
        orgSlug={me?.activeOrg?.slug ?? null}
        invalidQueryError={
          resolvedMonth.code === "invalid_month_format"
            ? "Định dạng tháng không hợp lệ (cần YYYY-MM)."
            : "Tháng nằm ngoài phạm vi 24 tháng gần nhất theo múi giờ của tổ chức."
        }
      />
    );
  }

  if (rawProject && !ProjectSlugSchema.safeParse(rawProject).success) {
    return (
      <ReleaseCalendarView
        data={null}
        month={resolvedMonth.month}
        currentMonth={currentMonth}
        selectedProject=""
        projects={projects}
        orgSlug={me?.activeOrg?.slug ?? null}
        invalidQueryError="Slug dự án không hợp lệ."
      />
    );
  }

  const queryParams = new URLSearchParams();
  if (rawMonth) queryParams.set("month", resolvedMonth.month);
  if (rawProject) queryParams.set("project", rawProject);
  const qs = queryParams.toString();

  const data = await apiGet<ReleaseCalendarResponse>(
    `/releases/calendar${qs ? `?${qs}` : ""}`,
  );

  return (
    <ReleaseCalendarView
      data={data}
      month={resolvedMonth.month}
      currentMonth={currentMonth}
      selectedProject={rawProject}
      projects={projects}
      orgSlug={me?.activeOrg?.slug ?? null}
    />
  );
}
