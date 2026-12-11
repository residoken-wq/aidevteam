import type {
  Project,
  SupportProductEnvironmentListResponse,
  SupportProductListResponse,
} from "@aidevteam/contracts";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { SupportListView, type SupportProductWithEnvCount } from "../support-views";

export const dynamic = "force-dynamic";

export default async function SupportProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const showArchived = (await searchParams).archived === "true";
  const me = await apiGet<Me>("/auth/me");
  const canRead = can(me, "support_product:read");

  const data = canRead
    ? await apiGet<SupportProductListResponse>(
        `/support/products?limit=100&include_archived=${showArchived ? "true" : "false"}`,
      )
    : null;

  const items: SupportProductWithEnvCount[] | null =
    data === null
      ? null
      : await Promise.all(
          data.items.map(async (product) => {
            const envs = await apiGet<SupportProductEnvironmentListResponse>(
              `/projects/${encodeURIComponent(product.project_slug)}/support-product/environments`,
            );
            return {
              product,
              environmentCount: envs ? envs.items.length : null,
            };
          }),
        );

  // P8-UI-02: writers see active projects that have no support product yet (archived products still occupy the project).
  let projectsWithoutProduct: { slug: string; name: string }[] | null = null;
  if (canRead && can(me, "support_product:write")) {
    const [projects, allProducts] = await Promise.all([
      apiGet<{ items: Project[] }>("/projects?archived=false"),
      showArchived
        ? Promise.resolve(data)
        : apiGet<SupportProductListResponse>("/support/products?limit=100&include_archived=true"),
    ]);
    if (projects && allProducts) {
      const taken = new Set(allProducts.items.map((p) => p.project_slug));
      projectsWithoutProduct = projects.items
        .filter((p) => !taken.has(p.slug))
        .map((p) => ({ slug: p.slug, name: p.name }));
    }
  }

  return (
    <SupportListView
      orgSlug={me?.activeOrg?.slug ?? null}
      canRead={canRead}
      items={items}
      showArchived={showArchived}
      projectsWithoutProduct={projectsWithoutProduct}
    />
  );
}
