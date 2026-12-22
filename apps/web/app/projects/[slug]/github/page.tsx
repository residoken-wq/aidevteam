import type {
  LinkableGithubReposResponse,
  Project,
  ProjectGithubConnectionStatus,
  ProjectGithubPrState,
  ProjectGithubResponse,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { ProjectGithubView } from "./github-view";
import { ProjectGithubRepoManager } from "./repo-link-controls";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function parseStateParam(val: string | string[] | undefined): ProjectGithubPrState {
  const raw = Array.isArray(val) ? val[0] : val;
  if (raw === "closed" || raw === "all" || raw === "open") return raw;
  return "open";
}

export default async function ProjectGithubPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const sp = (await searchParams) ?? {};
  const state = parseStateParam(sp.state);

  const [me, project] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${slug}`),
  ]);
  if (project === null) notFound();

  const canLinkRepo = can(me, "project:repo_link");
  const [githubData, linkableData, statusData] = await Promise.all([
    apiGet<ProjectGithubResponse>(`/projects/${slug}/github?state=${state}`),
    canLinkRepo
      ? apiGet<LinkableGithubReposResponse>(`/projects/${slug}/github/linkable-repos`)
      : Promise.resolve(null),
    canLinkRepo
      ? apiGet<ProjectGithubConnectionStatus>(`/projects/${slug}/github/status`)
      : Promise.resolve(null),
  ]);

  return (
    <div className="stack">
      <h2>GitHub — {project.name} ({slug})</h2>

      {githubData === null ? (
        <p role="status">Bạn chưa có quyền xem dữ liệu GitHub của dự án này.</p>
      ) : canLinkRepo ? (
        <>
          <ProjectGithubRepoManager
            slug={slug}
            linkedRepos={githubData.repos}
            linkableRepos={linkableData?.repos ?? []}
            initialStatus={statusData}
            timezone={me?.activeOrg?.timezone}
          />
          <ProjectGithubView slug={slug} state={state} data={githubData} hideReposSection />
        </>
      ) : (
        <ProjectGithubView slug={slug} state={state} data={githubData} />
      )}
    </div>
  );
}
