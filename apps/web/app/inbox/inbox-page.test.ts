import { ROLE_PERMISSIONS, type OwnerInboxResponse } from "@aidevteam/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import OwnerInboxPage from "./page";

const me: Me = {
  githubUserId: 900000001,
  githubLogin: "test-owner",
  orgs: [{ slug: "org-test-a", roles: ["org_admin"] }],
  activeOrg: {
    slug: "org-test-a",
    roles: ["org_admin"],
    permissions: Array.from(ROLE_PERMISSIONS.org_admin),
  },
  platformPermissions: [],
};

describe("OwnerInboxPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on pending inbox item bodies", async () => {
    const inbox: OwnerInboxResponse = {
      totalCount: 1,
      releases: {
        count: 1,
        items: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            projectSlug: "example-project",
            releaseVersion: "0.2.0",
            kind: "release_train",
            targetSha: "a".repeat(40),
            digest: `sha256:${"d".repeat(64)}`,
            status: "waiting_production",
            invalid: false,
            images: [],
            pipelineRuns: [],
            migrations: [],
            pullRequests: [],
            rollbackPlan: null,
            approvals: [],
            approveLink: null,
            createdAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      },
      pullRequests: { count: 0, items: [] },
      taskContracts: { count: 0, items: [] },
      escalations: { count: 0, items: [] },
    };

    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce(inbox);

    const html = renderToStaticMarkup(await OwnerInboxPage());
    expect(html).toMatch(/<tbody[^>]*data-capture-mask=""/);
  });

  it("renders approve command only once when approveLink is present (UX-06)", async () => {
    const digest = `sha256:${"f".repeat(64)}`;
    const command = `/approve-production ${digest}`;
    const inbox: OwnerInboxResponse = {
      totalCount: 1,
      releases: {
        count: 1,
        items: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            projectSlug: "example-project",
            releaseVersion: "0.2.0",
            kind: "release_train",
            targetSha: "c".repeat(40),
            digest,
            status: "waiting_production",
            invalid: false,
            images: [],
            pipelineRuns: [],
            migrations: [],
            pullRequests: [],
            rollbackPlan: null,
            approvals: [],
            approveLink: { command, url: null },
            createdAt: "2026-12-20T00:00:00.000Z",
          },
        ],
      },
      pullRequests: { count: 0, items: [] },
      taskContracts: { count: 0, items: [] },
      escalations: { count: 0, items: [] },
    };

    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce(inbox);

    const html = renderToStaticMarkup(await OwnerInboxPage());
    expect(html.split(command).length - 1).toBe(1);
    expect(html).toContain(`<code>${command}</code>`);
    expect(html).toContain("Sao chép lệnh");
  });
});
