import type { Org } from "@aidevteam/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("../../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import PlatformOrgsPage from "./page";

const me: Me = {
  githubUserId: 900000001,
  githubLogin: "test-platform-admin",
  orgs: [],
  activeOrg: null,
  platformPermissions: ["platform:org:read", "platform:org:write"],
};

describe("PlatformOrgsPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on org slug and name cells", async () => {
    const orgs: Org[] = [
      {
        slug: "org-test-a",
        name: "Test Org A",
        archivedAt: null,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ];
    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce({ items: orgs });

    const html = renderToStaticMarkup(
      await PlatformOrgsPage({ searchParams: Promise.resolve({}) }),
    );
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>org-test-a<\/td>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>Test Org A<\/td>/);
  });
});
