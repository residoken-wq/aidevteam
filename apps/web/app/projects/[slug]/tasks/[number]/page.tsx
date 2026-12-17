import type {
  Project,
  Run,
  Task,
  TaskActivityResponse,
  TaskContractResponse,
  TaskDependencies,
  TaskPrReviewsResponse,
  TaskPullRequestsResponse,
  Worker,
} from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../../lib/server-api";
import { TaskDetailView } from "./task-detail";
import { TaskActivityView } from "./task-activity";

export const dynamic = "force-dynamic";

const NUMBER_RE = /^[1-9][0-9]{0,8}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export default async function TaskDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; number: string }>;
  searchParams?: Promise<{ contractError?: string }>;
}) {
  const { slug, number: numberStr } = await params;
  const sp = searchParams ? await searchParams : {};
  const initialContractError =
    typeof sp.contractError === "string" && sp.contractError.trim().length > 0
      ? sp.contractError.trim()
      : null;
  if (!SLUG_RE.test(slug) || !NUMBER_RE.test(numberStr)) notFound();

  const me = await apiGet<Me>("/auth/me");
  if (!can(me, "task:read")) {
    return (
      <div className="stack">
        <p>
          <Link href={`/projects/${encodeURIComponent(slug)}/tasks`}>← Task dự án</Link>
        </p>
        <p role="status">Bạn chưa có quyền xem task này.</p>
      </div>
    );
  }

  const project = await apiGet<Project>(`/projects/${slug}`);
  const task = await apiGet<Task>(`/projects/${encodeURIComponent(slug)}/tasks/${numberStr}`);
  const deps = await apiGet<TaskDependencies>(`/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/dependencies`);
  const pullRequests = await apiGet<TaskPullRequestsResponse>(
    `/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/pull-requests`,
  );
  const prReviews = await apiGet<TaskPrReviewsResponse>(
    `/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/reviews`,
  );
  const activity = await apiGet<TaskActivityResponse>(`/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/activity`);
  const contractData = await apiGet<TaskContractResponse>(
    `/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/contract`,
  );
  const runsData = can(me, "run:read")
    ? await apiGet<{ items: Run[] }>(`/projects/${encodeURIComponent(slug)}/tasks/${numberStr}/runs`)
    : null;

  if (project === null || task === null || deps === null) notFound();

  const canWrite = can(me, "task:write") && project.archivedAt === null;
  const canDispatch = can(me, "dispatch:execute") && project.archivedAt === null;
  const roles = me?.activeOrg?.roles ?? [];
  const canRequestPrReview = roles.includes("org_admin") || roles.includes("maintainer");
  const workers = canDispatch
    ? ((await apiGet<{ items: Worker[] }>("/workers?limit=100"))?.items ?? [])
        .filter(
          (w) =>
            w.enabled &&
            !w.archivedAt &&
            (w.type === "mock" || w.type === "remote_coding") &&
            (w.projectSlug === null || w.projectSlug === slug),
        )
        .map((w) => ({
          slug: w.slug,
          name: w.type === "remote_coding" ? `${w.name} (agent code thật)` : w.name,
          type: w.type,
        }))
    : [];

  return (
    <div className="stack">
      <p>
        <Link href={`/projects/${encodeURIComponent(slug)}/tasks`}>← Task dự án</Link>
      </p>
      <h1>Task #{numberStr} — {task.title}</h1>
      <TaskDetailView
        projectSlug={slug}
        task={task}
        initialDeps={deps}
        initialPullRequests={pullRequests?.items ?? []}
        initialPrReviews={prReviews?.items ?? []}
        initialFixLoops={prReviews?.fixLoops ?? []}
        claudePrReviewEnabled={prReviews?.claudePrReviewEnabled ?? false}
        githubChecksPublishEnabled={prReviews?.githubChecksPublishEnabled ?? false}
        canRequestPrReview={canRequestPrReview}
        canDispatch={canDispatch}
        workers={workers}
        contract={contractData?.contract ?? null}
        initialContractError={initialContractError}
        latestRun={runsData?.items?.[0] ?? null}
        canWrite={canWrite}
      />
      <hr className="mt-4 mb-4" />
      <TaskActivityView
        projectSlug={slug}
        taskNumber={task.number}
        initialActivity={activity ?? { items: [], limit: 50, offset: 0 }}
        canWrite={canWrite}
      />
    </div>
  );
}
