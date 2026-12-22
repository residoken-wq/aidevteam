import {
  SupportEnvironmentSchema,
  SupportKbDocumentStatusSchema,
  type SupportEnvironment,
  type SupportKbDocumentListResponse,
  type SupportKbDocumentStatus,
  type SupportKbSearchResponse,
  type SupportProduct,
  type SupportProductEnvironmentListResponse,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../lib/server-api";
import { SupportKbView } from "./kb-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SupportKbPage({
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
  const parsedStatus = SupportKbDocumentStatusSchema.safeParse(rawStatus);
  const statusFilter: SupportKbDocumentStatus | "" = parsedStatus.success ? parsedStatus.data : "";

  const rawDoc = typeof sp.doc === "string" ? sp.doc.trim() : "";
  const docId = UUID_RE.test(rawDoc) ? rawDoc : "";

  const searchQuery = typeof sp.q === "string" ? sp.q.trim().slice(0, 500) : "";
  const searchReleaseVersion =
    typeof sp.release_version === "string" ? sp.release_version.trim().slice(0, 128) : "";
  const rawEnv = typeof sp.environment === "string" ? sp.environment.trim() : "";
  const parsedEnv = SupportEnvironmentSchema.safeParse(rawEnv);
  const searchEnvironment: SupportEnvironment | "" = parsedEnv.success ? parsedEnv.data : "";

  const me = await apiGet<Me>("/auth/me");
  const canRead = can(me, "support_product:read");
  const canWrite = can(me, "support_product:write");
  const canViewTickets = can(me, "support_ticket:read");

  if (!canRead) {
    return (
      <SupportKbView
        slug={slug}
        orgSlug={me?.activeOrg?.slug ?? null}
        canRead={false}
        canWrite={false}
        product={null}
        documents={[]}
        statusFilter={statusFilter}
        selectedDoc={null}
        environments={[]}
        searchQuery={searchQuery}
        searchReleaseVersion={searchReleaseVersion}
        searchEnvironment={searchEnvironment}
        searchResult={null}
      />
    );
  }

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) notFound();

  const docQuery = new URLSearchParams({ latest_only: "true", limit: "100" });
  if (statusFilter) docQuery.set("status", statusFilter);

  const [docsRes, envRes, searchResult] = await Promise.all([
    apiGet<SupportKbDocumentListResponse>(
      `/support/products/${encodeURIComponent(product.id)}/kb/documents?${docQuery.toString()}`,
    ),
    apiGet<SupportProductEnvironmentListResponse>(
      `/projects/${slug}/support-product/environments`,
    ),
    searchQuery
      ? (() => {
          const sq = new URLSearchParams({ q: searchQuery, limit: "10" });
          if (searchReleaseVersion) sq.set("release_version", searchReleaseVersion);
          if (searchEnvironment) sq.set("environment", searchEnvironment);
          return apiGet<SupportKbSearchResponse>(
            `/support/products/${encodeURIComponent(product.id)}/kb/search?${sq.toString()}`,
          );
        })()
      : Promise.resolve(null),
  ]);

  const documents = docsRes?.items ?? [];
  const selectedDoc = docId ? (documents.find((d) => d.id === docId) ?? null) : null;

  return (
    <SupportKbView
      slug={slug}
      orgSlug={me?.activeOrg?.slug ?? null}
      canRead={canRead}
      canWrite={canWrite}
      canViewTickets={canViewTickets}
      product={product}
      documents={documents}
      statusFilter={statusFilter}
      selectedDoc={selectedDoc}
      environments={envRes?.items ?? []}
      searchQuery={searchQuery}
      searchReleaseVersion={searchReleaseVersion}
      searchEnvironment={searchEnvironment}
      searchResult={searchResult}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
