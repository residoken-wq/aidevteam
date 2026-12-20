import { ROLE_PERMISSIONS, type Project, type ProjectMember } from "@aidevteam/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import ProjectMembersPage from "./page";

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

describe("ProjectMembersPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on GitHub ID and GitHub login cells", async () => {
    const project: Project = {
      slug: "example-project",
      name: "Example Project",
      description: null,
      archivedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
    };
    const members: ProjectMember[] = [
      {
        githubUserId: 900000005,
        githubLogin: "test-project-member",
        access: "write",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ];
    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce(project);
    mockApiGet.mockResolvedValueOnce(members);

    const html = renderToStaticMarkup(
      await ProjectMembersPage({ params: Promise.resolve({ slug: "example-project" }) }),
    );
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>900000005<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>test-project-member<\/td>/);
  });
});
