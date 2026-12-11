import type {
  SupportEnvironment,
  SupportProduct,
  SupportProductEnvironmentListResponse,
  SupportProductRelease,
  SupportProductReleaseListResponse,
} from "@aidevteam/contracts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../lib/server-api";
import { SupportDetailView } from "../support-views";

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

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) notFound();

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

  const canWrite = can(me, "support_product:write");
  const canViewTickets = can(me, "support_ticket:read");

  return (
    <SupportDetailView
      product={product}
      environments={environments}
      releasesByEnv={releasesByEnv}
      canWrite={canWrite}
      canViewTickets={canViewTickets}
    />
  );
}
