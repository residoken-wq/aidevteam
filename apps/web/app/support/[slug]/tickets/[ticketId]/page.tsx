import type {
  SupportAdminTicketDetail,
  SupportKbDocument,
  SupportKbDocumentListResponse,
  SupportProduct,
  SupportTicketEvidenceLink,
  SupportTicketEvidenceLinkListResponse,
  SupportTicketFixVerificationGetResponse,
  SupportTicketStatusFeedbackResponse,
  SupportTicketSuggestionsResponse,
} from "@aidevteam/contracts";
import { notFound } from "next/navigation";
import { apiGet, can, type Me } from "../../../../../lib/server-api";
import { SupportTicketDetailView, SupportTicketsForbiddenView } from "../tickets-views";

export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SupportTicketDetailPage({
  params,
}: {
  params: Promise<{ slug: string; ticketId: string }>;
}) {
  const { slug, ticketId } = await params;
  if (!SLUG_RE.test(slug) || !UUID_RE.test(ticketId)) notFound();

  const me = await apiGet<Me>("/auth/me");
  if (!can(me, "support_ticket:read")) {
    return <SupportTicketsForbiddenView slug={slug} orgSlug={me?.activeOrg?.slug ?? null} />;
  }

  const product = await apiGet<SupportProduct>(`/projects/${slug}/support-product`);
  if (product === null) notFound();

  const ticket = await apiGet<SupportAdminTicketDetail>(
    `/support/products/${encodeURIComponent(product.id)}/tickets/${encodeURIComponent(ticketId)}`,
  );
  if (ticket === null) notFound();

  let suggestions: SupportTicketSuggestionsResponse | null = null;
  let suggestionsUnavailable = false;
  try {
    suggestions = await apiGet<SupportTicketSuggestionsResponse>(
      `/support/products/${encodeURIComponent(product.id)}/tickets/${encodeURIComponent(ticketId)}/suggestions`,
    );
    if (suggestions === null) {
      suggestionsUnavailable = true;
    }
  } catch {
    suggestionsUnavailable = true;
  }

  let statusFeedback: SupportTicketStatusFeedbackResponse | null = null;
  let statusFeedbackUnavailable = false;
  try {
    statusFeedback = await apiGet<SupportTicketStatusFeedbackResponse>(
      `/support/products/${encodeURIComponent(product.id)}/tickets/${encodeURIComponent(ticketId)}/status-feedback?locale=vi`,
    );
    if (statusFeedback === null) {
      statusFeedbackUnavailable = true;
    }
  } catch {
    statusFeedbackUnavailable = true;
  }

  const canWriteTicket = can(me, "task:write");
  const canFetchEvidence = can(me, "support_ticket:read") && canWriteTicket;
  const canProposeKbEdit = can(me, "support_kb_proposal:create");
  let kbDocuments: SupportKbDocument[] = [];
  if (canProposeKbEdit) {
    try {
      const kbRes = await apiGet<SupportKbDocumentListResponse>(
        `/support/products/${encodeURIComponent(product.id)}/kb/documents?latest_only=true&limit=100`,
      );
      kbDocuments = kbRes?.items ?? [];
    } catch {
      kbDocuments = [];
    }
  }

  let evidenceFeatureEnabled = false;
  let evidenceLinks: SupportTicketEvidenceLink[] = [];
  try {
    const evRes = await apiGet<SupportTicketEvidenceLinkListResponse>(
      `/support/products/${encodeURIComponent(product.id)}/tickets/${encodeURIComponent(ticketId)}/evidence-links`,
    );
    if (evRes !== null && evRes !== undefined) {
      evidenceFeatureEnabled = true;
      evidenceLinks = evRes.items;
    }
  } catch {
    evidenceFeatureEnabled = false;
  }

  let fixVerification: SupportTicketFixVerificationGetResponse | null = null;
  let fixVerificationUnavailable = false;
  if (ticket.kind === "bug") {
    try {
      fixVerification = await apiGet<SupportTicketFixVerificationGetResponse>(
        `/support/products/${encodeURIComponent(product.id)}/tickets/${encodeURIComponent(ticketId)}/fix-verification`,
      );
      if (fixVerification === null) {
        fixVerificationUnavailable = true;
      }
    } catch {
      fixVerificationUnavailable = true;
    }
  }

  return (
    <SupportTicketDetailView
      product={product}
      ticket={ticket}
      suggestions={suggestions}
      suggestionsUnavailable={suggestionsUnavailable}
      statusFeedback={statusFeedback}
      statusFeedbackUnavailable={statusFeedbackUnavailable}
      canChangeStatus={canWriteTicket}
      canDecideSeverity={canWriteTicket}
      canManageHotfix={canWriteTicket}
      canManageDuplicates={canWriteTicket}
      canProposeKbEdit={canProposeKbEdit}
      kbDocuments={kbDocuments}
      canPublishStatusFeedback={canWriteTicket}
      evidenceFeatureEnabled={evidenceFeatureEnabled}
      evidenceLinks={evidenceLinks}
      canFetchEvidence={canFetchEvidence}
      fixVerification={fixVerification}
      fixVerificationUnavailable={fixVerificationUnavailable}
      canVerifyFix={canWriteTicket}
      supportAnswerEnabled={suggestions?.support_answer_enabled === true}
      canSuggestAnswer={canWriteTicket}
      timezone={me?.activeOrg?.timezone}
    />
  );
}
