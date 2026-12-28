import {
  ROLE_PERMISSIONS,
  TOOL_APPROVAL_TTL_MS,
  type Run,
  type RunEventsResponse,
  type RunToolApproval,
  type RunToolApprovalsResponse,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TOOL_APPROVAL_DECIDE_PERMISSION, minutesLeft } from "../../lib/run-agent";
import { can, type Me } from "../../lib/server-api";

const { mockApiGet } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("../../lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/server-api")>();
  return {
    ...actual,
    apiGet: mockApiGet,
  };
});

import RunPage from "../runs/[id]/page";
import { ApprovalQueue } from "../runs/[id]/approval-queue";
import ToolApprovalsPage from "./page";
import { ToolApprovalInbox } from "./tool-approval-inbox";

const RUN_ID = "a0000000-0000-4000-a000-000000000001";

function makeMe(role: "org_admin" | "maintainer" | "viewer" | "project_member", timezone = "Asia/Ho_Chi_Minh"): Me {
  const idMap = {
    org_admin: 900000001,
    viewer: 900000002,
    maintainer: 900000003,
    project_member: 900000005,
  };
  return {
    githubUserId: idMap[role],
    githubLogin: `test-${role}`,
    orgs: [{ slug: "org-test-a", roles: [role] }],
    activeOrg: {
      slug: "org-test-a",
      timezone,
      roles: [role],
      permissions: Array.from(ROLE_PERMISSIONS[role]),
    },
    platformPermissions: [],
  };
}

function makeApproval(over: Partial<RunToolApproval> = {}): RunToolApproval {
  const requestedAtMs = Date.parse("2026-12-24T03:00:00.000Z");
  return {
    id: "c0000000-0000-4000-a000-000000000001",
    runId: RUN_ID,
    projectSlug: "proj-alpha",
    taskNumber: 7,
    tool: "Bash",
    inputSummary: JSON.stringify({ cmd: "pnpm test" }),
    status: "pending",
    requestedAt: new Date(requestedAtMs).toISOString(),
    expiresAt: new Date(requestedAtMs + TOOL_APPROVAL_TTL_MS).toISOString(),
    decidedByGithubUserId: null,
    decidedAt: null,
    note: null,
    ...over,
  };
}

const sampleRun: Run = {
  id: RUN_ID,
  projectSlug: "proj-alpha",
  taskNumber: 7,
  workerSlug: "sdk-worker-01",
  status: "RUNNING",
  attempt: 1,
  queuedAt: "2026-12-24T02:59:00.000Z",
  startedAt: "2026-12-24T02:59:30.000Z",
  finishedAt: null,
  outputSummary: null,
  log: null,
  errorCode: null,
  retryOf: null,
  retryCount: 0,
  deadLetteredAt: null,
  deadLetterReason: null,
};

