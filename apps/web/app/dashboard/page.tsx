import type {
  Dashboard,
  OwnerInboxResponse,
  PendingReleasesResponse,
  Project,
  ProjectGithubResponse,
  TaskSearchResponse,
} from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../lib/server-api";
import { DashboardView } from "./dashboard-view";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const me = await apiGet<Me>("/auth/me");
  const canReadProject = can(me, "project:read");
  const canReadTask = can(me, "task:read");

  const [data, ownerInbox, pendingReleases, projectsList, tasksSearch] = await Promise.all([
    apiGet<Dashboard>("/dashboard"),
    apiGet<OwnerInboxResponse>("/owner-inbox"),
    can(me, "approval:read")
      ? apiGet<PendingReleasesResponse>("/approvals/pending-releases")
      : Promise.resolve(null),
    canReadProject ? apiGet<{ items: Project[] }>("/projects?limit=1") : Promise.resolve(null),
    canReadTask ? apiGet<TaskSearchResponse>("/tasks/search?limit=100") : Promise.resolve(null),
  ]);

  const firstProjectSlug = projectsList?.items[0]?.slug ?? null;
  const githubData =
    canReadProject && firstProjectSlug
      ? await apiGet<ProjectGithubResponse>(`/projects/${firstProjectSlug}/github?state=open&limit=1`)
      : null;

  const githubReposCount = githubData
    ? githubData.repos.filter((r) => !r.removed).length
    : null;
  const hasAssignedTask = tasksSearch
    ? tasksSearch.items.some((t) => t.agentSlug !== null)
    : null;

  return (
    <DashboardView
      me={me}
      data={data}
      ownerInbox={ownerInbox}
      pendingReleases={pendingReleases}
      firstProjectSlug={firstProjectSlug}
      githubReposCount={githubReposCount}
      hasAssignedTask={hasAssignedTask}
    />
  );
}
