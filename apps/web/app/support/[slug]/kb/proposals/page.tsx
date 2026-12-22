import {
  KbProposalStatusSchema,
  type KbProposalStatus,
  type SupportKbProposalListResponse,
  type SupportProduct,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../../lib/server-api";
import {
  SupportKbProposalsForbiddenView,
  SupportKbProposalsView,
} from "./kb-proposals-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export default async function SupportKbProposalsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const sp = await searchParams;
  const rawStatus = typeof sp.status === "string" ? sp.status.trim() : "";
  const parsedStatus = KbProposalStatusSchema.safeParse(rawStatus);
  const statusFilter: KbProposalStatus | "" = parsedStatus.success ? parsedStatus.data : "";

  const me = await apiGet<Me>("/auth/me");
  const canRead = can(me, "support_kb_proposal:read");
  const canReview = can(me, "support_kb_proposal:review");

  if (!canRead) {
    return (
      <SupportKbProposalsForbiddenView
        slug={slug}
        orgSlug={me?.activeOrg?.slug ?? null}
      />
    );
  }

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) notFound();

  const query = new URLSearchParams({ limit: "50" });
  if (statusFilter) query.set("status", statusFilter);

  const proposalsRes = await apiGet<SupportKbProposalListResponse>(
    `/support/products/${encodeURIComponent(product.id)}/kb/proposals?${query.toString()}`,
  );

  return (
    <SupportKbProposalsView
      slug={slug}
      orgSlug={me?.activeOrg?.slug ?? null}
      canRead={canRead}
      canReview={canReview}
      currentGithubUserId={me?.githubUserId ?? null}
      product={product}
      proposals={proposalsRes?.items ?? []}
      statusFilter={statusFilter}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
