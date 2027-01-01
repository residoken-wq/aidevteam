import fs from "node:fs";
import path from "node:path";
import {
  buildSupportSuggestionBundle,
  computeTicketSla,
  ROLE_PERMISSIONS,
  type SupportAdminTicket,
  type SupportAdminTicketDetail,
  type SupportProduct,
  type SupportTicketEvidenceLink,
  type SupportTicketFixVerificationGetResponse,
  type SupportAnswerSuggestResponse,
  type SupportTicketStatusFeedbackPublishResponse,
  type SupportTicketStatusFeedbackResponse,
  type SupportTicketSuggestionsResponse,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import SupportTicketDetailPage from "./[ticketId]/page";
import {
  AnswerSuggestionPanel,
  copySupportAnswerText,
  formatSupportAnswerError,
  requestSupportAnswerSuggestion,
} from "./answer-suggestion-panel";
import {
  DUPLICATE_POLICY_NOTE,
  DuplicateSuggestionsSection,
  formatPendingConfirmation,
  linkDuplicateTicket,
  unlinkDuplicateTicket,
} from "./duplicate-link-actions";
import {
  ExternalEvidenceSection,
  fetchTicketSentryEvidence,
  formatEvidenceFetchError,
  isSafeExternalHttpsUrl,
  linkTicketPosthogEvidence,
  POSTHOG_USER_PASTED_NOTE,
} from "./external-evidence-section";
import SupportTicketsPage from "./page";
import { severityOptionsFor } from "./severity-decision-form";
import {
  BLOCKED_REASON_LABELS,
  copyStatusFeedbackText,
  fetchStatusFeedbackDraft,
  formatBlockedReason,
  publishStatusFeedback,
  StatusFeedbackPanel,
} from "./status-feedback-panel";
import {
  SupportTicketDetailView,
  SupportTicketsListView,
  truncateIdentityRef,
} from "./tickets-views";
import {
  dispatchFixVerificationChanged,
  FIX_VERIFICATION_EVENT,
  NO_ELIGIBLE_RELEASES_MESSAGE,
  submitFixVerification,
  TicketFixVerificationActions,
} from "./ticket-fix-verification-actions";
import {
  linkTicketHotfix,
  TICKET_HOTFIX_POLICY_NOTE,
  TicketHotfixActions,
  unlinkTicketHotfix,
} from "./ticket-hotfix-actions";
import {
  changeTicketStatus,
  TICKET_STATUS_CLOSE_CONFIRM_MESSAGE,
  TicketStatusActions,
} from "./ticket-status-actions";

function makeMe(role: "org_admin" | "maintainer" | "viewer" | "project_member"): Me {
  const idMap = {
    org_admin: 900000001,
    viewer: 900000002,
    maintainer: 900000003,
    project_member: 900000005,
  };
  return {
    githubUserId: idMap[role],
    githubLogin: `test-${role}`,
    orgs: [{ slug: "org-test-a", roles: [role] }],
    activeOrg: {
      slug: "org-test-a",
      roles: [role],
      permissions: Array.from(ROLE_PERMISSIONS[role]),
    },
    platformPermissions: [],
  };
}

const sampleProduct: SupportProduct = {
  id: "11111111-1111-4111-8111-111111111111",
  project_slug: "demo-project",
  product_slug: "demo-erp",
  display_name: "Demo ERP Support",
  status: "active",
  created_at: "2026-12-07T01:00:00.000Z",
  updated_at: "2026-12-07T02:00:00.000Z",
};

const FULL_TENANT_HASH = "f1e2d3c4" + "9".repeat(56);
const FULL_END_USER_REF = "usr_900000001_internal_ref";

const sampleTicket: SupportAdminTicket = {
  id: "33333333-3333-4333-8333-333333333331",
  product_id: sampleProduct.id,
  product_env_id: "44444444-4444-4444-8444-444444444441",
  environment: "staging",
  conversation_id: "55555555-5555-4555-8555-555555555551",
  tenant_hash: FULL_TENANT_HASH,
  end_user_ref: FULL_END_USER_REF,
  release_version: "1.0.0-custom",
  release_version_unverified: true,
  kind: "bug",
  title: "Lỗi giao diện <script>alert(1)</script>",
  description: "Mô tả lỗi chứa <script>alert(2)</script> và <img src=x onerror=alert(1)>",
  evidence: {
    route: "/login",
    htmlPayload: '<script>alert("xss-evidence")</script><img src=x onerror=alert(1)>',
    nested: { detail: "<b>bold</b>" },
  },
  evidence_consent: true,
  consent_at: "2026-12-07T01:10:00.000Z",
  status: "open",
  created_at: "2026-12-07T01:10:00.000Z",
  sla: computeTicketSla({
    severity: null,
    status: "open",
    createdAt: "2026-12-07T01:10:00.000Z",
    closedAt: null,
    responses: [],
    now: "2026-12-07T01:15:00.000Z",
  }),
  hotfix: null,
};

describe("SupportTickets views & permission guards (P8-UI-01)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders ticket description and evidence JSON strictly as escaped plain text", () => {
    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
      }),
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(\\&quot;xss-evidence\\&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).toContain("Nội dung đã được che PII tự động");
    expect(html).toMatch(/<pre[^>]*data-testid="ticket-description"[^>]*data-capture-mask=""/);
    expect(html).toMatch(/<pre[^>]*data-testid="ticket-evidence"[^>]*data-capture-mask=""/);
    expect(html).toMatch(/<code[^>]*data-testid="ticket-tenant-short"[^>]*data-capture-mask=""/);
    expect(html).toMatch(/<code[^>]*data-testid="ticket-end-user-short"[^>]*data-capture-mask=""/);
  });

  it("truncates tenant_hash and end_user_ref to 8 chars + ellipsis and never exposes full values", () => {
    expect(truncateIdentityRef(FULL_TENANT_HASH)).toBe("f1e2d3c4…");
    expect(truncateIdentityRef(FULL_END_USER_REF)).toBe("usr_9000…");

    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
      }),
    );

    expect(html).toContain("f1e2d3c4…");
    expect(html).toContain("usr_9000…");
    expect(html).not.toContain(FULL_TENANT_HASH);
    expect(html).not.toContain(FULL_END_USER_REF);
  });

  it("renders unverified release_version label and never exposes tenant_hash/end_user_ref in ticket list", () => {
    const html = renderToStaticMarkup(
      createElement(SupportTicketsListView, {
        product: sampleProduct,
        tickets: {
          items: [sampleTicket],
          limit: 50,
          offset: 0,
        },
        statusFilter: "",
      }),
    );

    expect(html).toContain("1.0.0-custom");
    expect(html).toContain("chưa xác minh");
    expect(html).not.toContain(FULL_TENANT_HASH);
    expect(html).not.toContain(FULL_END_USER_REF);
    expect(html).not.toContain("<script>");
    expect(html).toContain('data-capture-mask=""');
  });

  it("does not call product or ticket APIs on tickets list page when caller lacks support_ticket:read", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("viewer"));

    const element = await SupportTicketsPage({
      params: Promise.resolve({ slug: "demo-project" }),
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(element);

    expect(mockApiGet).toHaveBeenCalledTimes(1);
    expect(mockApiGet).toHaveBeenCalledWith("/auth/me");
    expect(html).toContain("Bạn chưa có quyền xem ticket hỗ trợ");
    expect(html).not.toContain("<table");
  });

  it("does not call product or ticket APIs on ticket detail page when caller lacks support_ticket:read", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("viewer"));

    const element = await SupportTicketDetailPage({
      params: Promise.resolve({
        slug: "demo-project",
        ticketId: sampleTicket.id,
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(mockApiGet).toHaveBeenCalledTimes(1);
    expect(mockApiGet).toHaveBeenCalledWith("/auth/me");
    expect(html).toContain("Bạn chưa có quyền xem ticket hỗ trợ");
    expect(html).not.toContain("Evidence");
  });

  it("denies project_member on ticket detail page without calling product or ticket APIs (UAT-09-30)", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("project_member"));

    const element = await SupportTicketDetailPage({
      params: Promise.resolve({
        slug: "demo-project",
        ticketId: sampleTicket.id,
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(mockApiGet).toHaveBeenCalledTimes(1);
    expect(mockApiGet).toHaveBeenCalledWith("/auth/me");
    expect(html).toContain("Bạn chưa có quyền xem ticket hỗ trợ");
    expect(html).not.toContain("ticket-status-feedback-panel");
  });

  it("lets maintainer (support_ticket:read, D-2026-12-11-02) open the tickets list page", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("maintainer"));
    mockApiGet.mockResolvedValueOnce(sampleProduct);
    mockApiGet.mockResolvedValueOnce({ items: [], limit: 50, offset: 0 });

    const element = await SupportTicketsPage({
      params: Promise.resolve({ slug: "demo-project" }),
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(element);

    expect(mockApiGet).toHaveBeenCalledWith("/auth/me");
    expect(mockApiGet.mock.calls.length).toBeGreaterThan(1);
    expect(html).not.toContain("Bạn chưa có quyền xem ticket hỗ trợ");
    expect(html).toContain('data-testid="support-nav-tickets"');
  });

  it("never uses dangerouslySetInnerHTML in ticket views or task actions", () => {
    const viewsSrc = fs.readFileSync(path.resolve(__dirname, "tickets-views.tsx"), "utf-8");
    const actionsSrc = fs.readFileSync(path.resolve(__dirname, "ticket-task-actions.tsx"), "utf-8");
    const severitySrc = fs.readFileSync(path.resolve(__dirname, "severity-decision-form.tsx"), "utf-8");
    const dupSrc = fs.readFileSync(path.resolve(__dirname, "duplicate-link-actions.tsx"), "utf-8");
    expect(viewsSrc).not.toContain("dangerouslySetInnerHTML");
    expect(actionsSrc).not.toContain("dangerouslySetInnerHTML");
    expect(severitySrc).not.toContain("dangerouslySetInnerHTML");
    expect(dupSrc).not.toContain("dangerouslySetInnerHTML");
    expect(dupSrc).not.toContain("window.confirm");
    expect(dupSrc).not.toMatch(/\bconfirm\s*\(/);
  });

  it("renders suggestions panel with disabled create-task button until confirmed and escapes untrusted script strings (P8-08B AC-3)", () => {
    const candidateId = "66666666-6666-4666-8666-666666666661";
    const bundle = buildSupportSuggestionBundle({
      ticket: {
        id: sampleTicket.id,
        product: sampleProduct.product_slug,
        kind: sampleTicket.kind,
        status: sampleTicket.status,
        title: sampleTicket.title,
        description: sampleTicket.description,
        has_evidence: true,
        release_version: sampleTicket.release_version,
        created_at: sampleTicket.created_at,
      },
      candidates: [
        {
          id: candidateId,
          product: sampleProduct.product_slug,
          title: sampleTicket.title,
          description: sampleTicket.description,
          kind: sampleTicket.kind,
          release_version: sampleTicket.release_version,
          status: "triaged",
          created_at: "2026-12-06T01:00:00.000Z",
        },
      ],
      requested_by: {
        github_user_id: 900000001,
        role: "org_admin",
      },
      locale: "vi",
    });

    const suggestions: SupportTicketSuggestionsResponse = {
      ticket_id: sampleTicket.id,
      generated_at: "2026-12-09T08:00:00.000Z",
      bundle,
      linked_task: null,
      severity_decision: null,
      requiresHuman: true,
    };

    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
        suggestions,
      }),
    );

    expect(html).toContain("Gợi ý (chỉ tham khảo, cần người xác nhận)");
    expect(html).toContain(`data-testid="ticket-suggestions-panel"`);
    expect(html).toContain(candidateId);
    expect(html).toContain(bundle.severity.suggested);
    expect(html).toContain(bundle.status_feedback.messageKind);
    expect(html).toContain(`data-testid="create-task-form"`);
    expect(html).toContain("Tôi đã đọc và xác nhận tạo task");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="create-task-submit"/);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
  });

  it("renders linked task link without form when ticket already has a linked task (P8-08B AC-3)", () => {
    const bundle = buildSupportSuggestionBundle({
      ticket: {
        id: sampleTicket.id,
        product: sampleProduct.product_slug,
        kind: sampleTicket.kind,
        status: sampleTicket.status,
        title: "Normal bug",
        description: "Normal description",
        has_evidence: false,
        release_version: sampleTicket.release_version,
        created_at: sampleTicket.created_at,
      },
      candidates: [],
      requested_by: { github_user_id: 900000001, role: "org_admin" },
      locale: "vi",
    });

    const suggestions: SupportTicketSuggestionsResponse = {
      ticket_id: sampleTicket.id,
      generated_at: "2026-12-09T08:00:00.000Z",
      bundle,
      linked_task: { project_slug: "demo-project", number: 42 },
      severity_decision: null,
      requiresHuman: true,
    };

    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
        suggestions,
      }),
    );

    expect(html).toContain(`data-testid="suggestions-linked-task"`);
    expect(html).toContain(`href="/projects/demo-project/tasks/42"`);
    expect(html).not.toContain(`data-testid="create-task-form"`);
    expect(html).not.toContain("<form");
  });

  it("renders manual-handling reason without form for security tickets (P8-08B AC-3)", () => {
    const secTicket: SupportAdminTicket = {
      ...sampleTicket,
      title: "Security vulnerability CVE XSS token leak",
      description: "Potential security breach exposing session token.",
    };
    const bundle = buildSupportSuggestionBundle({
      ticket: {
        id: secTicket.id,
        product: sampleProduct.product_slug,
        kind: secTicket.kind,
        status: secTicket.status,
        title: secTicket.title,
        description: secTicket.description,
        has_evidence: true,
        release_version: secTicket.release_version,
        created_at: secTicket.created_at,
      },
      candidates: [],
      requested_by: { github_user_id: 900000001, role: "org_admin" },
      locale: "vi",
    });

    const suggestions: SupportTicketSuggestionsResponse = {
      ticket_id: secTicket.id,
      generated_at: "2026-12-09T08:00:00.000Z",
      bundle,
      linked_task: null,
      severity_decision: null,
      requiresHuman: true,
    };

    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: secTicket,
        suggestions,
      }),
    );

    expect(html).toContain(`data-testid="suggestions-task-draft-security"`);
    expect(html).not.toContain(`data-testid="create-task-form"`);
    expect(html).not.toContain("<form");
  });

  it("hides suggestions panel and renders short notice when suggestionsUnavailable is true", () => {
    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
        suggestions: null,
        suggestionsUnavailable: true,
      }),
    );

    expect(html).not.toContain(`data-testid="ticket-suggestions-panel"`);
    expect(html).toContain(`data-testid="ticket-suggestions-unavailable"`);
  });
});