describe("ToolApprovals UI & ApprovalQueue (QA-WEB-016)", () => {
  beforeEach(() => {
    mockApiGet.mockReset();
  });

  it("renders empty state when there are no pending tool approvals", async () => {
    const inboxHtml = renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [] }));
    expect(inboxHtml).toContain('data-testid="tool-approvals-empty"');
    expect(inboxHtml).toContain("Không có lệnh tool nào chờ duyệt.");
    expect(inboxHtml).not.toContain('data-testid="tool-approvals-table"');

    mockApiGet.mockResolvedValueOnce(makeMe("maintainer"));
    mockApiGet.mockResolvedValueOnce({ items: [] } satisfies RunToolApprovalsResponse);
    const pageHtml = renderToStaticMarkup(await ToolApprovalsPage());
    expect(pageHtml).toContain("Duyệt tool agent — org-test-a");
    expect(pageHtml).toContain("Không có lệnh tool nào chờ duyệt.");

    const queueHtml = renderToStaticMarkup(createElement(ApprovalQueue, { runId: RUN_ID, approvals: [], canDecide: true }));
    expect(queueHtml).toContain("Chờ duyệt (0)");
    expect(queueHtml).toContain("Không có lệnh tool nào chờ duyệt.");
  });

  it("shows permission notice on /tool-approvals when API denies access (data === null)", async () => {
    mockApiGet.mockResolvedValueOnce(makeMe("viewer"));
    mockApiGet.mockResolvedValueOnce(null);

    const html = renderToStaticMarkup(await ToolApprovalsPage());
    expect(html).toContain("Bạn chưa có quyền duyệt tool agent trong tổ chức này.");
    expect(html).not.toContain('data-testid="tool-approvals-table"');
  });

  it("renders Allow/Deny buttons on pending items only when can(me, run_tool_approval:decide) is true", async () => {
    const orgAdmin = makeMe("org_admin");
    const maintainer = makeMe("maintainer");
    const viewer = makeMe("viewer");
    const projectMember = makeMe("project_member");

    expect(can(orgAdmin, TOOL_APPROVAL_DECIDE_PERMISSION)).toBe(true);
    expect(can(maintainer, TOOL_APPROVAL_DECIDE_PERMISSION)).toBe(true);
    expect(can(viewer, TOOL_APPROVAL_DECIDE_PERMISSION)).toBe(false);
    expect(can(projectMember, TOOL_APPROVAL_DECIDE_PERMISSION)).toBe(false);
    expect(can(null, TOOL_APPROVAL_DECIDE_PERMISSION)).toBe(false);

    const pendingItem = makeApproval({ status: "pending" });
    const eventsRes: RunEventsResponse = { workerType: "sdk_agent", items: [], nextAfter: 0 };

    // Maintainer: RunPage passes canDecide=true -> Allow/Deny buttons shown
    mockApiGet
      .mockResolvedValueOnce(maintainer)
      .mockResolvedValueOnce(sampleRun)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce(eventsRes)
      .mockResolvedValueOnce({ items: [pendingItem] } satisfies RunToolApprovalsResponse);
    const maintainerHtml = renderToStaticMarkup(await RunPage({ params: Promise.resolve({ id: RUN_ID }) }));
    expect(maintainerHtml).toContain("Cho phép</button>");
    expect(maintainerHtml).toContain("Từ chối</button>");
    expect(maintainerHtml).not.toContain('data-testid="approval-no-permission"');

    // Viewer: RunPage passes canDecide=false -> Allow/Deny buttons hidden
    mockApiGet
      .mockResolvedValueOnce(viewer)
      .mockResolvedValueOnce(sampleRun)
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce(eventsRes)
      .mockResolvedValueOnce({ items: [pendingItem] } satisfies RunToolApprovalsResponse);
    const viewerHtml = renderToStaticMarkup(await RunPage({ params: Promise.resolve({ id: RUN_ID }) }));
    expect(viewerHtml).not.toContain("Cho phép</button>");
    expect(viewerHtml).not.toContain("Từ chối</button>");
    expect(viewerHtml).toContain('data-testid="approval-no-permission"');
    expect(viewerHtml).toContain("Chỉ maintainer của dự án được quyết định.");

    // Project member: direct ApprovalQueue check with can(projectMember, ...)
    const pmHtml = renderToStaticMarkup(
      createElement(ApprovalQueue, {
        runId: RUN_ID,
        approvals: [pendingItem],
        canDecide: can(projectMember, TOOL_APPROVAL_DECIDE_PERMISSION),
      }),
    );
    expect(pmHtml).not.toContain("Cho phép</button>");
    expect(pmHtml).not.toContain("Từ chối</button>");
  });

  it("renders expired (past 30-min TTL) and denied items with expected status labels", () => {
    const requestedAtMs = Date.parse("2026-12-24T03:00:00.000Z");
    const pastTtlExpiresAt = new Date(requestedAtMs + TOOL_APPROVAL_TTL_MS).toISOString();
    const pastNow = new Date(requestedAtMs + TOOL_APPROVAL_TTL_MS + 60_000);

    expect(TOOL_APPROVAL_TTL_MS).toBe(30 * 60 * 1000);
    expect(minutesLeft(pastTtlExpiresAt, pastNow)).toBe(0);

    const expiredItem = makeApproval({
      id: "c0000000-0000-4000-a000-000000000002",
      status: "expired",
      expiresAt: pastTtlExpiresAt,
      decidedAt: new Date(requestedAtMs + TOOL_APPROVAL_TTL_MS + 5_000).toISOString(),
      note: "timeout",
    });
    const deniedItem = makeApproval({
      id: "c0000000-0000-4000-a000-000000000003",
      tool: "Write",
      status: "denied",
      decidedAt: "2026-12-24T03:05:00.000Z",
      note: "không an toàn",
    });

    const queueHtml = renderToStaticMarkup(
      createElement(ApprovalQueue, {
        runId: RUN_ID,
        approvals: [expiredItem, deniedItem],
        canDecide: true,
        timezone: "Asia/Ho_Chi_Minh",
      }),
    );

    expect(queueHtml).toContain("Chờ duyệt (0)");
    expect(queueHtml).toContain("Đã xử lý gần đây (2)");
    expect(queueHtml).toContain("Hết hạn (coi như từ chối)");
    expect(queueHtml).toContain("quá 30 phút không ai quyết định");
    expect(queueHtml).toContain("Đã từ chối");
    expect(queueHtml).toContain("không an toàn");

    const inboxHtml = renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [makeApproval({ expiresAt: "2020-01-01T00:00:00.000Z" })] }));
    expect(inboxHtml).toContain("0 phút");
  });

  it("renders JSON tool input strictly as escaped plain text so <script> payloads never execute", () => {
    const xssPayload = JSON.stringify({
      command: '<script>alert("xss")</script>',
      html: "<img src=x onerror=alert(1)>",
    });
    const item = makeApproval({ inputSummary: xssPayload });

    const inboxHtml = renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [item] }));
    expect(inboxHtml).not.toContain("<script>");
    expect(inboxHtml).not.toContain("<img ");
    expect(inboxHtml).toContain("&lt;script&gt;");
    expect(inboxHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");

    const queueHtml = renderToStaticMarkup(createElement(ApprovalQueue, { runId: RUN_ID, approvals: [item], canDecide: true }));
    expect(queueHtml).not.toContain("<script>");
    expect(queueHtml).not.toContain("<img ");
    expect(queueHtml).toContain("&lt;script&gt;");
    expect(queueHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("does not expose secrets, tokens, or internal user IDs in rendered output and masks inbox rows", () => {
    const item = makeApproval({
      decidedByGithubUserId: 900000099,
      inputSummary: JSON.stringify({ action: "run_tests", target: "apps/web" }),
    });

    const inboxHtml = renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [item] }));
    expect(inboxHtml).toContain('data-capture-mask=""');
    expect(inboxHtml).not.toContain("900000099");
    expect(inboxHtml).not.toMatch(/ghp_[A-Za-z0-9]+|sk-ant-[A-Za-z0-9-]+|Bearer\s+[A-Za-z0-9._-]+|claimToken|instanceId/);

    const queueHtml = renderToStaticMarkup(
      createElement(ApprovalQueue, {
        runId: RUN_ID,
        approvals: [{ ...item, status: "allowed", decidedAt: "2026-12-24T03:02:00.000Z" }],
        canDecide: true,
      }),
    );
    expect(queueHtml).not.toContain("900000099");
    expect(queueHtml).not.toMatch(/ghp_[A-Za-z0-9]+|sk-ant-[A-Za-z0-9-]+|Bearer\s+[A-Za-z0-9._-]+|claimToken|instanceId/);
  });
});
