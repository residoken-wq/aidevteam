import type { DocsDraft, Project } from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../../lib/server-api";
import { DocsDraftDetailView, DocsDraftsForbiddenView } from "../docs-drafts-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProjectDocsDraftDetailPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  if (!SLUG_RE.test(slug) || !UUID_RE.test(id)) notFound();

  const [me, project] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${encodeURIComponent(slug)}`),
  ]);
  if (project === null) notFound();

  if (!can(me, "docs_draft:read")) {
    return <DocsDraftsForbiddenView slug={slug} />;
  }

  const draft = await apiGet<DocsDraft>(
    `/projects/${encodeURIComponent(slug)}/docs-drafts/${encodeURIComponent(id)}`,
  );
  if (draft === null) notFound();

  return (
    <DocsDraftDetailView
      slug={slug}
      draft={draft}
      viewerGithubUserId={me?.githubUserId ?? null}
      canReview={can(me, "docs_draft:review")}
      canPublish={can(me, "docs_draft:publish")}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