function suggestionsFor(
  ticket: SupportAdminTicket,
  severityDecision: SupportTicketSuggestionsResponse["severity_decision"] = null,
): SupportTicketSuggestionsResponse {
  const bundle = buildSupportSuggestionBundle({
    ticket: {
      id: ticket.id,
      product: sampleProduct.product_slug,
      kind: ticket.kind,
      status: ticket.status,
      title: ticket.title,
      description: ticket.description,
      has_evidence: false,
      release_version: ticket.release_version,
      created_at: ticket.created_at,
    },
    candidates: [],
    requested_by: { github_user_id: 900000003, role: "maintainer" },
    locale: "vi",
  });
  return {
    ticket_id: ticket.id,
    generated_at: "2026-12-12T03:00:00.000Z",
    bundle,
    linked_task: null,
    severity_decision: severityDecision,
    requiresHuman: true,
  };
}

const plainTicket: SupportAdminTicket = {
  ...sampleTicket,
  title: "Bộ lọc báo cáo hiển thị sai tổng",
  description: "Tổng số khác nhau trên staging.",
};

const securityTicket: SupportAdminTicket = {
  ...sampleTicket,
  title: "Security vulnerability CVE XSS token leak",
  description: "Potential security breach exposing session token.",
};

describe("Severity decision UI (P8-09B)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("limits security tickets to SEV1/SEV2 and allows all levels otherwise", () => {
    expect(severityOptionsFor(true)).toEqual(["SEV1", "SEV2"]);
    expect(severityOptionsFor(false)).toEqual(["SEV1", "SEV2", "SEV3", "SEV4"]);
  });

  it("renders the decision form only when canDecideSeverity, with submit disabled until a reason is entered", () => {
    const suggestions = suggestionsFor(plainTicket);
    const withForm = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: plainTicket,
        suggestions,
        canDecideSeverity: true,
      }),
    );
    expect(withForm).toContain('data-testid="severity-decision-form"');
    expect(withForm).toContain('data-testid="severity-decision-none"');
    expect(withForm).toMatch(/<button[^>]*disabled=""[^>]*data-testid="severity-decision-submit"/);
    for (const sev of ["SEV1", "SEV2", "SEV3", "SEV4"]) {
      expect(withForm).toContain(`value="${sev}"`);
    }
    expect(withForm).toContain(`${suggestions.bundle.severity.suggested} (gợi ý)`);

    const withoutForm = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: plainTicket,
        suggestions,
      }),
    );
    expect(withoutForm).not.toContain('data-testid="severity-decision-form"');
  });

  it("offers only SEV1/SEV2 with a floor notice for security tickets", () => {
    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: securityTicket,
        suggestions: suggestionsFor(securityTicket),
        canDecideSeverity: true,
      }),
    );
    expect(html).toContain('data-testid="severity-decision-security-floor"');
    expect(html).toContain('value="SEV1"');
    expect(html).toContain('value="SEV2"');
    expect(html).not.toContain('value="SEV3"');
    expect(html).not.toContain('value="SEV4"');
  });

  it("shows the latest human decision with the decider GitHub user ID and escapes the reason", () => {
    const html = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: plainTicket,
        suggestions: suggestionsFor(plainTicket, {
          suggested: "SEV3",
          selected: "SEV4",
          overridden: true,
          reason: "Chỉ ảnh hưởng hiển thị <script>alert(3)</script>",
          sla_targets: { first_response_minutes: 1440, update_interval_minutes: 4320 },
          hotfix_eligible: false,
          decided_by_github_user_id: 900000003,
          decided_at: "2026-12-12T03:30:00.000Z",
        }),
      }),
    );
    expect(html).toContain('data-testid="severity-decision-current"');
    expect(html).toContain("khác gợi ý SEV3");
    expect(html).toContain("900000003");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(3)&lt;/script&gt;");
    expect(html).not.toContain('data-testid="severity-decision-none"');
  });

  it("passes canDecideSeverity from task:write on the detail page (maintainer yes)", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("maintainer"));
    mockApiGet.mockResolvedValueOnce(sampleProduct);
    mockApiGet.mockResolvedValueOnce(plainTicket);
    mockApiGet.mockResolvedValueOnce(suggestionsFor(plainTicket));

    const element = await SupportTicketDetailPage({
      params: Promise.resolve({ slug: "demo-project", ticketId: plainTicket.id }),
    });
    expect(renderToStaticMarkup(element)).toContain('data-testid="severity-decision-form"');
  });

  describe("StatusFeedbackPanel & helpers (P8-10B)", () => {
    const sampleFeedbackVi: SupportTicketStatusFeedbackResponse = {
      messageKind: "in_progress",
      subject: "Yêu cầu hỗ trợ đang được xử lý",
      body: "Đội ngũ kỹ thuật đang kiểm tra và xử lý yêu cầu bạn đã báo cáo.",
      claims: ["investigation_in_progress"],
      blocked: ["fixed_requires_deploy_evidence", "fixed_requires_verification"],
      requiresHuman: true,
      draftSha256: "a".repeat(64),
      generatedAt: "2026-12-19T08:00:00.000Z",
    };

    const sampleFeedbackEn: SupportTicketStatusFeedbackResponse = {
      messageKind: "in_progress",
      subject: "Support request in progress",
      body: "Our engineering team is actively investigating and working on your report.",
      claims: ["investigation_in_progress"],
      blocked: ["fixed_requires_deploy_evidence"],
      requiresHuman: true,
      draftSha256: "b".repeat(64),
      generatedAt: "2026-12-19T08:01:00.000Z",
    };

    it("renders draft panel with human-review disclaimer, copy button, Vietnamese blockedReasons, and no Send button", () => {
      const html = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          statusFeedback: sampleFeedbackVi,
          statusFeedbackUnavailable: false,
        }),
      );

      expect(html).toContain('data-testid="ticket-status-feedback-panel"');
      expect(html).toContain("Bản nháp phản hồi cho người dùng");
      expect(html).toContain("Bản nháp — cần người kiểm tra trước khi gửi. Hệ thống không tự gửi.");
      expect(html).toContain('data-testid="status-feedback-locale-select"');
      expect(html).toContain('data-testid="status-feedback-copy-btn"');
      expect(html).toContain("Sao chép");
      expect(html).toContain(sampleFeedbackVi.subject);
      expect(html).toContain(sampleFeedbackVi.body);
      expect(html).toContain('data-testid="status-feedback-blocked-list"');
      expect(html).toContain("Chưa thể báo đã sửa: chưa có bằng chứng deploy");
      expect(html).toContain("Chưa thể báo đã sửa: chưa có bằng chứng kiểm chứng sau deploy");
      expect(html).not.toContain(">Gửi<");
    });

    it("maps all blocked reasons to readable Vietnamese labels", () => {
      expect(formatBlockedReason("fixed_requires_deploy_evidence")).toBe(
        BLOCKED_REASON_LABELS.fixed_requires_deploy_evidence,
      );
      expect(formatBlockedReason("fixed_requires_verification")).toBe(
        BLOCKED_REASON_LABELS.fixed_requires_verification,
      );
      expect(formatBlockedReason("verification_before_deploy")).toBe(
        BLOCKED_REASON_LABELS.verification_before_deploy,
      );
    });

    it("fetches updated draft when locale changes and handles errors cleanly", async () => {
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => sampleFeedbackEn,
      });

      const okRes = await fetchStatusFeedbackDraft(
        sampleProduct.id,
        sampleTicket.id,
        "en",
        mockFetch as unknown as typeof fetch,
      );
      expect(mockFetch).toHaveBeenCalledWith(
        `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/status-feedback?locale=en`,
        { credentials: "same-origin" },
      );
      expect(okRes).toEqual({ ok: true, data: sampleFeedbackEn });

      const errFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ message: "invalid_locale" }),
      });
      const errRes = await fetchStatusFeedbackDraft(
        sampleProduct.id,
        sampleTicket.id,
        "en",
        errFetch as unknown as typeof fetch,
      );
      expect(errRes.ok).toBe(false);
    });

    it("copies subject and body via clipboard and handles unavailable clipboard", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      const ok = await copyStatusFeedbackText(sampleFeedbackVi, { writeText });
      expect(ok).toBe(true);
      expect(writeText).toHaveBeenCalledWith(
        `${sampleFeedbackVi.subject}\n\n${sampleFeedbackVi.body}`,
      );

      const fail = await copyStatusFeedbackText(sampleFeedbackVi, undefined);
      expect(fail).toBe(false);
    });

    it("renders compact error notice without breaking the page when statusFeedbackUnavailable is true", () => {
      const html = renderToStaticMarkup(
        createElement(StatusFeedbackPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialDraft: null,
          initialUnavailable: true,
        }),
      );
      expect(html).toContain('data-testid="ticket-status-feedback-panel"');
      expect(html).toContain('data-testid="status-feedback-error"');
      expect(html).toContain("Không thể tải bản nháp phản hồi trạng thái");
    });

    it("shows publish button only when canPublish is true and draft is not blocked (P8-10C)", () => {
      const unblockedDraft: SupportTicketStatusFeedbackResponse = {
        ...sampleFeedbackVi,
        messageKind: "acknowledged",
        claims: ["ticket_received"],
        blocked: [],
      };

      const noPermHtml = renderToStaticMarkup(
        createElement(StatusFeedbackPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialDraft: unblockedDraft,
          canPublish: false,
        }),
      );
      expect(noPermHtml).not.toContain('data-testid="status-feedback-publish-btn"');
      expect(noPermHtml).not.toContain("Gửi vào widget");

      const blockedHtml = renderToStaticMarkup(
        createElement(StatusFeedbackPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialDraft: sampleFeedbackVi,
          canPublish: true,
        }),
      );
      expect(blockedHtml).not.toContain('data-testid="status-feedback-publish-btn"');
      expect(blockedHtml).not.toContain("Gửi vào widget");

      const allowedHtml = renderToStaticMarkup(
        createElement(StatusFeedbackPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialDraft: unblockedDraft,
          canPublish: true,
        }),
      );
      expect(allowedHtml).toContain('data-testid="status-feedback-publish-btn"');
      expect(allowedHtml).toContain("Gửi vào widget");
    });

    it("publishes approved status feedback via POST .../status-feedback/publish and handles errors (P8-10C)", async () => {
      const publishedPayload: SupportTicketStatusFeedbackPublishResponse = {
        messageId: "44444444-4444-4444-8444-444444444444",
        conversationId: sampleTicket.conversation_id,
        ticketId: sampleTicket.id,
        locale: "vi",
        messageKind: "acknowledged",
        draftSha256: sampleFeedbackVi.draftSha256,
        publishedAt: "2026-12-20T10:00:00.000Z",
        publishedByGithubUserId: 900000001,
      };
      const okFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => publishedPayload,
      });

      const okRes = await publishStatusFeedback(
        sampleProduct.id,
        sampleTicket.id,
        {
          locale: "vi",
          messageKind: "acknowledged",
          expectedDraftSha256: sampleFeedbackVi.draftSha256,
        },
        okFetch as unknown as typeof fetch,
      );
      expect(okFetch).toHaveBeenCalledWith(
        `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/status-feedback/publish`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            locale: "vi",
            messageKind: "acknowledged",
            expectedDraftSha256: sampleFeedbackVi.draftSha256,
          }),
        },
      );
      expect(okRes).toEqual({ ok: true, data: publishedPayload });

      const errFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ message: "draft_changed" }),
      });
      const errRes = await publishStatusFeedback(
        sampleProduct.id,
        sampleTicket.id,
        {
          locale: "vi",
          messageKind: "acknowledged",
          expectedDraftSha256: sampleFeedbackVi.draftSha256,
        },
        errFetch as unknown as typeof fetch,
      );
      expect(errRes.ok).toBe(false);

      const panelSrc = fs.readFileSync(
        path.resolve(__dirname, "./status-feedback-panel.tsx"),
        "utf8",
      );
      expect(panelSrc).toContain("Người dùng cuối sẽ thấy nội dung này trong widget");
      expect(panelSrc).toContain("publishedByGithubUserId");
      expect(panelSrc).toContain("publishedAt");
    });
  });

  describe("Manual duplicate link UI (P8-07C)", () => {
    const candA = "77777777-7777-4777-8777-777777777771";
    const candB = "77777777-7777-4777-8777-777777777772";

    const withCandidatesSuggestions = (): SupportTicketSuggestionsResponse => {
      const bundle = buildSupportSuggestionBundle({
        ticket: {
          id: plainTicket.id,
          product: sampleProduct.product_slug,
          kind: plainTicket.kind,
          status: plainTicket.status,
          title: plainTicket.title,
          description: plainTicket.description,
          has_evidence: false,
          release_version: plainTicket.release_version,
          created_at: plainTicket.created_at,
        },
        candidates: [
          {
            id: candA,
            product: sampleProduct.product_slug,
            title: plainTicket.title,
            description: plainTicket.description,
            kind: plainTicket.kind,
            release_version: plainTicket.release_version,
            status: "open",
            created_at: "2026-12-06T01:00:00.000Z",
          },
          {
            id: candB,
            product: sampleProduct.product_slug,
            title: `${plainTicket.title} khác`,
            description: plainTicket.description,
            kind: plainTicket.kind,
            release_version: plainTicket.release_version,
            status: "open",
            created_at: "2026-12-06T02:00:00.000Z",
          },
        ],
        requested_by: { github_user_id: 900000003, role: "maintainer" },
        locale: "vi",
      });
      return {
        ticket_id: plainTicket.id,
        generated_at: "2026-12-20T08:00:00.000Z",
        bundle,
        linked_task: null,
        severity_decision: null,
        requiresHuman: true,
      };
    };

    it("shows mark/unmark buttons only when canManageDuplicates is true and renders policy note", () => {
      const linkedTicket: SupportAdminTicketDetail = {
        ...plainTicket,
        duplicateOf: { id: candA, title: "Canonical <script>alert(9)</script>" },
        duplicates: [{ id: candB, title: "Child ticket <img src=x>" }],
      };
      const suggestions = withCandidatesSuggestions();

      const htmlWithWrite = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: linkedTicket,
          suggestions,
          canManageDuplicates: true,
        }),
      );
      expect(htmlWithWrite).toContain(DUPLICATE_POLICY_NOTE);
      expect(htmlWithWrite).toContain(`data-testid="duplicate-of-current"`);
      expect(htmlWithWrite).toContain(`Trùng với ticket `);
      expect(htmlWithWrite).toContain(`#${candA}`);
      expect(htmlWithWrite).toContain(`data-testid="duplicate-unlink-btn"`);
      expect(htmlWithWrite).toContain("Gỡ đánh dấu");
      expect(htmlWithWrite).toContain(`data-testid="duplicate-mark-btn-${candB}"`);
      expect(htmlWithWrite).toContain("Đánh dấu trùng với ticket này");
      expect(htmlWithWrite).toContain(`data-testid="duplicate-backlinks"`);
      expect(htmlWithWrite).not.toContain("<script>");
      expect(htmlWithWrite).toContain("&lt;script&gt;alert(9)&lt;/script&gt;");
      expect(htmlWithWrite).toContain("&lt;img src=x&gt;");

      const htmlWithoutWrite = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: linkedTicket,
          suggestions,
          canManageDuplicates: false,
        }),
      );
      expect(htmlWithoutWrite).toContain(DUPLICATE_POLICY_NOTE);
      expect(htmlWithoutWrite).toContain(`data-testid="duplicate-of-current"`);
      expect(htmlWithoutWrite).not.toContain("Đánh dấu trùng với ticket này");
      expect(htmlWithoutWrite).not.toContain("Gỡ đánh dấu");
      expect(htmlWithoutWrite).not.toContain("duplicate-unlink-btn");
      expect(htmlWithoutWrite).not.toContain("duplicate-mark-btn-");
    });

    it("renders in-page confirmation box with confirm and cancel actions without window.confirm", () => {
      const suggestions = withCandidatesSuggestions();
      const linkConfirmHtml = renderToStaticMarkup(
        createElement(DuplicateSuggestionsSection, {
          productId: sampleProduct.id,
          productSlug: sampleProduct.project_slug,
          ticketId: plainTicket.id,
          candidates: suggestions.bundle.duplicates.candidates,
          globalReasons: suggestions.bundle.duplicates.reasons,
          initialDuplicateOf: null,
          duplicates: [],
          canManageDuplicates: true,
          initialPendingAction: { kind: "link", targetId: candA },
        }),
      );
      expect(linkConfirmHtml).toContain('data-testid="duplicate-confirm-box"');
      expect(linkConfirmHtml).toContain(formatPendingConfirmation({ kind: "link", targetId: candA }));
      expect(linkConfirmHtml).toContain('data-testid="duplicate-confirm-submit"');
      expect(linkConfirmHtml).toContain("Xác nhận");
      expect(linkConfirmHtml).toContain('data-testid="duplicate-confirm-cancel"');
      expect(linkConfirmHtml).toContain("Huỷ");

      const hiddenForReadonly = renderToStaticMarkup(
        createElement(DuplicateSuggestionsSection, {
          productId: sampleProduct.id,
          productSlug: sampleProduct.project_slug,
          ticketId: plainTicket.id,
          candidates: suggestions.bundle.duplicates.candidates,
          globalReasons: suggestions.bundle.duplicates.reasons,
          initialDuplicateOf: null,
          duplicates: [],
          canManageDuplicates: false,
          initialPendingAction: { kind: "link", targetId: candA },
        }),
      );
      expect(hiddenForReadonly).not.toContain('data-testid="duplicate-confirm-box"');
    });

    it("calls PUT/DELETE endpoints via linkDuplicateTicket and unlinkDuplicateTicket helpers", async () => {
      const putFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ticket_id: plainTicket.id,
          duplicateOf: { id: candA, title: "Canonical" },
          linked_by_github_user_id: 900000003,
          created_at: "2026-12-20T10:00:00.000Z",
          requiresHuman: true,
        }),
      });
      const putRes = await linkDuplicateTicket(
        sampleProduct.id,
        plainTicket.id,
        candA,
        putFetch as unknown as typeof fetch,
      );
      expect(putFetch).toHaveBeenCalledWith(
        `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(plainTicket.id)}/duplicate-of`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ duplicateOfTicketId: candA }),
          credentials: "same-origin",
        },
      );
      expect(putRes.ok).toBe(true);

      const delFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ticket_id: plainTicket.id,
          removed: true,
          requiresHuman: true,
        }),
      });
      const delRes = await unlinkDuplicateTicket(
        sampleProduct.id,
        plainTicket.id,
        delFetch as unknown as typeof fetch,
      );
      expect(delFetch).toHaveBeenCalledWith(
        `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(plainTicket.id)}/duplicate-of`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
        },
      );
      expect(delRes.ok).toBe(true);

      const errFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({ message: "Forbidden" }),
      });
      const errRes = await linkDuplicateTicket(
        sampleProduct.id,
        plainTicket.id,
        candA,
        errFetch as unknown as typeof fetch,
      );
      expect(errRes.ok).toBe(false);
    });

    it("passes canManageDuplicates from task:write on SupportTicketDetailPage", async () => {
      const detailTicket: SupportAdminTicketDetail = {
        ...plainTicket,
        duplicateOf: { id: candA, title: "Canonical issue" },
        duplicates: [],
      };
      mockApiGet.mockResolvedValueOnce(makeMe("maintainer"));
      mockApiGet.mockResolvedValueOnce(sampleProduct);
      mockApiGet.mockResolvedValueOnce(detailTicket);
      mockApiGet.mockResolvedValueOnce(withCandidatesSuggestions());
      mockApiGet.mockResolvedValueOnce(null);

      const element = await SupportTicketDetailPage({
        params: Promise.resolve({ slug: "demo-project", ticketId: plainTicket.id }),
      });
      const html = renderToStaticMarkup(element);
      expect(html).toContain("Đánh dấu trùng với ticket này");
      expect(html).toContain("Gỡ đánh dấu");
    });
  });

  describe("External evidence section (P8-06E)", () => {
    const sampleEvidenceLink: SupportTicketEvidenceLink = {
      id: "88888888-8888-4888-8888-888888888881",
      product_id: sampleProduct.id,
      product_env_id: sampleTicket.product_env_id,
      ticket_id: sampleTicket.id,
      provider: "sentry",
      external_ref_id: "0123456789abcdef0123456789abcdef",
      external_url:
        "https://sentry.io/organizations/acme-org/issues/123/events/0123456789abcdef0123456789abcdef/",
      summary_redacted: "TypeError: Cannot read properties of null <script>alert(1)</script>",
      metadata_redacted: {
        eventID: "0123456789abcdef0123456789abcdef",
        platform: "javascript",
        environment: "staging",
      },
      fetch_status: "linked",
      last_error_code: null,
      fetched_by_user_id: "99999999-9999-4999-8999-999999999991",
      fetched_by_github_user_id: 900000003,
      fetched_at: "2026-11-30T17:30:00.000Z",
      created_at: "2026-11-30T17:30:00.000Z",
      updated_at: "2026-11-30T17:30:00.000Z",
    };

    it("hides the fetch button when feature flag is off, permission is missing, or ticket lacks consent", () => {
      const flagOff = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          evidenceFeatureEnabled: false,
          canFetchEvidence: true,
        }),
      );
      expect(flagOff).toContain('data-testid="ticket-external-evidence-disabled"');
      expect(flagOff).not.toContain('data-testid="fetch-sentry-evidence-btn"');
      expect(flagOff).not.toContain("Lấy bằng chứng");
      expect(flagOff).not.toContain('data-testid="posthog-evidence-form"');

      const noPerm = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          evidenceFeatureEnabled: true,
          canFetchEvidence: false,
        }),
      );
      expect(noPerm).not.toContain('data-testid="fetch-sentry-evidence-btn"');
      expect(noPerm).not.toContain("Lấy bằng chứng");
      expect(noPerm).not.toContain('data-testid="posthog-evidence-form"');

      const noConsent = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: { ...sampleTicket, evidence_consent: false },
          evidenceFeatureEnabled: true,
          canFetchEvidence: true,
        }),
      );
      expect(noConsent).toContain('data-testid="evidence-consent-missing"');
      expect(noConsent).not.toContain('data-testid="fetch-sentry-evidence-btn"');
      expect(noConsent).not.toContain("Lấy bằng chứng");
      expect(noConsent).not.toContain('data-testid="posthog-evidence-form"');

      const allowed = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: { ...sampleTicket, evidence_consent: true },
          evidenceFeatureEnabled: true,
          canFetchEvidence: true,
        }),
      );
      expect(allowed).toContain('data-testid="fetch-sentry-evidence-btn"');
      expect(allowed).toContain("Lấy bằng chứng");
      expect(allowed).toContain('data-testid="posthog-evidence-form"');
      expect(allowed).toContain("Gắn link PostHog");
      expect(allowed).toContain(POSTHOG_USER_PASTED_NOTE);
    });

    it("renders summary_redacted as escaped plain text, masks summary/metadata, and formats fetched_at in org timezone", () => {
      const html = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          evidenceFeatureEnabled: true,
          evidenceLinks: [sampleEvidenceLink],
          canFetchEvidence: true,
          timezone: "UTC",
        }),
      );

      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).toMatch(/data-capture-mask=""[^>]*data-testid="evidence-link-masked-/);
      expect(html).toMatch(/data-testid="evidence-link-summary-[^"]*"[^>]*data-capture-mask=""/);
      expect(html).toMatch(/data-testid="evidence-link-metadata-[^"]*"[^>]*data-capture-mask=""/);
      expect(html).toContain("30/11/2026");
      expect(html).toContain("UTC)");
      expect(html).not.toContain("UTC+7");
      expect(html).toContain(
        `<a href="${sampleEvidenceLink.external_url}" target="_blank" rel="noopener noreferrer"`,
      );
    });

    it("blocks javascript:, http:, data:, and userinfo URLs from rendering as <a>", () => {
      expect(isSafeExternalHttpsUrl("https://sentry.io/org/issues/1/")).toBe(true);
      expect(isSafeExternalHttpsUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeExternalHttpsUrl("http://sentry.io/org/issues/1/")).toBe(false);
      expect(isSafeExternalHttpsUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(isSafeExternalHttpsUrl("https://user:pass@sentry.io/org/issues/1/")).toBe(false);

      const unsafeLinks: SupportTicketEvidenceLink[] = [
        {
          ...sampleEvidenceLink,
          id: "88888888-8888-4888-8888-888888888882",
          external_url: "javascript:alert(1)",
        },
        {
          ...sampleEvidenceLink,
          id: "88888888-8888-4888-8888-888888888883",
          external_url: "http://sentry.io/organizations/acme/issues/1/",
        },
      ];
      const html = renderToStaticMarkup(
        createElement(ExternalEvidenceSection, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          evidenceFeatureEnabled: true,
          initialLinks: unsafeLinks,
          canFetchEvidence: false,
          hasConsent: true,
        }),
      );

      expect(html).not.toContain("<a ");
      expect(html).not.toContain('href="javascript:');
      expect(html).not.toContain('href="http://');
      expect(html).toContain('data-testid="evidence-link-unsafe-url-88888888-8888-4888-8888-888888888882"');
      expect(html).toContain('data-testid="evidence-link-unsafe-url-88888888-8888-4888-8888-888888888883"');
    });

    it("renders Vietnamese error messages for scope_mismatch, not_found, and failed statuses", () => {
      expect(formatEvidenceFetchError("scope_mismatch", "scope_mismatch")).toContain("scope_mismatch");
      expect(formatEvidenceFetchError("not_found", "sentry_not_found")).toContain("not_found");
      expect(formatEvidenceFetchError("failed", "timeout")).toContain("quá thời gian");
      expect(formatEvidenceFetchError("linked", null)).toBeNull();

      const errorLinks: SupportTicketEvidenceLink[] = [
        {
          ...sampleEvidenceLink,
          id: "88888888-8888-4888-8888-888888888884",
          external_url: null,
          summary_redacted: null,
          metadata_redacted: null,
          fetch_status: "scope_mismatch",
          last_error_code: "scope_mismatch",
        },
        {
          ...sampleEvidenceLink,
          id: "88888888-8888-4888-8888-888888888885",
          external_url: null,
          summary_redacted: null,
          metadata_redacted: null,
          fetch_status: "not_found",
          last_error_code: "sentry_not_found",
        },
        {
          ...sampleEvidenceLink,
          id: "88888888-8888-4888-8888-888888888886",
          external_url: null,
          summary_redacted: null,
          metadata_redacted: null,
          fetch_status: "failed",
          last_error_code: "unauthorized",
        },
      ];

      const html = renderToStaticMarkup(
        createElement(ExternalEvidenceSection, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          evidenceFeatureEnabled: true,
          initialLinks: errorLinks,
          canFetchEvidence: true,
          hasConsent: true,
        }),
      );

      expect(html).toContain("không khớp project hoặc môi trường");
      expect(html).toContain("Không tìm thấy sự kiện tương ứng trên Sentry");
      expect(html).toContain("Xác thực với Sentry thất bại");
    });

    it("posts { provider: 'sentry' } using session credentials and translates API errors", async () => {
      const originalFetch = globalThis.fetch;
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: async () => sampleEvidenceLink,
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          json: async () => ({ message: "connector_disabled" }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          json: async () => ({ message: "connector_secret_unavailable" }),
        });
      globalThis.fetch = mockFetch as unknown as typeof fetch;
      try {
        const okRes = await fetchTicketSentryEvidence(sampleProduct.id, sampleTicket.id);
        expect(okRes.ok).toBe(true);
        expect(mockFetch).toHaveBeenNthCalledWith(
          1,
          `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/evidence-links`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ provider: "sentry" }),
            credentials: "same-origin",
          },
        );

        const disabledRes = await fetchTicketSentryEvidence(sampleProduct.id, sampleTicket.id);
        expect(disabledRes.ok).toBe(false);
        if (!disabledRes.ok) {
          expect(disabledRes.error).toContain("Connector Sentry đang tắt");
        }

        const secretRes = await fetchTicketSentryEvidence(sampleProduct.id, sampleTicket.id);
        expect(secretRes.ok).toBe(false);
        if (!secretRes.ok) {
          expect(secretRes.error).toContain("Không đọc được secret");
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("passes evidenceFeatureEnabled and evidenceLinks on SupportTicketDetailPage", async () => {
      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(sampleTicket)
        .mockResolvedValueOnce(suggestionsFor(sampleTicket))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce({ items: [sampleEvidenceLink] });

      const htmlOn = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
        }),
      );
      expect(htmlOn).toContain('data-testid="fetch-sentry-evidence-btn"');
      expect(htmlOn).toContain(sampleEvidenceLink.external_ref_id);

      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(sampleTicket)
        .mockResolvedValueOnce(suggestionsFor(sampleTicket))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce(null);

      const htmlOff = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
        }),
      );
      expect(htmlOff).toContain('data-testid="ticket-external-evidence-disabled"');
      expect(htmlOff).not.toContain('data-testid="fetch-sentry-evidence-btn"');

      const extSrc = fs.readFileSync(
        path.resolve(__dirname, "./external-evidence-section.tsx"),
        "utf8",
      );
      expect(extSrc).not.toContain("dangerouslySetInnerHTML");
      expect(extSrc).not.toContain("innerHTML");
    });

    it("renders PostHog user-pasted link with rel='noopener noreferrer', note, and blocks javascript:/http: URLs (P8-06D)", async () => {
      const posthogLink: SupportTicketEvidenceLink = {
        ...sampleEvidenceLink,
        id: "88888888-8888-4888-8888-888888888890",
        provider: "posthog",
        external_ref_id: "0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
        external_url: "https://us.posthog.com/project/42/replay/0190a1b2-c3d4-7e5f-8a9b-0123456789ab",
        summary_redacted: null,
        metadata_redacted: { source: "user_pasted" },
        fetch_status: "linked",
        last_error_code: null,
      };
      const unsafePosthogLinks: SupportTicketEvidenceLink[] = [
        posthogLink,
        {
          ...posthogLink,
          id: "88888888-8888-4888-8888-888888888891",
          external_url: "javascript:alert(1)",
        },
        {
          ...posthogLink,
          id: "88888888-8888-4888-8888-888888888892",
          external_url: "http://us.posthog.com/project/42/replay/unsafe",
        },
      ];

      const html = renderToStaticMarkup(
        createElement(ExternalEvidenceSection, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          evidenceFeatureEnabled: true,
          initialLinks: unsafePosthogLinks,
          canFetchEvidence: false,
          hasConsent: true,
        }),
      );

      expect(html).toContain(
        `<a href="${posthogLink.external_url}" target="_blank" rel="noopener noreferrer"`,
      );
      expect(html).toContain("Xem chi tiết trên PostHog");
      expect(html).toContain(POSTHOG_USER_PASTED_NOTE);
      expect(html).not.toContain('href="javascript:');
      expect(html).not.toContain('href="http://');
      expect(html).toContain('data-testid="evidence-link-unsafe-url-88888888-8888-4888-8888-888888888891"');
      expect(html).toContain('data-testid="evidence-link-unsafe-url-88888888-8888-4888-8888-888888888892"');

      const originalFetch = globalThis.fetch;
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => posthogLink,
      });
      globalThis.fetch = mockFetch as unknown as typeof fetch;
      try {
        const res = await linkTicketPosthogEvidence(sampleProduct.id, sampleTicket.id, {
          external_url: posthogLink.external_url!,
          external_ref_id: posthogLink.external_ref_id,
        });
        expect(res.ok).toBe(true);
        expect(mockFetch).toHaveBeenCalledWith(
          `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/evidence-links`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider: "posthog",
              external_url: posthogLink.external_url,
              external_ref_id: posthogLink.external_ref_id,
            }),
            credentials: "same-origin",
          },
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("Ticket status transition UI (TICKET-STATUS-1)", () => {
    beforeEach(() => {
      mockApiGet.mockReset();
    });

    it("renders 'Trạng thái' section with status badge only when caller lacks task:write", () => {
      const html = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          canChangeStatus: false,
        }),
      );

      expect(html).toContain('data-testid="ticket-status-section"');
      expect(html).toContain("<h2>Trạng thái</h2>");
      expect(html).toContain("Mở (open)");
      expect(html).not.toContain('data-testid="ticket-status-form"');
      expect(html).not.toContain('data-testid="ticket-status-reason"');
    });

    it("shows allowed transitions per current status (open, triaged, closed) for caller with task:write", () => {
      const openHtml = renderToStaticMarkup(
        createElement(TicketStatusActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          currentStatus: "open",
        }),
      );
      expect(openHtml).toContain('data-testid="ticket-status-form"');
      expect(openHtml).toContain('data-testid="ticket-status-reason"');
      expect(openHtml).toContain('data-testid="ticket-status-btn-triaged"');
      expect(openHtml).toContain('data-testid="ticket-status-btn-closed"');
      expect(openHtml).not.toContain('data-testid="ticket-status-btn-open"');

      const triagedHtml = renderToStaticMarkup(
        createElement(TicketStatusActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          currentStatus: "triaged",
        }),
      );
      expect(triagedHtml).toContain('data-testid="ticket-status-btn-open"');
      expect(triagedHtml).toContain('data-testid="ticket-status-btn-closed"');
      expect(triagedHtml).not.toContain('data-testid="ticket-status-btn-triaged"');

      const closedHtml = renderToStaticMarkup(
        createElement(TicketStatusActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          currentStatus: "closed",
        }),
      );
      expect(closedHtml).toContain('data-testid="ticket-status-btn-open"');
      expect(closedHtml).not.toContain('data-testid="ticket-status-btn-triaged"');
      expect(closedHtml).not.toContain('data-testid="ticket-status-btn-closed"');
    });

    it("uses ConfirmDialog with exact retention warning message when closing and has no window.confirm or inline style", () => {
      const statusSrc = fs.readFileSync(
        path.resolve(__dirname, "./ticket-status-actions.tsx"),
        "utf8",
      );
      expect(statusSrc).toContain("ConfirmDialog");
      expect(statusSrc).toContain(
        "Ticket đã đóng sẽ bị xoá sau thời hạn lưu trữ nếu job xoá dữ liệu được bật. Có thể mở lại trước đó.",
      );
      expect(TICKET_STATUS_CLOSE_CONFIRM_MESSAGE).toBe(
        "Ticket đã đóng sẽ bị xoá sau thời hạn lưu trữ nếu job xoá dữ liệu được bật. Có thể mở lại trước đó.",
      );
      expect(statusSrc).not.toContain("dangerouslySetInnerHTML");
      expect(statusSrc).not.toContain("window.confirm");
      expect(statusSrc).not.toMatch(/\bconfirm\s*\(/);
      expect(statusSrc).not.toContain("style={{");
    });

    it("passes canChangeStatus from task:write on SupportTicketDetailPage and translates 409 conflict to Vietnamese reload hint", async () => {
      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(sampleTicket)
        .mockResolvedValueOnce(suggestionsFor(sampleTicket))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce(null);

      const html = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
        }),
      );
      expect(html).toContain('data-testid="ticket-status-form"');

      const originalFetch = globalThis.fetch;
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ message: "ticket_status_conflict", currentStatus: "closed" }),
      });
      globalThis.fetch = mockFetch as unknown as typeof fetch;
      try {
        const res = await changeTicketStatus(sampleProduct.id, sampleTicket.id, {
          from: "open",
          to: "triaged",
          reason: "Thử chuyển trạng thái",
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.status).toBe(409);
          expect(res.error).toContain("tải lại trang");
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("Ticket SLA badges & detail section (TICKET-SLA-1)", () => {
    const baseCreatedAt = "2026-12-30T00:00:00.000Z"; // 07:00 Asia/Ho_Chi_Minh

    function ticketWithSla(
      overrides: Partial<SupportAdminTicket>,
      slaInput: Parameters<typeof computeTicketSla>[0],
    ): SupportAdminTicket {
      return {
        ...sampleTicket,
        ...overrides,
        sla: computeTicketSla(slaInput),
      };
    }

    it("renders 'Chưa có SEV nên chưa tính SLA' in both list and detail when state is no_severity", () => {
      const noSev = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333341" },
        {
          severity: null,
          status: "open",
          createdAt: baseCreatedAt,
          closedAt: null,
          responses: [],
          now: "2026-12-30T00:10:00.000Z",
        },
      );

      const listHtml = renderToStaticMarkup(
        createElement(SupportTicketsListView, {
          product: sampleProduct,
          tickets: { items: [noSev], limit: 50, offset: 0 },
          statusFilter: "",
        }),
      );
      expect(listHtml).toContain(`data-testid="ticket-sla-badge-${noSev.id}"`);
      expect(listHtml).toContain("Chưa có SEV nên chưa tính SLA");

      const detailHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: noSev,
        }),
      );
      expect(detailHtml).toContain('data-testid="ticket-sla-section"');
      expect(detailHtml).toContain('data-testid="ticket-sla-badge"');
      expect(detailHtml).toContain("Chưa có SEV nên chưa tính SLA");
    });

    it("renders Vietnamese labels, Asia/Ho_Chi_Minh times, and non-color indicators for on_track, due_soon, overdue, and stopped", () => {
      const onTrack = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333342", status: "open" },
        {
          severity: "SEV2", // 60m -> 01:00 UTC = 08:00 Asia/Ho_Chi_Minh
          status: "open",
          createdAt: baseCreatedAt,
          closedAt: null,
          responses: [],
          now: "2026-12-30T00:20:00.000Z",
        },
      );

      const dueSoon = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333343", status: "triaged" },
        {
          severity: "SEV1", // 15m -> 00:15 UTC = 07:15 Asia/Ho_Chi_Minh
          status: "triaged",
          createdAt: baseCreatedAt,
          closedAt: null,
          responses: [],
          now: "2026-12-30T00:12:00.000Z",
        },
      );

      const overdue = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333344", status: "open" },
        {
          severity: "SEV1",
          status: "open",
          createdAt: baseCreatedAt,
          closedAt: null,
          responses: [],
          now: "2026-12-30T00:20:00.000Z",
        },
      );

      const stopped = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333345", status: "closed" },
        {
          severity: "SEV2",
          status: "closed",
          createdAt: baseCreatedAt,
          closedAt: "2026-12-30T00:30:00.000Z", // 07:30 Asia/Ho_Chi_Minh
          responses: [],
          now: "2026-12-30T02:00:00.000Z",
        },
      );

      const listHtml = renderToStaticMarkup(
        createElement(SupportTicketsListView, {
          product: sampleProduct,
          tickets: {
            items: [onTrack, dueSoon, overdue, stopped],
            limit: 50,
            offset: 0,
          },
          statusFilter: "",
          timezone: "UTC", // SLA display must still show Asia/Ho_Chi_Minh
        }),
      );
      expect(listHtml).toContain("Đúng hạn");
      expect(listHtml).toContain("Còn 40 phút");
      expect(listHtml).toContain("Sắp đến hạn");
      expect(listHtml).toContain("Còn 3 phút");
      expect(listHtml).toContain("Quá hạn");
      expect(listHtml).toContain("Quá 5 phút");
      expect(listHtml).toContain("Đã dừng (đã đóng)");
      expect(listHtml).toContain("Asia/Ho_Chi_Minh");

      // Detail views for each state
      for (const [t, expectedText] of [
        [onTrack, "Đúng hạn"],
        [dueSoon, "Sắp đến hạn"],
        [overdue, "Quá hạn"],
        [stopped, "Đã dừng (đã đóng)"],
      ] as const) {
        const html = renderToStaticMarkup(
          createElement(SupportTicketDetailView, {
            product: sampleProduct,
            ticket: t,
            timezone: "UTC",
          }),
        );
        expect(html).toContain('data-testid="ticket-sla-section"');
        expect(html).toContain(expectedText);
        expect(html).toContain("Asia/Ho_Chi_Minh");
        expect(html).toContain("24/7");
      }

      // Responded ticket shows both first_response met and next_update deadline
      const withNextUpdate = ticketWithSla(
        { id: "33333333-3333-4333-8333-333333333346", status: "triaged" },
        {
          severity: "SEV1",
          status: "triaged",
          createdAt: baseCreatedAt,
          closedAt: null,
          responses: ["2026-12-30T00:05:00.000Z"],
          now: "2026-12-30T00:10:00.000Z",
        },
      );
      const nextHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: withNextUpdate,
        }),
      );
      expect(nextHtml).toContain("Đạt hạn");
      expect(nextHtml).toContain("Cập nhật định kỳ kế tiếp");
      expect(nextHtml).toContain("Còn 25 phút");
    });

    it("does not add filters or auto-refresh polling in tickets-views.tsx", () => {
      const src = fs.readFileSync(path.resolve(__dirname, "./tickets-views.tsx"), "utf8");
      expect(src).not.toContain("setInterval");
      expect(src).not.toContain("setTimeout");
      expect(src).not.toContain("style={{");
    });
  });

  describe("Ticket Hotfix link UI (TICKET-HOTFIX-1)", () => {
    const linkedHotfix = {
      incident_id: "INC-20261231-001",
      severity: "SEV1" as const,
      state: "INCIDENT_CONFIRMED" as const,
    };

    it("renders incident_id badge in ticket list when linked and em dash when unlinked", () => {
      const linkedTicket: SupportAdminTicket = {
        ...sampleTicket,
        id: "33333333-3333-4333-8333-333333333351",
        hotfix: linkedHotfix,
      };
      const unlinkedTicket: SupportAdminTicket = {
        ...sampleTicket,
        id: "33333333-3333-4333-8333-333333333352",
        hotfix: null,
      };

      const html = renderToStaticMarkup(
        createElement(SupportTicketsListView, {
          product: sampleProduct,
          tickets: { items: [linkedTicket, unlinkedTicket], limit: 50, offset: 0 },
          statusFilter: "",
        }),
      );
      expect(html).toContain(`data-testid="ticket-hotfix-badge-${linkedTicket.id}"`);
      expect(html).toContain("INC-20261231-001");
      expect(html).not.toContain(`data-testid="ticket-hotfix-badge-${unlinkedTicket.id}"`);
    });

    it("renders unlinked state for read-only caller vs caller with task:write", () => {
      const readonlyHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          canManageHotfix: false,
        }),
      );
      expect(readonlyHtml).toContain('data-testid="ticket-hotfix-section"');
      expect(readonlyHtml).toContain(TICKET_HOTFIX_POLICY_NOTE);
      expect(readonlyHtml).toContain('data-testid="ticket-hotfix-none"');
      expect(readonlyHtml).not.toContain('data-testid="ticket-hotfix-form"');

      const writeHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          canManageHotfix: true,
        }),
      );
      expect(writeHtml).toContain(TICKET_HOTFIX_POLICY_NOTE);
      expect(writeHtml).toContain('data-testid="ticket-hotfix-form"');
      expect(writeHtml).toContain('data-testid="ticket-hotfix-input"');
      expect(writeHtml).toContain('data-testid="ticket-hotfix-link-btn"');
      expect(writeHtml).toContain("Gắn hotfix");
    });

    it("renders linked state with incident_id, severity, state, and unlink button only when canManageHotfix is true", () => {
      const linkedTicket: SupportAdminTicket = {
        ...sampleTicket,
        hotfix: linkedHotfix,
      };
      const readonlyHtml = renderToStaticMarkup(
        createElement(TicketHotfixActions, {
          productId: sampleProduct.id,
          ticketId: linkedTicket.id,
          hotfix: linkedTicket.hotfix,
          canManageHotfix: false,
        }),
      );
      expect(readonlyHtml).toContain('data-testid="ticket-hotfix-linked"');
      expect(readonlyHtml).toContain("INC-20261231-001");
      expect(readonlyHtml).toContain("SEV1");
      expect(readonlyHtml).toContain("INCIDENT_CONFIRMED");
      expect(readonlyHtml).not.toContain('data-testid="ticket-hotfix-unlink-btn"');

      const writeHtml = renderToStaticMarkup(
        createElement(TicketHotfixActions, {
          productId: sampleProduct.id,
          ticketId: linkedTicket.id,
          hotfix: linkedTicket.hotfix,
          canManageHotfix: true,
        }),
      );
      expect(writeHtml).toContain('data-testid="ticket-hotfix-unlink-btn"');
      expect(writeHtml).toContain("Gỡ liên kết");
    });

    it("uses ConfirmDialog without window.confirm or inline style and translates error codes cleanly", async () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, "./ticket-hotfix-actions.tsx"),
        "utf8",
      );
      expect(src).toContain("ConfirmDialog");
      expect(src).toContain(TICKET_HOTFIX_POLICY_NOTE);
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toContain("window.confirm");
      expect(src).not.toMatch(/\bconfirm\s*\(/);
      expect(src).not.toContain("style={{");

      const originalFetch = globalThis.fetch;
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 422,
          json: async () => ({ message: "severity_not_hotfix_eligible" }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          json: async () => ({ message: "ticket_hotfix_already_linked" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            ticket_id: sampleTicket.id,
            hotfix_id: "77777777-7777-4777-8777-777777777777",
            incident_id: "INC-20261231-001",
            removed: true,
            requiresHuman: true,
          }),
        });
      globalThis.fetch = mockFetch as unknown as typeof fetch;
      try {
        const err422 = await linkTicketHotfix(sampleProduct.id, sampleTicket.id, "INC-20261231-001");
        expect(err422.ok).toBe(false);
        if (!err422.ok) expect(err422.error).toContain("SEV1 hoặc SEV2");

        const err409 = await linkTicketHotfix(sampleProduct.id, sampleTicket.id, "INC-20261231-002");
        expect(err409.ok).toBe(false);
        if (!err409.ok) expect(err409.error).toContain("đã gắn với một hotfix khác");

        const okDel = await unlinkTicketHotfix(sampleProduct.id, sampleTicket.id);
        expect(okDel.ok).toBe(true);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("passes canManageHotfix from task:write on SupportTicketDetailPage", async () => {
      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(sampleTicket)
        .mockResolvedValueOnce(suggestionsFor(sampleTicket))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce(null);

      const html = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
        }),
      );
      expect(html).toContain('data-testid="ticket-hotfix-form"');
      expect(html).toContain(TICKET_HOTFIX_POLICY_NOTE);
    });
  });

  describe("Ticket Fix Verification UI (TICKET-FIXED-1)", () => {
    const sampleEligibleRelease = {
      product_release_id: "77777777-7777-4777-8777-777777777701",
      deployment_record_id: "77777777-7777-4777-8777-777777777702",
      release_version: "1.4.0",
      target_sha: "a".repeat(40),
      release_manifest_digest: `sha256:${"b".repeat(64)}`,
      deployed_at: "2026-12-31T01:00:00.000Z",
    };

    const sampleFixedRecord = {
      id: "77777777-7777-4777-8777-777777777703",
      seq: 3,
      outcome: "fixed" as const,
      product_release_id: sampleEligibleRelease.product_release_id,
      deployment_record_id: sampleEligibleRelease.deployment_record_id,
      release_version: "1.4.0",
      target_sha: sampleEligibleRelease.target_sha,
      release_manifest_digest: sampleEligibleRelease.release_manifest_digest,
      deployed_at: sampleEligibleRelease.deployed_at,
      method: "uat" as const,
      reason: null,
      verified_by_github_user_id: 900000003,
      verified_at: "2026-12-31T02:00:00.000Z",
    };

    it("renders non-bug note when ticket kind is question/feature without form controls", () => {
      const html = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: { ...sampleTicket, kind: "question" },
          canVerifyFix: true,
        }),
      );
      expect(html).toContain('data-testid="ticket-fix-verification-section"');
      expect(html).toContain("<h2>Xác nhận đã sửa</h2>");
      expect(html).toContain('data-testid="fix-verification-not-a-bug"');
      expect(html).not.toContain('data-testid="fix-verification-confirm-btn"');
    });

    it("renders empty-release explanation when no deployed release is eligible and hides write controls when canVerify is false", () => {
      const noReleaseWrite = renderToStaticMarkup(
        createElement(TicketFixVerificationActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialData: {
            ticket_id: sampleTicket.id,
            latest: null,
            effective: false,
            invalid_reason: null,
            eligible_releases: [],
            requiresHuman: true,
          },
          canVerify: true,
        }),
      );
      expect(noReleaseWrite).toContain('data-testid="fix-verification-none"');
      expect(noReleaseWrite).toContain('data-testid="fix-verification-no-eligible-releases"');
      expect(noReleaseWrite).toContain(NO_ELIGIBLE_RELEASES_MESSAGE);
      expect(noReleaseWrite).not.toContain('data-testid="fix-verification-confirm-btn"');
      expect(noReleaseWrite).toContain('data-testid="fix-verification-reject-btn"');
      expect(noReleaseWrite).toContain("Chưa sửa xong");

      const readonlyHtml = renderToStaticMarkup(
        createElement(TicketFixVerificationActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialData: {
            ticket_id: sampleTicket.id,
            latest: null,
            effective: false,
            invalid_reason: null,
            eligible_releases: [sampleEligibleRelease],
            requiresHuman: true,
          },
          canVerify: false,
        }),
      );
      expect(readonlyHtml).not.toContain('data-testid="fix-verification-controls"');
      expect(readonlyHtml).not.toContain('data-testid="fix-verification-confirm-btn"');
    });

    it("renders eligible release selector, verification method selector, ConfirmDialog-backed confirm button, and all verification outcome states", () => {
      const eligibleData: SupportTicketFixVerificationGetResponse = {
        ticket_id: sampleTicket.id,
        latest: sampleFixedRecord,
        effective: true,
        invalid_reason: null,
        eligible_releases: [sampleEligibleRelease],
        requiresHuman: true,
      };
      const fixedHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          fixVerification: eligibleData,
          canVerifyFix: true,
        }),
      );
      expect(fixedHtml).toContain("Đã xác nhận sửa xong");
      expect(fixedHtml).toContain("1.4.0");
      expect(fixedHtml).toContain("uat");
      expect(fixedHtml).toContain('data-testid="fix-verification-release-select"');
      expect(fixedHtml).toContain('data-testid="fix-verification-method-select"');
      expect(fixedHtml).toContain('data-testid="fix-verification-confirm-btn"');
      expect(fixedHtml).toContain('data-testid="fix-verification-reject-btn"');

      const withdrawnHtml = renderToStaticMarkup(
        createElement(TicketFixVerificationActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialData: {
            ...eligibleData,
            effective: false,
            invalid_reason: "deployment_withdrawn",
            eligible_releases: [],
          },
          canVerify: true,
        }),
      );
      expect(withdrawnHtml).toContain("Xác nhận đã hết hiệu lực");
      expect(withdrawnHtml).toContain("withdrawn");

      const rejectedHtml = renderToStaticMarkup(
        createElement(TicketFixVerificationActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialData: {
            ticket_id: sampleTicket.id,
            latest: {
              ...sampleFixedRecord,
              outcome: "not_fixed",
              product_release_id: null,
              deployment_record_id: null,
              release_version: null,
              target_sha: null,
              release_manifest_digest: null,
              deployed_at: null,
              method: null,
              reason: "Vẫn lỗi <script>alert(1)</script>",
            },
            effective: false,
            invalid_reason: "not_fixed",
            eligible_releases: [sampleEligibleRelease],
            requiresHuman: true,
          },
          canVerify: true,
        }),
      );
      expect(rejectedHtml).toContain("Chưa sửa xong");
      expect(rejectedHtml).not.toContain("<script>");
      expect(rejectedHtml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");

      const unavailableHtml = renderToStaticMarkup(
        createElement(TicketFixVerificationActions, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialData: null,
          initialUnavailable: true,
          canVerify: false,
        }),
      );
      expect(unavailableHtml).toContain('data-testid="fix-verification-unavailable"');
    });

    it("uses ConfirmDialog without window.confirm/inline style, posts verification, translates 409/422 errors, and notifies StatusFeedbackPanel", async () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, "./ticket-fix-verification-actions.tsx"),
        "utf8",
      );
      expect(src).toContain("ConfirmDialog");
      expect(src).toContain(NO_ELIGIBLE_RELEASES_MESSAGE);
      expect(src).toContain(FIX_VERIFICATION_EVENT);
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toContain("window.confirm");
      expect(src).not.toMatch(/\bconfirm\s*\(/);
      expect(src).not.toContain("style={{");

      const panelSrc = fs.readFileSync(
        path.resolve(__dirname, "./status-feedback-panel.tsx"),
        "utf8",
      );
      expect(panelSrc).toContain("FIX_VERIFICATION_EVENT");

      const originalFetch = globalThis.fetch;
      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: async () => ({
            ticket_id: sampleTicket.id,
            verification: sampleFixedRecord,
            effective: true,
            invalid_reason: null,
            requiresHuman: true,
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 422,
          json: async () => ({ message: "release_not_deployed" }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          json: async () => ({ message: "deployment_withdrawn" }),
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 409,
          json: async () => ({ message: "newer_deployment_required" }),
        });
      globalThis.fetch = mockFetch as unknown as typeof fetch;
      try {
        const okRes = await submitFixVerification(sampleProduct.id, sampleTicket.id, {
          outcome: "fixed",
          product_release_id: sampleEligibleRelease.product_release_id,
          method: "uat",
        });
        expect(okRes.ok).toBe(true);
        expect(mockFetch).toHaveBeenNthCalledWith(
          1,
          `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/fix-verification`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              outcome: "fixed",
              product_release_id: sampleEligibleRelease.product_release_id,
              method: "uat",
            }),
            credentials: "same-origin",
          },
        );

        const err422 = await submitFixVerification(sampleProduct.id, sampleTicket.id, {
          outcome: "fixed",
          product_release_id: sampleEligibleRelease.product_release_id,
          method: "uat",
        });
        expect(err422.ok).toBe(false);
        if (!err422.ok) expect(err422.error).toContain("chưa có bản ghi deploy");

        const err409 = await submitFixVerification(sampleProduct.id, sampleTicket.id, {
          outcome: "fixed",
          product_release_id: sampleEligibleRelease.product_release_id,
          method: "uat",
        });
        expect(err409.ok).toBe(false);
        if (!err409.ok) expect(err409.error).toContain("withdrawn");

        const errReopen409 = await submitFixVerification(sampleProduct.id, sampleTicket.id, {
          outcome: "fixed",
          product_release_id: sampleEligibleRelease.product_release_id,
          method: "uat",
        });
        expect(errReopen409.ok).toBe(false);
        if (!errReopen409.ok) expect(errReopen409.error).toMatch(/mở lại.*bản deploy mới hơn/);
      } finally {
        globalThis.fetch = originalFetch;
      }

      // dispatchFixVerificationChanged is safe in SSR (no window)
      expect(() => dispatchFixVerificationChanged(sampleProduct.id, sampleTicket.id)).not.toThrow();
    });

    it("loads fix-verification on SupportTicketDetailPage for bug tickets and passes canVerifyFix", async () => {
      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(sampleTicket)
        .mockResolvedValueOnce(suggestionsFor(sampleTicket))
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          ticket_id: sampleTicket.id,
          latest: null,
          effective: false,
          invalid_reason: null,
          eligible_releases: [sampleEligibleRelease],
          requiresHuman: true,
        });

      const html = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
        }),
      );
      expect(html).toContain('data-testid="ticket-fix-verification-section"');
      expect(html).toContain('data-testid="fix-verification-confirm-btn"');
      expect(html).toContain("1.4.0");
    });
  });

  describe("AnswerSuggestionPanel (P8-03B)", () => {
    it("is hidden when supportAnswerEnabled is false or canSuggestAnswer is false", () => {
      const disabledHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          supportAnswerEnabled: false,
          canSuggestAnswer: true,
        }),
      );
      expect(disabledHtml).not.toContain('data-testid="support-answer-section"');

      const noPermHtml = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: sampleTicket,
          supportAnswerEnabled: true,
          canSuggestAnswer: false,
        }),
      );
      expect(noPermHtml).not.toContain('data-testid="support-answer-section"');
    });

    it("renders form prefilled with ticket title, warning disclaimer, and no Send button when enabled and permitted", () => {
      const html = renderToStaticMarkup(
        createElement(SupportTicketDetailView, {
          product: sampleProduct,
          ticket: plainTicket,
          supportAnswerEnabled: true,
          canSuggestAnswer: true,
        }),
      );
      expect(html).toContain('data-testid="support-answer-section"');
      expect(html).toContain("Gợi ý trả lời từ tài liệu");
      expect(html).toContain("Gợi ý do AI soạn, cần người kiểm tra trước khi gửi. Hệ thống không tự gửi.");
      expect(html).toContain(plainTicket.title);
      expect(html).toContain("Soạn gợi ý");
      expect(html).not.toContain(">Gửi<");
      expect(html).not.toContain(">Send<");
    });

    it("renders suggested answer as plain text (escapes HTML/script), citations with sha256, and copy button", () => {
      const suggested: SupportAnswerSuggestResponse = {
        status: "suggested",
        answer: 'Vào **Cài đặt** <script>alert("xss")</script> để đặt lại.',
        citations: [
          {
            doc_key: "kb-reset",
            revision: 3,
            title: "Hướng dẫn đặt lại <b>mật khẩu</b>",
            content_sha256: "a".repeat(64),
          },
        ],
        requiresHuman: true,
      };
      const html = renderToStaticMarkup(
        createElement(AnswerSuggestionPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialQuery: plainTicket.title,
          enabled: true,
          canSuggest: true,
          initialResult: suggested,
        }),
      );
      expect(html).toContain('data-testid="support-answer-result"');
      expect(html).toContain('data-testid="support-answer-text"');
      expect(html).toContain('data-testid="support-answer-copy"');
      expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
      expect(html).toContain("&lt;b&gt;mật khẩu&lt;/b&gt;");
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("<b>mật khẩu</b>");
      expect(html).toContain("kb-reset");
      expect(html).toContain("rev 3");
      expect(html).toContain("a".repeat(64));
      expect(html).not.toContain("dangerouslySetInnerHTML");

      const panelSrc = fs.readFileSync(path.resolve(__dirname, "answer-suggestion-panel.tsx"), "utf-8");
      expect(panelSrc).not.toContain("dangerouslySetInnerHTML");
    });

    it("renders no_source, budget-exceeded, and unconfigured states clearly", () => {
      const noSourceHtml = renderToStaticMarkup(
        createElement(AnswerSuggestionPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialQuery: plainTicket.title,
          enabled: true,
          canSuggest: true,
          initialResult: { status: "no_source" },
        }),
      );
      expect(noSourceHtml).toContain('data-testid="support-answer-no-source"');

      const budgetMsg = formatSupportAnswerError(429, { message: "org_budget_exceeded" });
      expect(budgetMsg).toMatch(/vượt hạn mức/);
      const budgetHtml = renderToStaticMarkup(
        createElement(AnswerSuggestionPanel, {
          productId: sampleProduct.id,
          ticketId: sampleTicket.id,
          initialQuery: plainTicket.title,
          enabled: true,
          canSuggest: true,
          initialError: budgetMsg,
        }),
      );
      expect(budgetHtml).toContain('data-testid="support-answer-error"');
      expect(budgetHtml).toContain("vượt hạn mức");

      expect(formatSupportAnswerError(422, { message: "org_budget_not_configured" })).toMatch(
        /chưa được cấu hình ngân sách/,
      );
      expect(formatSupportAnswerError(422, { message: "provider_key_unavailable" })).toMatch(
        /Chưa cấu hình.*Anthropic/,
      );
      expect(formatSupportAnswerError(403, { message: "support_answer_disabled", reason: "flag_disabled" })).toMatch(
        /SUPPORT_ANSWER_ENABLED=false/,
      );
      expect(formatSupportAnswerError(409, { message: "kb_source_changed" })).toMatch(/lưu trữ hoặc thay đổi/);
      expect(formatSupportAnswerError(429, { message: "purpose_budget_exceeded" })).toMatch(
        /gợi ý trả lời.*vượt hạn mức/,
      );
    });

    it("calls POST .../answer-suggestion and copies plain answer text", async () => {
      const okPayload: SupportAnswerSuggestResponse = {
        status: "suggested",
        answer: "Kiểm tra mục Cài đặt.",
        citations: [
          {
            doc_key: "kb-settings",
            revision: 1,
            title: "Cài đặt",
            content_sha256: "b".repeat(64),
          },
        ],
        requiresHuman: true,
      };
      const mockFetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => okPayload,
      });

      const res = await requestSupportAnswerSuggestion(
        sampleProduct.id,
        sampleTicket.id,
        { query: "Cài đặt ở đâu?", locale: "vi" },
        mockFetch as unknown as typeof fetch,
      );
      expect(res).toEqual({ ok: true, data: okPayload });
      expect(mockFetch).toHaveBeenCalledWith(
        `/api/support/products/${encodeURIComponent(sampleProduct.id)}/tickets/${encodeURIComponent(sampleTicket.id)}/answer-suggestion`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "Cài đặt ở đâu?", locale: "vi" }),
        },
      );

      const errFetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ message: "org_budget_exceeded" }),
      });
      const errRes = await requestSupportAnswerSuggestion(
        sampleProduct.id,
        sampleTicket.id,
        { query: "test", locale: "en" },
        errFetch as unknown as typeof fetch,
      );
      expect(errRes.ok).toBe(false);
      if (!errRes.ok) expect(errRes.error).toMatch(/vượt hạn mức/);

      const writeText = vi.fn().mockResolvedValue(undefined);
      expect(await copySupportAnswerText("Plain answer", { writeText })).toBe(true);
      expect(writeText).toHaveBeenCalledWith("Plain answer");
      expect(await copySupportAnswerText("Plain answer", undefined)).toBe(false);
    });

    it("reads support_answer_enabled from suggestions on SupportTicketDetailPage", async () => {
      const enabledSuggestions: SupportTicketSuggestionsResponse = {
        ...suggestionsFor(plainTicket),
        support_answer_enabled: true,
      };
      mockApiGet
        .mockResolvedValueOnce(makeMe("maintainer"))
        .mockResolvedValueOnce(sampleProduct)
        .mockResolvedValueOnce(plainTicket)
        .mockResolvedValueOnce(enabledSuggestions)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ items: [] })
        .mockResolvedValueOnce(null);

      const html = renderToStaticMarkup(
        await SupportTicketDetailPage({
          params: Promise.resolve({ slug: "demo-project", ticketId: plainTicket.id }),
        }),
      );
      expect(html).toContain('data-testid="support-answer-section"');
    });
  });
});
