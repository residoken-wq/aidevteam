import fs from "node:fs";
import path from "node:path";
import type {
  SupportKbDocument,
  SupportKbSearchResponse,
  SupportProduct,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { SupportKbView } from "./kb-views";

const sampleProduct: SupportProduct = {
  id: "11111111-1111-4111-8111-111111111111",
  project_slug: "demo-project",
  product_slug: "demo-erp",
  display_name: "Demo ERP Support",
  status: "active",
  created_at: "2026-12-07T01:00:00.000Z",
  updated_at: "2026-12-07T02:00:00.000Z",
};

const xssDoc: SupportKbDocument = {
  id: "22222222-2222-4222-8222-222222222221",
  product_id: sampleProduct.id,
  doc_key: "xss-guide",
  revision: 1,
  title: "Tiêu đề <script>alert(1)</script>",
  body_markdown: "Nội dung **x** và <script>alert(1)</script> và <img src=x onerror=alert(1)>",
  content_sha256: "a".repeat(64),
  status: "approved",
  min_release_version: "1.0.0",
  max_release_version: "2.0.0",
  created_by: 900000001,
  approved_by: 900000001,
  approved_at: "2026-12-07T01:30:00.000Z",
  created_at: "2026-12-07T01:00:00.000Z",
};

const draftDoc: SupportKbDocument = {
  ...xssDoc,
  id: "22222222-2222-4222-8222-222222222222",
  doc_key: "draft-guide",
  status: "draft",
  approved_by: null,
  approved_at: null,
};

const sampleSearch: SupportKbSearchResponse = {
  items: [
    {
      document_id: xssDoc.id,
      doc_key: "xss-guide",
      revision: 1,
      title: "Tiêu đề <script>alert(1)</script>",
      content_sha256: "b".repeat(64),
      snippet: "Đoạn trích **x** chứa <script>alert(1)</script>",
    },
  ],
  release_version: "1.0.0",
  release_version_verified: true,
};

describe("SupportKbView (P8-UI-01)", () => {
  it("renders KB document body and search snippet as escaped plain text without script tags or markdown HTML", () => {
    const html = renderToStaticMarkup(
      createElement(SupportKbView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canWrite: false,
        product: sampleProduct,
        documents: [xssDoc],
        statusFilter: "",
        selectedDoc: xssDoc,
        environments: [],
        searchQuery: "x",
        searchReleaseVersion: "1.0.0",
        searchEnvironment: "",
        searchResult: sampleSearch,
      }),
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("<strong>x</strong>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("**x**");
    expect(html).toContain("bbbbbbbbbbbb…");
    expect(html).not.toContain("b".repeat(64));
  });

  it("hides draft creation form, approve/archive buttons, and Ticket nav link when lacking support_product:write", () => {
    const html = renderToStaticMarkup(
      createElement(SupportKbView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canWrite: false,
        product: sampleProduct,
        documents: [xssDoc, draftDoc],
        statusFilter: "",
        selectedDoc: null,
        environments: [],
        searchQuery: "",
        searchReleaseVersion: "",
        searchEnvironment: "",
        searchResult: null,
      }),
    );

    expect(html).not.toContain('data-testid="kb-create-form"');
    expect(html).not.toContain("Tạo bản nháp");
    expect(html).not.toContain(`kb-approve-${draftDoc.id}`);
    expect(html).not.toContain(`kb-archive-${xssDoc.id}`);
    expect(html).not.toContain(">Duyệt<");
    expect(html).not.toContain(">Lưu trữ<");
    expect(html).not.toContain('data-testid="support-nav-tickets"');
  });

  it("shows draft creation form, approve/archive buttons, and Ticket nav link when canWrite is true", () => {
    const html = renderToStaticMarkup(
      createElement(SupportKbView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: true,
        canWrite: true,
        canViewTickets: true,
        product: sampleProduct,
        documents: [xssDoc, draftDoc],
        statusFilter: "",
        selectedDoc: null,
        environments: [],
        searchQuery: "",
        searchReleaseVersion: "",
        searchEnvironment: "",
        searchResult: null,
      }),
    );

    expect(html).toContain('data-testid="kb-create-form"');
    expect(html).toContain(`data-testid="kb-approve-${draftDoc.id}"`);
    expect(html).toContain(`data-testid="kb-archive-${xssDoc.id}"`);
    expect(html).toContain('data-testid="support-nav-tickets"');
  });

  it("renders permission notice when lacking support_product:read", () => {
    const html = renderToStaticMarkup(
      createElement(SupportKbView, {
        slug: "demo-project",
        orgSlug: "org-test-a",
        canRead: false,
        canWrite: false,
        product: null,
        documents: [],
        statusFilter: "",
        selectedDoc: null,
        environments: [],
        searchQuery: "",
        searchReleaseVersion: "",
        searchEnvironment: "",
        searchResult: null,
      }),
    );

    expect(html).toContain("Bạn chưa có quyền xem tài liệu Knowledge Base");
    expect(html).not.toContain("<table");
  });

  it("never uses dangerouslySetInnerHTML in KB components", () => {
    const viewsSrc = fs.readFileSync(path.resolve(__dirname, "kb-views.tsx"), "utf-8");
    const actionsSrc = fs.readFileSync(path.resolve(__dirname, "kb-actions.tsx"), "utf-8");
    const pageSrc = fs.readFileSync(path.resolve(__dirname, "page.tsx"), "utf-8");
    expect(viewsSrc).not.toContain("dangerouslySetInnerHTML");
    expect(actionsSrc).not.toContain("dangerouslySetInnerHTML");
    expect(pageSrc).not.toContain("dangerouslySetInnerHTML");
  });
});
