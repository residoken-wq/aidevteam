import {
  SupportTicketStatusSchema,
  type SupportAdminTicketListResponse,
  type SupportProduct,
  type SupportTicketStatus,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { SupportTicketsForbiddenView, SupportTicketsListView } from "./tickets-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function parsePositiveInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export default async function SupportTicketsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();

  const me = await apiGet<Me>("/auth/me");
  if (!can(me, "support_ticket:read")) {
    return <SupportTicketsForbiddenView slug={slug} orgSlug={me?.activeOrg?.slug ?? null} />;
  }

  const sp = await searchParams;
  const rawStatus = typeof sp.status === "string" ? sp.status.trim() : "";
  const parsedStatus = SupportTicketStatusSchema.safeParse(rawStatus);
  const statusFilter: SupportTicketStatus | "" = parsedStatus.success ? parsedStatus.data : "";
  const limit = parsePositiveInt(sp.limit, 50, 1, 100);
  const offset = parsePositiveInt(sp.offset, 0, 0, 100_000);

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) notFound();

  const qs = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (statusFilter) qs.set("status", statusFilter);

  const tickets = await apiGet<SupportAdminTicketListResponse>(
    `/support/products/${encodeURIComponent(product.id)}/tickets?${qs.toString()}`,
  );
  if (tickets === null) {
    return <SupportTicketsForbiddenView slug={slug} orgSlug={me?.activeOrg?.slug ?? null} />;
  }

  return (
    <SupportTicketsListView
      product={product}
      tickets={tickets}
      statusFilter={statusFilter}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
