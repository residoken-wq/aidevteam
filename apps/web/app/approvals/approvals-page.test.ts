import {
  ROLE_PERMISSIONS,
  type Approval,
  type ApprovalQueuesResponse,
  type PendingReleasesResponse,
} from "@aidevteam/contracts";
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

import ApprovalsPage from "./page";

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

describe("ApprovalsPage capture mask (P9-03C)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders data-capture-mask on approver ID and release digest", async () => {
    const digest = `sha256:${"c".repeat(64)}`;
    const approval: Approval = {
      id: "11111111-1111-4111-8111-111111111111",
      environment: "uat",
      decision: "approved",
      targetSha: "a".repeat(40),
      releaseManifestDigest: digest,
      pipelineRunId: "12345",
      approverGithubUserId: 900000001,
      decidedAt: "2026-12-20T10:00:00.000Z",
      recordedAt: "2026-12-20T10:00:01.000Z",
      sourceCommentUrl: null,
    };
    const pending: PendingReleasesResponse = {
      items: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          projectSlug: "example-project",
          releaseVersion: "0.2.0",
          kind: "release_train",
          targetSha: "a".repeat(40),
          digest,
          status: "waiting_production",
          invalid: false,
          images: [],
          pipelineRuns: [],
          migrations: [],
          pullRequests: [],
          rollbackPlan: null,
          approvals: [
            {
              id: approval.id,
              environment: "uat",
              decision: "approved",
              approverGithubUserId: 900000001,
              decidedAt: "2026-12-20T10:00:00.000Z",
              sourceCommentUrl: null,
            },
          ],
          approveLink: null,
          createdAt: "2026-12-20T09:00:00.000Z",
        },
      ],
    };
    const queues: ApprovalQueuesResponse = {
      display_only: true,
      note: "Chỉ để xem",
      train_window: {
        available: false,
        train_date: "2026-12-20",
        timezone: "Asia/Ho_Chi_Minh",
        execution_time_local: null,
        cutoff_at: null,
        is_before_cutoff: false,
        reason: "unavailable",
      },
      project_train_overrides: [],
      trains: [],
      hotfixes: [],
      approval_windows: [],
    };

    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce({ items: [approval] });
    mockApiGet.mockResolvedValueOnce(pending);
    mockApiGet.mockResolvedValueOnce(queues);

    const html = renderToStaticMarkup(await ApprovalsPage());
    expect(html).toMatch(new RegExp(`<code[^>]*data-capture-mask=""[^>]*>${digest}</code>`));
    expect(html).toMatch(/<span[^>]*data-capture-mask=""[^>]*>900000001<\/span>/);
    expect(html).toMatch(/<td[^>]*data-capture-mask=""[^>]*>900000001<\/td>/);
  });

  it("renders approve command only once when approveLink is present (UX-06)", async () => {
    const digest = `sha256:${"e".repeat(64)}`;
    const command = `/approve-production ${digest}`;
    const pending: PendingReleasesResponse = {
      items: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          projectSlug: "example-project",
          releaseVersion: "0.2.0",
          kind: "release_train",
          targetSha: "b".repeat(40),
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
          createdAt: "2026-12-20T09:00:00.000Z",
        },
      ],
    };
    const queues: ApprovalQueuesResponse = {
      display_only: true,
      note: "Chỉ để xem",
      train_window: {
        available: false,
        train_date: "2026-12-20",
        timezone: "Asia/Ho_Chi_Minh",
        execution_time_local: null,
        cutoff_at: null,
        is_before_cutoff: false,
        reason: "unavailable",
      },
      project_train_overrides: [],
      trains: [],
      hotfixes: [],
      approval_windows: [],
    };

    mockApiGet.mockResolvedValueOnce(me);
    mockApiGet.mockResolvedValueOnce({ items: [] });
    mockApiGet.mockResolvedValueOnce(pending);
    mockApiGet.mockResolvedValueOnce(queues);

    const html = renderToStaticMarkup(await ApprovalsPage());
    expect(html.split(command).length - 1).toBe(1);
    expect(html).toContain(`<code>${command}</code>`);
    expect(html).toContain("Sao chép lệnh");
  });
});
