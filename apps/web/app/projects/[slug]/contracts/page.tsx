import type {
  Project,
  ProjectContractStatusFilter,
  ProjectContractsResponse,
} from "@aidevteam/contracts";
import { ProjectContractStatusFilterSchema } from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { ContractsView } from "./contracts-view";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function getSearchParam(val: string | string[] | undefined): string | undefined {
  if (Array.isArray(val)) return val[0]?.trim() || undefined;
  return typeof val === "string" ? val.trim() || undefined : undefined;
}

export default async function ProjectContractsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const sp = (await searchParams) ?? {};
  const parsedStatus = ProjectContractStatusFilterSchema.safeParse(getSearchParam(sp.status));
  const initialStatus: ProjectContractStatusFilter = parsedStatus.success
    ? parsedStatus.data
    : "pending";

  const [me, project, contractsData] = await Promise.all([
    apiGet<Me>("/auth/me"),
    apiGet<Project>(`/projects/${encodeURIComponent(slug)}`),
    apiGet<ProjectContractsResponse>(
      `/projects/${encodeURIComponent(slug)}/contracts?status=${encodeURIComponent(initialStatus)}&limit=50`,
    ),
  ]);

  if (project === null) notFound();

  const roles = me?.activeOrg?.roles ?? [];
  const canApprove =
    can(me, "task:write") &&
    (roles.includes("org_admin") || roles.includes("maintainer")) &&
    project.archivedAt === null;

  return (
    <div className="stack">
      <h2>Hợp đồng — {project.name}</h2>
      {contractsData === null ? (
        <p role="status">Bạn chưa có quyền xem hợp đồng của dự án này.</p>
      ) : (
        <>
          {project.archivedAt ? (
            <p role="status" className="muted">
              Dự án đã lưu trữ: chỉ xem, không duyệt hoặc huỷ duyệt được.
            </p>
          ) : null}
          <ContractsView
            slug={slug}
            initial={contractsData}
            initialStatus={initialStatus}
            canApprove={canApprove}
            timezone={me?.activeOrg?.timezone}
          />
        </>
      )}
    </div>
  );
}
