import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Dashboard, OwnerInboxResponse, PendingReleasesResponse } from "@aidevteam/contracts";
import type { Me } from "../../lib/server-api";
import { DashboardView } from "./dashboard-view";

function makeMe(permissions: string[]): Me {
  return {
    githubUserId: 900000001,
    githubLogin: "test-user",
    orgs: [{ slug: "demo-org", roles: ["maintainer"] }],
    activeOrg: { slug: "demo-org", roles: ["maintainer"], permissions },
    platformPermissions: [],
  };
}

function makeDashboard(): Dashboard {
  return {
    projects: { active: 3 },
    agents: { enabled: 2, disabled: 1 },
    workers: { enabled: 1, disabled: 0 },
    tasks: {
      BACKLOG: 4,
      TODO: 2,
      IN_PROGRESS: 1,
      IN_REVIEW: 1,
      DONE: 5,
      CANCELLED: 0,
    },
    runs7d: {
      QUEUED: 1,
      RUNNING: 2,
      SUCCEEDED: 7,
      FAILED: 1,
      CANCELLED: 0,
      INTERRUPTED: 0,
    },
    recentRuns: [],
  };
}

function makePendingReleases(): PendingReleasesResponse {
  return {
    items: [
      {
        id: "rel-1",
        projectSlug: "demo",
        releaseVersion: "0.5.0",
        kind: "release_train",
        targetSha: "a".repeat(40),
        digest: "b".repeat(64),
        createdAt: "2026-12-11T00:00:00.000Z",
        status: "waiting_uat",
        invalid: false,
        images: [],
        pipelineRuns: [],
        migrations: [],
        pullRequests: [],
        rollbackPlan: null,
        approvals: [],
        approveLink: null,
      },
    ],
  };
}

function makeOwnerInbox(): OwnerInboxResponse {
  return {
    totalCount: 5,
    releases: { count: 2, items: [] },
    pullRequests: { count: 1, items: [] },
    taskContracts: { count: 1, items: [] },
    escalations: { count: 1, items: [] },
  };
}

describe("DashboardView (UX-04)", () => {
  it("renders open tasks, runs, approval KPIs, and todo links when APIs return data", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe(["task:read", "approval:read", "support_ticket:read"]),
        data: makeDashboard(),
        ownerInbox: makeOwnerInbox(),
        pendingReleases: makePendingReleases(),
      }),
    );

    expect(html).toContain('data-testid="kpi-open-tasks"');
    expect(html).toContain(">8<"); // 4 + 2 + 1 + 1
    expect(html).toContain('data-testid="kpi-runs-status"');
    expect(html).toContain("2 / 1");
    expect(html).toContain('data-testid="kpi-pending-approvals"');
    expect(html).toContain('data-testid="todo-item-inbox"');
    expect(html).toContain('data-testid="todo-item-approvals"');
    expect(html).toContain('data-testid="todo-item-tasks"');
    expect(html).toContain('data-testid="todo-item-support"');
    expect(html).toContain('href="/inbox"');
    expect(html).toContain('href="/approvals"');
    expect(html).toContain('href="/tasks"');
    expect(html).toContain('href="/support"');
  });

  it("hides approval KPI when pendingReleases and ownerInbox APIs return null", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe(["task:read"]),
        data: makeDashboard(),
        ownerInbox: null,
        pendingReleases: null,
      }),
    );

    expect(html).toContain('data-testid="kpi-open-tasks"');
    expect(html).not.toContain('data-testid="kpi-pending-approvals"');
    expect(html).not.toContain('data-testid="todo-item-inbox"');
    expect(html).not.toContain('data-testid="todo-item-approvals"');
    expect(html).not.toContain('data-testid="todo-item-support"');
    expect(html).toContain('data-testid="todo-item-tasks"');
  });

  it("shows empty todo state when user has no todo permissions and inbox/approvals are null", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe([]),
        data: makeDashboard(),
        ownerInbox: null,
        pendingReleases: null,
      }),
    );

    expect(html).toContain('data-testid="empty-dashboard-todo"');
    expect(html).toContain("Không có mục cần xử lý");
  });

  it("hides all KPIs and shows forbidden message when dashboard API returns null", () => {
    const html = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe([]),
        data: null,
        ownerInbox: null,
        pendingReleases: null,
      }),
    );

    expect(html).not.toContain('data-testid="dashboard-kpi-grid"');
    expect(html).toContain("Bạn chưa có quyền xem tổng quan trong tổ chức này.");
  });

  it("renders Quick Start card when onboarding steps are incomplete and hides it when all 5 steps are done", () => {
    const perms = [
      "dashboard:read",
      "project:read",
      "project:write",
      "agent:write",
      "worker:write",
      "task:read",
      "task:write",
    ];
    const incompleteHtml = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe(perms),
        data: makeDashboard(),
        ownerInbox: null,
        pendingReleases: null,
        firstProjectSlug: "alpha",
        githubReposCount: null,
        hasAssignedTask: false,
      }),
    );

    expect(incompleteHtml).toContain('data-testid="dashboard-quick-start"');
    expect(incompleteHtml).toContain("Bắt đầu nhanh");
    expect(incompleteHtml).toContain("Không xác định");
    expect(incompleteHtml).toContain('href="/projects/alpha/github"');
    expect(incompleteHtml).toContain('href="/projects/alpha/tasks"');

    const completeHtml = renderToStaticMarkup(
      createElement(DashboardView, {
        me: makeMe(perms),
        data: makeDashboard(),
        ownerInbox: null,
        pendingReleases: null,
        firstProjectSlug: "alpha",
        githubReposCount: 1,
        hasAssignedTask: true,
      }),
    );

    expect(completeHtml).not.toContain('data-testid="dashboard-quick-start"');
  });
});
