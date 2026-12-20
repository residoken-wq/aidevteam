import { ROLE_PERMISSIONS, type AuditSearchResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Me } from "../../lib/server-api";
import { AuditExplorerView } from "./audit-view";

function makeMe(role: "org_admin" | "viewer"): Me {
  return {
    githubUserId: 900000001,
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

const sampleData: AuditSearchResponse = {
  items: [
    {
      id: 42,
      action: "approval.receipts_exported",
      actorGithubUserId: 900000001,
      targetType: "approval_receipts_export",
      targetId: null,
      occurredAt: "2026-12-07T01:00:00.000Z",
    },
  ],
  next_before_id: 41,
};

describe("AuditExplorerView (P7-05)", () => {
  it("renders GET filter form, next-page before_id link, export GET links for audit:read, and zero POST forms", () => {
    const html = renderToStaticMarkup(
      createElement(AuditExplorerView, {
        me: makeMe("org_admin"),
        data: sampleData,
        filters: {
          action: "approval.",
          actor: "",
          target_type: "",
          from: "2026-12-01",
          to: "2026-12-07",
          limit: 50,
        },
        exportRange: { from: "2026-12-01", to: "2026-12-07" },
      }),
    );

    expect(html).toContain('method="get"');
    expect(html).toContain('data-testid="export-receipts-json"');
    expect(html).toContain('data-testid="export-receipts-csv"');
    expect(html).toContain("/api/approvals/receipts/export?format=json&amp;from=2026-12-01&amp;to=2026-12-07");
    expect(html).toContain("/api/approvals/receipts/export?format=csv&amp;from=2026-12-01&amp;to=2026-12-07");
    expect(html).toContain("before_id=41");
    expect(html).toContain("Trang sau");
    expect(html).not.toMatch(/<form[^>]*method="post"/i);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>900000001<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>approval_receipts_export<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*><code>—<\/code><\/td>/);
  });

  it("hides export links when user lacks audit:read (e.g. viewer)", () => {
    const html = renderToStaticMarkup(
      createElement(AuditExplorerView, {
        me: makeMe("viewer"),
        data: null,
        filters: {
          action: "",
          actor: "",
          target_type: "",
          from: "",
          to: "",
          limit: 50,
        },
        exportRange: { from: "2026-12-01", to: "2026-12-07" },
      }),
    );

    expect(html).not.toContain('data-testid="export-receipts-json"');
    expect(html).not.toContain('data-testid="export-receipts-csv"');
    expect(html).not.toContain("/approvals/receipts/export");
    expect(html).toContain("audit:read");
    expect(html).not.toMatch(/<form[^>]*method="post"/i);
  });
});
