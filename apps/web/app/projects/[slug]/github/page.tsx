import type { Project, ProjectGithubPrState, ProjectGithubResponse } from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet } from "../../../../lib/server-api";
import { ProjectGithubView } from "./github-view";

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

  const project = await apiGet<Project>(`/projects/${slug}`);
  if (project === null) notFound();

  const githubData = await apiGet<ProjectGithubResponse>(`/projects/${slug}/github?state=${state}`);

  return (
    <div className="stack">
      <h2>GitHub — {project.name} ({slug})</h2>

      {githubData === null ? (
        <p role="status">Bạn chưa có quyền xem dữ liệu GitHub của dự án này.</p>
      ) : (
        <ProjectGithubView slug={slug} state={state} data={githubData} />
      )}
    </div>
  );
}
