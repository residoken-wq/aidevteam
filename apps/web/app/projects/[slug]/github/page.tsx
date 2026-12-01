import type { Project, ProjectGithubPrState, ProjectGithubResponse } from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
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

  const me = await apiGet<Me>("/auth/me");
  const project = await apiGet<Project>(`/projects/${slug}`);
  if (project === null) notFound();

  const githubData = await apiGet<ProjectGithubResponse>(`/projects/${slug}/github?state=${state}`);

  return (
    <div>
      <p>
        <Link href="/projects">← Dự án</Link>
      </p>
      <h1>GitHub — {project.name} ({slug})</h1>
      <nav aria-label="Project tabs" style={{ marginBottom: "1rem" }}>
        <Link href={`/projects/${slug}/tasks`} style={{ marginRight: "1rem" }}>
          Task
        </Link>
        <Link href={`/projects/${slug}/planning`} style={{ marginRight: "1rem" }}>
          Kế hoạch
        </Link>
        <strong style={{ marginRight: "1rem" }}>GitHub</strong>
        {can(me, "project:assign") ? (
          <Link href={`/projects/${slug}/members`}>Thành viên dự án</Link>
        ) : null}
      </nav>

      {githubData === null ? (
        <p role="status">Bạn chưa có quyền xem dữ liệu GitHub của dự án này.</p>
      ) : (
        <ProjectGithubView slug={slug} state={state} data={githubData} />
      )}
    </div>
  );
}
