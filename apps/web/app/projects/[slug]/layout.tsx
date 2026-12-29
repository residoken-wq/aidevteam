import type { Project } from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { homeCrumb } from "../../../lib/nav";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { PageHeader } from "../../components/ui";
import { ProjectTabs } from "./project-tabs";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const [me, project] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${slug}`),
  ]);
  if (project === null) notFound();

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[
          ...homeCrumb(me),
          { label: "Dự án", href: "/projects" },
          { label: project.name },
        ]}
        title={project.name}
        subtitle={
          <>
            Mã dự án: <code>{slug}</code>
            {project.archivedAt ? " · Đã lưu trữ" : ""}
          </>
        }
        actions={
          <Link href="/projects" className="btn btn-secondary btn-sm">
            ← Dự án
          </Link>
        }
      />
      <ProjectTabs
        slug={slug}
        canReadTasks={can(me, "task:read")}
        canReadWorkers={can(me, "worker:read")}
        canAssign={can(me, "project:assign")}
        canReadDocsDrafts={can(me, "docs_draft:read")}
      />
      {children}
    </div>
  );
}
