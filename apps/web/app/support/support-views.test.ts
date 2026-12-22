import type {
  SupportProduct,
  SupportProductEnvironment,
  SupportProductRelease,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { SupportCreateView, SupportDetailView, SupportListView } from "./support-views";

const SECRET_REF_FIXTURE = "env:AIDEV_SECRET_SUPPORT_TEST_ONLY";
const FULL_DIGEST = `sha256:${"a".repeat(64)}`;

const sampleProduct: SupportProduct = {
  id: "11111111-1111-4111-8111-111111111111",
  project_slug: "demo-project",
  product_slug: "demo-erp",
  display_name: "Demo ERP Support",
  status: "active",
  created_at: "2026-12-07T01:00:00.000Z",
  updated_at: "2026-12-07T02:00:00.000Z",
};

const sampleEnvs: SupportProductEnvironment[] = [
  {
    id: "22222222-2222-4222-8222-222222222221",
    environment: "staging",
    allowed_origins: ["https://staging.example.com"],
    publishable_key_id: "pk_stg_0123456789abcdef0123456789abcdef",
    identity_verification_secret_ref: SECRET_REF_FIXTURE,
    created_at: "2026-12-07T01:10:00.000Z",
    updated_at: "2026-12-07T01:10:00.000Z",
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    environment: "production",
    allowed_origins: ["https://app.example.com", "https://portal.example.com"],
    publishable_key_id: "pk_prd_0123456789abcdef0123456789abcdef",
    identity_verification_secret_ref: "",
    created_at: "2026-12-07T01:20:00.000Z",
    updated_at: "2026-12-07T01:20:00.000Z",
  },
];

const sampleReleases: Partial<Record<"staging" | "production", SupportProductRelease[]>> = {
  staging: [
    {
      id: "33333333-3333-4333-8333-333333333331",
      environment: "staging",
      release_version: "1.2.3-rc.1",
      target_sha: "a".repeat(40),
      release_manifest_digest: FULL_DIGEST,
      deployed_at: "2026-12-07T01:30:00.000Z",
      created_at: "2026-12-07T01:31:00.000Z",
    },
  ],
  production: [],
};

describe("SupportListView (P8-02C)", () => {
  it("renders permission notice without error when caller lacks support_product:read", () => {
    const html = renderToStaticMarkup(
      createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: false,
        items: null,
        showArchived: false,
      }),
    );

    expect(html).toContain("Bạn chưa có quyền xem");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
  });

  it("renders products with project, name, status, environment count, static gateway note, and zero write controls", () => {
    const html = renderToStaticMarkup(
      createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: true,
        items: [{ product: sampleProduct, environmentCount: 2 }],
        showArchived: false,
      }),
    );

    expect(html).toContain("Gateway hỗ trợ đang tắt mặc định (<code>SUPPORT_GATEWAY_ENABLED</code>)");
    expect(html).toContain("demo-project");
    expect(html).toContain("Demo ERP Support");
    expect(html).toContain("Đang bật");
    expect(html).toContain(">2<");
    expect(html).toContain('href="/support/demo-project"');
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
  });

  it("renders empty state when org has no support products", () => {
    const html = renderToStaticMarkup(
      createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: true,
        items: [],
        showArchived: false,
      }),
    );

    expect(html).toContain("Chưa có sản phẩm hỗ trợ nào.");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
  });
});

describe("SupportDetailView (P8-02C)", () => {
  it("never renders identity_verification_secret_ref value in HTML and shows Đã cấu hình / Chưa cấu hình", () => {
    const html = renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: sampleProduct,
        environments: sampleEnvs,
        releasesByEnv: sampleReleases,
      }),
    );

    expect(html).not.toContain(SECRET_REF_FIXTURE);
    expect(html).not.toContain("AIDEV_SECRET_SUPPORT_TEST_ONLY");
    expect(html).toContain("Đã cấu hình");
    expect(html).toContain("Chưa cấu hình");
    expect(html).toContain("staging");
    expect(html).toContain("production");
    expect(html).toContain("https://staging.example.com");
    expect(html).toContain("pk_stg_0123456789abcdef0123456789abcdef");
    expect(html).toContain("pk_prd_0123456789abcdef0123456789abcdef");
    expect(html).toContain("1.2.3-rc.1");
    expect(html).toContain("sha256:aaaaaaaaaaaa…");
    expect(html).toContain("Gateway hỗ trợ đang tắt mặc định (<code>SUPPORT_GATEWAY_ENABLED</code>)");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
  });

  it("escapes HTML in product display_name", () => {
    const html = renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: { ...sampleProduct, display_name: "<script>alert(1)</script>" },
        environments: [],
        releasesByEnv: {},
      }),
    );

    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("shows KB link always and shows Ticket link only with canViewTickets (support_ticket:read)", () => {
    const readOnlyHtml = renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: sampleProduct,
        environments: [],
        releasesByEnv: {},
        canWrite: false,
        canViewTickets: false,
      }),
    );

    expect(readOnlyHtml).toContain('href="/support/demo-project/kb"');
    expect(readOnlyHtml).toContain("Tài liệu KB");
    expect(readOnlyHtml).not.toContain('href="/support/demo-project/tickets"');
    expect(readOnlyHtml).not.toContain('data-testid="support-nav-tickets"');

    const writeHtml = renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: sampleProduct,
        environments: [],
        releasesByEnv: {},
        canWrite: false,
        canViewTickets: true,
      }),
    );

    expect(writeHtml).toContain('href="/support/demo-project/kb"');
    expect(writeHtml).toContain('href="/support/demo-project/tickets"');
    expect(writeHtml).toContain("Ticket");
  });
});

