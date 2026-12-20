import { ROLE_PERMISSIONS, type ProviderAccount } from "@aidevteam/contracts";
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

describe("ProviderAccountsPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on secretRef element", async () => {
    const accounts: ProviderAccount[] = [
      {
        slug: "claude-test-01",
        name: "Claude Test Account",
        provider: "anthropic",
        secretRef: "env:ANTHROPIC_TEST_REF",
        description: null,
        licenseStatus: "approved",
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
    expect(html).toMatch(/<code[^>]*data-capture-mask=""[^>]*>env:ANTHROPIC_TEST_REF<\/code>/);
  });
});
