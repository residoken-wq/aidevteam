import { ROLE_PERMISSIONS, type ProviderAccount } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import { CreateProviderAccountForm, ProviderAccountRowActions } from "./forms";
import ProviderAccountsPage from "./page";

const me: Me = {
  githubUserId: 900000001,
  githubLogin: "test-org-admin",
  orgs: [{ slug: "org-test-a", roles: ["org_admin"] }],
  activeOrg: {
    slug: "org-test-a",
    roles: ["org_admin"],
    permissions: Array.from(ROLE_PERMISSIONS.org_admin),
  },
  platformPermissions: [],
};

describe("ProviderAccountsPage secretRefStatus & operator-only guidance (MO-06b)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders configured/missing badges and Platform Operator admin CLI guidance without secretRef input or values", async () => {
    const accounts: ProviderAccount[] = [
      {
        slug: "claude-test-01",
        name: "Claude Test Configured",
        provider: "anthropic",
        secretRefStatus: "configured",
        description: null,
        licenseStatus: "approved",
        archivedAt: null,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
      {
        slug: "claude-test-02",
        name: "Claude Test Missing",
        provider: "anthropic",
        secretRefStatus: "missing",
        description: "Pending operator setup",
        licenseStatus: "unverified",
        archivedAt: null,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ];
    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce({ items: accounts });

    const html = renderToStaticMarkup(
      await ProviderAccountsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toContain("Đã cấu hình");
    expect(html).toContain("Chưa có");
    expect(html).toContain("Platform Operator đặt bằng admin CLI");
    expect(html).not.toContain('name="secretRef"');
    expect(html).not.toContain("AIDEV_SECRET_");
  });

  it("create and row-action forms do not contain any secretRef input", () => {
    const createHtml = renderToStaticMarkup(createElement(CreateProviderAccountForm));
    expect(createHtml).not.toContain('name="secretRef"');
    expect(createHtml).toContain("Platform Operator đặt bằng admin CLI");

    const rowHtml = renderToStaticMarkup(
      createElement(ProviderAccountRowActions, { slug: "claude-test-01", name: "Claude Test", description: "Desc" }),
    );
    expect(rowHtml).not.toContain('name="secretRef"');
    expect(rowHtml).not.toContain("Đổi tham chiếu");
  });
});