describe("Support config forms (P8-UI-02)", () => {
  function render(props: Partial<Parameters<typeof SupportDetailView>[0]> = {}): string {
    return renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: sampleProduct,
        environments: sampleEnvs,
        releasesByEnv: sampleReleases,
        ...props,
      }),
    );
  }

  it("renders product, environment and release forms for a writer", () => {
    const html = render({ canWrite: true });

    expect(html).toContain('data-testid="support-product-edit-form"');
    expect(html).toContain('data-testid="support-product-archive"');
    expect(html).toContain('data-testid="support-env-edit-form-staging"');
    expect(html).toContain('data-testid="support-env-edit-form-production"');
    expect(html).toContain('data-testid="support-env-delete-staging"');
    expect(html).toContain('data-testid="support-release-create-form-staging"');
    expect(html).toContain('data-testid="support-release-create-form-production"');
    // Both environments already configured → no "add environment" form.
    expect(html).not.toContain('data-testid="support-env-create-form"');
    expect(html).toContain("https://staging.example.com");
  });

  it("offers only unconfigured environments in the add-environment form", () => {
    const html = render({ canWrite: true, environments: [sampleEnvs[0]!] });

    expect(html).toContain('data-testid="support-env-create-form"');
    expect(html).toContain('<option value="production"');
    expect(html).not.toContain('<option value="staging"');
    expect(html).toContain("Chỉ nhập tham chiếu dạng env:AIDEV_SECRET_");
    expect(html).toContain("không nhập secret");
  });

  it("never renders or prefills the identity_verification_secret_ref value for a writer", () => {
    const html = render({ canWrite: true });

    expect(html).not.toContain(SECRET_REF_FIXTURE);
    expect(html).not.toContain("AIDEV_SECRET_SUPPORT_TEST_ONLY");
    expect(html).toContain("Đã cấu hình");
    expect(html).toContain("Chưa cấu hình");
    expect(html).not.toMatch(/name="identity_verification_secret_ref"[^>]*value=/);
  });

  it("renders no forms or buttons for a reader (no support_product:write)", () => {
    const html = render({ canWrite: false });

    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("renders no forms for an archived product even for a writer", () => {
    const html = render({ canWrite: true, product: { ...sampleProduct, status: "archived" } });

    expect(html).not.toContain("<form");
    expect(html).not.toContain("<button");
  });

  it("shows the create form when the project has no support product (writer view)", () => {
    const html = renderToStaticMarkup(createElement(SupportCreateView, { projectSlug: "tdcx-demo" }));

    expect(html).toContain('data-testid="support-product-missing"');
    expect(html).toContain('data-testid="support-product-create-form"');
    expect(html).toContain('name="product_slug"');
    expect(html).toContain('name="display_name"');
    expect(html).toContain('value="tdcx-demo"');
  });

  it("lists projects without a support product with a setup link, and no forms", () => {
    const html = renderToStaticMarkup(
      createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: true,
        items: [{ product: sampleProduct, environmentCount: 2 }],
        showArchived: false,
        projectsWithoutProduct: [{ slug: "new-project", name: "Dự án Test 01" }],
      }),
    );

    expect(html).toContain('data-testid="support-setup-new-project"');
    expect(html).toContain('href="/support/new-project"');
    expect(html).toContain("Tạo sản phẩm hỗ trợ");
    expect(html).not.toContain("<form");
  });

  it("does not render the setup section when projectsWithoutProduct is null (reader)", () => {
    const html = renderToStaticMarkup(
      createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: true,
        items: [],
        showArchived: false,
        projectsWithoutProduct: null,
      }),
    );

    expect(html).not.toContain('data-testid="support-setup-section"');
  });

  it("formats support product timestamps using the provided org timezone", () => {
    const htmlUtc = renderToStaticMarkup(
      createElement(SupportDetailView, {
        product: { ...sampleProduct, created_at: "2026-11-30T17:30:00.000Z" },
        environments: [],
        releasesByEnv: {},
        timezone: "UTC",
      }),
    );

    expect(htmlUtc).toContain("30/11/2026");
    expect(htmlUtc).toContain("UTC)");
    expect(htmlUtc).not.toContain("UTC+7");
  });
});
