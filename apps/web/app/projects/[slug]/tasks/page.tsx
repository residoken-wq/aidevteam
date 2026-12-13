import type { Agent, Epic, Project, ProjectTaskDependencies, Sprint, Task, TaskDependencies, Worker } from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { homeCrumb } from "../../../../lib/nav";
import { PageHeader } from "../../../components/ui";
import { Board } from "./board";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function getSearchParam(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0]?.trim() || undefined;
  return typeof val === "string" ? val.trim() || undefined : undefined;
}

export default async function TasksPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();
  const sp = (await searchParams) ?? {};
  const epicFilter = getSearchParam(sp.epic);
  const sprintFilter = getSearchParam(sp.sprint);
  const priorityFilter = getSearchParam(sp.priority);
  const agentFilter = getSearchParam(sp.agent);
  const qFilter = getSearchParam(sp.q);
  const rawTask = getSearchParam(sp.task);
  const taskDrawerParam = rawTask ? parseInt(rawTask, 10) : undefined;
  const initialTaskNumber = Number.isInteger(taskDrawerParam) && taskDrawerParam! > 0 ? taskDrawerParam : undefined;

  const me = await apiGet<Me>("/auth/me");
  const project = await apiGet<Project>(`/projects/${slug}`);

  let tasksUrl = `/projects/${slug}/tasks?limit=500`;
  if (epicFilter) tasksUrl += `&epic=${encodeURIComponent(epicFilter)}`;
  if (sprintFilter) tasksUrl += `&sprint=${encodeURIComponent(sprintFilter)}`;

  const [data, epicsData, sprintsData] = await Promise.all([
    apiGet<{ items: Task[] }>(tasksUrl),
    apiGet<{ items: Epic[] }>(`/projects/${slug}/epics?limit=100`),
    apiGet<{ items: Sprint[] }>(`/projects/${slug}/sprints?limit=100`),
  ]);

  const epics = epicsData?.items ?? [];
  const sprints = sprintsData?.items ?? [];

  const canWrite = can(me, "task:write") && project !== null && project.archivedAt === null;
  const canDispatch = can(me, "dispatch:execute") && project !== null && project.archivedAt === null;
  const canReadAgents = can(me, "agent:read");
  const agents = canReadAgents
    ? ((await apiGet<{ items: Agent[] }>("/agents?limit=100"))?.items ?? []).filter((a) => a.enabled).map((a) => a.slug)
    : [];
  const workers = canDispatch
    ? ((await apiGet<{ items: Worker[] }>("/workers?limit=100"))?.items ?? [])
        .filter((w) => w.enabled && !w.archivedAt && (w.type === "mock" || w.type === "remote_coding"))
        .map((w) => ({ slug: w.slug, name: w.type === "remote_coding" ? `${w.name} (agent code thật)` : w.name }))
    : [];

  // One request for every edge of the project (not one per task), then group per task number.
  const depsMap: Record<number, TaskDependencies> = {};
  if (data?.items && data.items.length > 0) {
    const edges = (await apiGet<ProjectTaskDependencies>(`/projects/${encodeURIComponent(slug)}/task-dependencies`))?.items ?? [];
    const entry = (n: number): TaskDependencies => (depsMap[n] ??= { dependsOn: [], blockedBy: [], dependents: [] });
    for (const e of edges) {
      entry(e.task.number).dependsOn.push(e.dependsOn);
      if (e.dependsOn.status !== "DONE") entry(e.task.number).blockedBy.push(e.dependsOn);
      entry(e.dependsOn.number).dependents.push(e.task);
    }
  }

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[
          ...homeCrumb(me),
          { label: "Dự án", href: "/projects" },
          { label: project?.name ?? slug },
        ]}
        title={`Task — ${project?.name ?? slug}`}
        actions={
          <Link href="/projects" className="btn btn-secondary btn-sm">
            ← Dự án
          </Link>
        }
      />
      <nav aria-label="Project tabs" className="tabs">
        <strong>Task</strong>
        <Link href={`/projects/${slug}/planning`}>
          Kế hoạch
        </Link>
        <Link href={`/projects/${slug}/github`}>
          GitHub
        </Link>
        {can(me, "project:assign") ? (
          <Link href={`/projects/${slug}/members`}>Thành viên dự án</Link>
        ) : null}
      </nav>
      {data === null || project === null ? (
        <p role="status">Bạn chưa có quyền xem task của dự án này.</p>
      ) : (
        <>
          {project.archivedAt ? <p role="status">Dự án đã lưu trữ: chỉ xem, không sửa được.</p> : null}
          <Board
            projectSlug={slug}
            initial={data.items}
            initialDeps={depsMap}
            canWrite={canWrite}
            canDispatch={canDispatch}
            agents={agents}
            workers={workers}
            epics={epics}
            sprints={sprints}
            currentEpic={epicFilter}
            currentSprint={sprintFilter}
            currentPriority={priorityFilter}
            currentAgent={agentFilter}
            currentQ={qFilter}
            initialTaskNumber={initialTaskNumber}
          />
        </>
      )}
    </div>
  );
}
