import { ROLE_PERMISSIONS, type Member } from "@aidevteam/contracts";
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

import MembersPage from "./page";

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

describe("MembersPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on GitHub ID and GitHub login cells", async () => {
    const members: Member[] = [
      {
        githubUserId: 900000002,
        githubLogin: "test-member-02",
        roles: ["viewer"],
      },
    ];
    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce(members);

    const html = renderToStaticMarkup(await MembersPage());
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>900000002<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>test-member-02<\/td>/);
  });
});
