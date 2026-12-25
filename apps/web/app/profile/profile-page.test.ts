import { ROLE_PERMISSIONS } from "@aidevteam/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../lib/server-api";

const { mockCurrentUser } = vi.hoisted(() => ({
  mockCurrentUser: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
}));

vi.mock("../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/server-api")>();
  return {
    ...actual,
    currentUser: mockCurrentUser,
  };
});

import ProfilePage from "./page";

const me: Me = {
  githubUserId: 900000001,
  githubLogin: "test-profile-user",
  orgs: [{ slug: "org-test-a", roles: ["org_admin"] }],
  activeOrg: {
    slug: "org-test-a",
    roles: ["org_admin"],
    permissions: Array.from(ROLE_PERMISSIONS.org_admin),
  },
  platformPermissions: [],
};

describe("ProfilePage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockCurrentUser.mockReset();
  });

  it("renders data-capture-mask on identity fields (GitHub ID, GitHub Login, active org)", async () => {
    mockCurrentUser.mockResolvedValueOnce(me);

    const html = renderToStaticMarkup(await ProfilePage());
    expect(html).toMatch(/<dd[^>]*data-testid="profile-github-id"[^>]*data-capture-mask=""/);
    expect(html).toMatch(/<dd[^>]*data-testid="profile-github-login"[^>]*data-capture-mask=""/);
    expect(html).toMatch(/<dd[^>]*data-testid="profile-active-org"[^>]*data-capture-mask=""/);
    expect(html).toContain("Bảo mật tài khoản");
    expect(html).toContain("Thêm passkey");
  });
});
