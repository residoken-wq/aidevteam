import type {
  Project,
  SupportEnvironment,
  SupportProduct,
  SupportProductConnectorConfig,
  SupportProductEnvironmentListResponse,
  SupportProductRelease,
  SupportProductReleaseListResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, apiGetDetailed, can, type Me } from "../../../lib/server-api";
import { SupportCreateView, SupportDetailView } from "../support-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export default async function SupportProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const me = await apiGet<Me>("/auth/me");
  if (!can(me, "support_product:read")) {
    return (
      <div className="stack">
        <p>
          <Link href="/">← Trang chủ</Link>
        </p>
        <h1>Hỗ trợ khách hàng {me?.activeOrg ? `— ${me.activeOrg.slug}` : ""}</h1>
        <p role="status">Bạn chưa có quyền xem thông tin sản phẩm hỗ trợ trong tổ chức này.</p>
      </div>
    );
  }

  const canWrite = can(me, "support_product:write");

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) {
    // P8-UI-02: writers get a create form for an existing active project; everyone else keeps the 404.
    if (!canWrite) notFound();
    const projects = await apiGet<{ items: Project[] }>("/projects?archived=false");
    if (!projects?.items.some((p) => p.slug === slug)) notFound();
    return <SupportCreateView projectSlug={slug} />;
  }

  const envList = await apiGet<SupportProductEnvironmentListResponse>(
    `/projects/${slug}/support-product/environments`,
  );
  const environments = envList?.items ?? [];

  const releasesByEnvEntries = await Promise.all(
    environments.map(async (env) => {
      const rel = await apiGet<SupportProductReleaseListResponse>(
        `/projects/${slug}/support-product/environments/${env.environment}/releases?limit=50`,
      );
      return [env.environment, rel?.items ?? []] as const;
    }),
  );
  const releasesByEnv = Object.fromEntries(releasesByEnvEntries) as Partial<
    Record<SupportEnvironment, readonly SupportProductRelease[]>
  >;

  const connectorEntries = await Promise.all(
    environments.map(async (env) => {
      try {
        const res = await apiGetDetailed<SupportProductConnectorConfig>(
          `/support/products/${encodeURIComponent(product.id)}/environments/${encodeURIComponent(env.id)}/connectors/sentry`,
        );
        return [env.environment, res] as const;
      } catch {
        return [env.environment, { ok: false as const, status: 500 }] as const;
      }
    }),
  );

  const sentryConnectorsEnabled = connectorEntries.some(
    ([, res]) => res.ok || (res.status === 404 && res.message === "connector_not_configured"),
  );
  const sentryConnectorByEnv = Object.fromEntries(
    connectorEntries.map(([envName, res]) => [envName, res.ok ? res.data : null]),
  ) as Partial<Record<SupportEnvironment, SupportProductConnectorConfig | null>>;

  const canViewTickets = can(me, "support_ticket:read");

  return (
    <SupportDetailView
      product={product}
      environments={environments}
      releasesByEnv={releasesByEnv}
      canWrite={canWrite}
      canViewTickets={canViewTickets}
      timezone={me?.activeOrg?.timezone}
      sentryConnectorsEnabled={sentryConnectorsEnabled}
      sentryConnectorByEnv={sentryConnectorByEnv}
    />
  );
}
