import { PortfolioQuerySchema, type PortfolioResponse, type PortfolioWindow } from "@aidevteam/contracts";
import { apiGet, type Me } from "../../lib/server-api";
import { PortfolioView, type PortfolioProjectOption } from "./portfolio-view";

export const dynamic = "force-dynamic";

export default async function PortfolioPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const parsed = PortfolioQuerySchema.safeParse({
    ...(sp.window !== undefined ? { window: sp.window } : {}),
    ...(sp.project !== undefined ? { project: sp.project } : {}),
  });

  const me = await apiGet<Me>("/auth/me");

  if (!parsed.success) {
    const fallbackWindow: PortfolioWindow = sp.window === "30d" ? "30d" : "7d";
    return (
      <PortfolioView
        data={null}
        availableProjects={[]}
        selectedWindow={fallbackWindow}
        selectedProjects={[]}
        orgSlug={me?.activeOrg?.slug ?? null}
        timezone={me?.activeOrg?.timezone}
        invalidQueryError="Tham số lọc không hợp lệ (cửa sổ chỉ nhận 7d hoặc 30d; tối đa 20 dự án)."
      />
    );
  }

  const { window, project } = parsed.data;
  const qs = new URLSearchParams();
  qs.set("window", window);
  for (const slug of project) {
    qs.append("project", slug);
  }

  const [data, allForOptions] = await Promise.all([
    apiGet<PortfolioResponse>(`/portfolio?${qs.toString()}`),
    project.length > 0 ? apiGet<PortfolioResponse>(`/portfolio?window=${window}`) : Promise.resolve(null),
  ]);

  const sourceForOptions = allForOptions ?? data;
  const availableProjects: PortfolioProjectOption[] =
    sourceForOptions?.items.map((i) => ({ slug: i.project.slug, name: i.project.name })) ?? [];

  return (
    <PortfolioView
      data={data}
      availableProjects={availableProjects}
      selectedWindow={window}
      selectedProjects={project}
      orgSlug={me?.activeOrg?.slug ?? null}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
