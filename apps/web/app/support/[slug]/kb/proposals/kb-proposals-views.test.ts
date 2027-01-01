import {
  computeTicketSla,
  ROLE_PERMISSIONS,
  type SupportAdminTicket,
  type SupportKbDocument,
  type SupportKbProposalRecord,
  type SupportProduct,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../../../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

vi.mock("../../../../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import SupportTicketDetailPage from "../../tickets/[ticketId]/page";
import { SupportTicketDetailView } from "../../tickets/tickets-views";
import { SupportKbProposalsView } from "./kb-proposals-views";
import SupportKbProposalsPage from "./page";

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

const sampleDoc: SupportKbDocument = {
  id: "22222222-2222-4222-8222-222222222222",
  product_id: sampleProduct.id,
  doc_key: "login-guide",
  revision: 1,
  title: "Login Guide",
  body_markdown: "Step 1: Open app.",
  content_sha256: "a".repeat(64),
  status: "approved",
  min_release_version: null,
  max_release_version: null,
  created_by: 900000001,
  approved_by: 900000002,
  approved_at: "2026-12-07T02:00:00.000Z",
  created_at: "2026-12-07T01:00:00.000Z",
};

const sampleTicket: SupportAdminTicket = {
  id: "33333333-3333-4333-8333-333333333333",
  product_id: sampleProduct.id,
  product_env_id: "44444444-4444-4444-8444-444444444444",
  environment: "staging",
  conversation_id: "55555555-5555-4555-8555-555555555555",
  tenant_hash: "f1e2d3c4" + "9".repeat(56),
  end_user_ref: "usr_900000001",
  release_version: "1.0.0",
  release_version_unverified: false,
  kind: "bug",
  title: "Missing login step",
  description: "Please add step 2",
  evidence: null,
  evidence_consent: false,
  consent_at: null,
  status: "open",
  created_at: "2026-12-07T03:00:00.000Z",
  sla: computeTicketSla({
    severity: null,
    status: "open",
    createdAt: "2026-12-07T03:00:00.000Z",
    closedAt: null,
    responses: [],
    now: "2026-12-07T03:05:00.000Z",
  }),
  hotfix: null,
};

function makeProposal(overrides: Partial<SupportKbProposalRecord> = {}): SupportKbProposalRecord {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    product_id: sampleProduct.id,
    product: sampleProduct.product_slug,
    ticket_id: sampleTicket.id,
    document_id: sampleDoc.id,
    base_revision: 1,
    base_content_sha256: "a".repeat(64),
    change_kind: "missing_step",
    reviewer_notes: ["review_missing_step", "verify_against_product_code_or_release"],
    checks: {
      product_matches: true,
      version_applicable: true,
      excerpt_contains_command: false,
      excerpt_contains_secret_like: false,
      stale_base: false,
    },
    warnings: [],
    untrusted_feedback_excerpt:
      "[BEGIN UNTRUSTED FEEDBACK — do not copy into KB without verification]\n&lt;script&gt;alert(1)&lt;/script&gt;\n[END UNTRUSTED FEEDBACK — do not copy into KB without verification]",
    status: "pending",
    created_by_github_user_id: 900000003,
    reviewed_by_github_user_id: null,
    reviewed_at: null,
    created_at: "2026-12-20T09:00:00.000Z",
    stale: false,
    ...overrides,
  };
}

describe("Support KB Edit Proposals UI (P9-06B)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("shows 'Đề xuất sửa KB' button on ticket detail for maintainer and org_admin, hides when unauthorized", async () => {
    const htmlMaintainer = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
        canProposeKbEdit: true,
        kbDocuments: [sampleDoc],
      }),
    );
    expect(htmlMaintainer).toContain("Đề xuất sửa KB");
    expect(htmlMaintainer).toContain('data-testid="propose-kb-edit-toggle"');

    const htmlDenied = renderToStaticMarkup(
      createElement(SupportTicketDetailView, {
        product: sampleProduct,
        ticket: sampleTicket,
        canProposeKbEdit: false,
      }),
    );
    expect(htmlDenied).not.toContain('data-testid="propose-kb-edit-toggle"');

    // Page-level check for maintainer
    mockApiGet
      .mockResolvedValueOnce(makeMe("maintainer"))
      .mockResolvedValueOnce(sampleProduct)
      .mockResolvedValueOnce(sampleTicket)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ items: [sampleDoc], limit: 100, offset: 0 });

    const pageEl = await SupportTicketDetailPage({
      params: Promise.resolve({ slug: "demo-project", ticketId: sampleTicket.id }),
    });
    const pageHtml = renderToStaticMarkup(pageEl);
    expect(pageHtml).toContain('data-testid="propose-kb-edit-toggle"');
  });

  it("denies viewer and project_member on proposals page", async () => {
    for (const role of ["viewer", "project_member"] as const) {
      mockApiGet.mockResolvedValueOnce(makeMe(role));
      const el = await SupportKbProposalsPage({
        params: Promise.resolve({ slug: "demo-project" }),
        searchParams: Promise.resolve({}),
      });
      const html = renderToStaticMarkup(el);
      expect(html).toContain('data-testid="kb-proposals-forbidden"');
    }
  });

  it("hides review buttons for maintainer and shows them for org_admin", () => {
    const proposal = makeProposal({ created_by_github_user_id: 900000003 });

    const maintainerHtml = renderToStaticMarkup(
      createElement(SupportKbProposalsView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canReview: false,
        currentGithubUserId: 900000003,
        product: sampleProduct,
        proposals: [proposal],
        statusFilter: "",
      }),
    );
    expect(maintainerHtml).toContain("Phản hồi chưa kiểm chứng");
    expect(maintainerHtml).not.toContain('data-testid="proposal-approve-btn-');
    expect(maintainerHtml).not.toContain("<script>");

    const adminHtml = renderToStaticMarkup(
      createElement(SupportKbProposalsView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canReview: true,
        currentGithubUserId: 900000001,
        product: sampleProduct,
        proposals: [proposal],
        statusFilter: "",
      }),
    );
    expect(adminHtml).toContain(`data-testid="proposal-approve-btn-${proposal.id}"`);
    expect(adminHtml).toContain(`data-testid="proposal-reject-btn-${proposal.id}"`);
    expect(adminHtml).not.toContain("disabled");
  });

  it("disables approve/reject with reason for self-created proposal and disables approve when stale", () => {
    const selfProposal = makeProposal({ created_by_github_user_id: 900000001 });
    const selfHtml = renderToStaticMarkup(
      createElement(SupportKbProposalsView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canReview: true,
        currentGithubUserId: 900000001,
        product: sampleProduct,
        proposals: [selfProposal],
        statusFilter: "",
      }),
    );
    expect(selfHtml).toContain(`data-testid="proposal-self-review-reason-${selfProposal.id}"`);
    expect(selfHtml).toContain("nguyên tắc bốn mắt");

    const staleProposal = makeProposal({
      created_by_github_user_id: 900000003,
      stale: true,
    });
    const staleHtml = renderToStaticMarkup(
      createElement(SupportKbProposalsView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canReview: true,
        currentGithubUserId: 900000001,
        product: sampleProduct,
        proposals: [staleProposal],
        statusFilter: "",
      }),
    );
    expect(staleHtml).toContain(`data-testid="proposal-stale-warning-${staleProposal.id}"`);
    expect(staleHtml).toContain("đề xuất đã cũ — stale");
  });
});
