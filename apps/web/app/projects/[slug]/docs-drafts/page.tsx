import {
  DocsDraftStateSchema,
  type DocsDraftListResponse,
  type DocsDraftState,
  type Project,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { DocsDraftsForbiddenView, DocsDraftsListView } from "./docs-drafts-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function getSearchParam(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0]?.trim() || undefined;
  return typeof val === "string" ? val.trim() || undefined : undefined;
}

export default async function ProjectDocsDraftsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const sp = (await searchParams) ?? {};
  const parsedState = DocsDraftStateSchema.safeParse(getSearchParam(sp.state));
  const stateFilter: DocsDraftState | "" = parsedState.success ? parsedState.data : "";

  const [me, project] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${encodeURIComponent(slug)}`),
  ]);
  if (project === null) notFound();

  if (!can(me, "docs_draft:read")) {
    return <DocsDraftsForbiddenView slug={slug} />;
  }

  const query = new URLSearchParams({ limit: "50" });
  if (stateFilter) query.set("state", stateFilter);

  const draftsRes = await apiGet<DocsDraftListResponse>(
    `/projects/${encodeURIComponent(slug)}/docs-drafts?${query.toString()}`,
  );
  if (draftsRes === null) {
    return <DocsDraftsForbiddenView slug={slug} />;
  }

  return (
    <DocsDraftsListView
      slug={slug}
      projectName={project.name}
      drafts={draftsRes.items}
      stateFilter={stateFilter}
      canGenerate={can(me, "docs_draft:generate")}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
