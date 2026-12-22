import fs from "node:fs";
import path from "node:path";
import type { PrReview, Run, Task, TaskContract, TaskDependencies, TaskPrFixLoop, TaskPullRequest } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { getDispatchGuardState } from "../dispatch-form";
import { TaskDetailView } from "./task-detail";

const BASE_SHA = "0".repeat(40);
const HEAD_SHA = "abcdef1" + "2".repeat(33);

const baseTask: Task = {
  number: 42,
  projectSlug: "core-app",
  title: "Thêm liên kết PR & task",
  description: null,
  status: "IN_REVIEW",
  priority: "medium",
  agentSlug: null,
  cancelReason: null,
  epicSlug: null,
  sprintNumber: null,
  requiredCapabilities: [],
  createdAt: "2026-12-04T00:00:00.000Z",
  updatedAt: "2026-12-04T00:00:00.000Z",
};

const emptyDeps: TaskDependencies = {
  dependsOn: [],
  blockedBy: [],
  dependents: [],
};

describe("TaskDetailView Pull request section (AC-6 / P5-05)", () => {
  it("does not use dangerouslySetInnerHTML or innerHTML and has no PR creation buttons", () => {
    const detailSrc = fs.readFileSync(path.resolve(__dirname, "task-detail.tsx"), "utf-8");
    const pageSrc = fs.readFileSync(path.resolve(__dirname, "page.tsx"), "utf-8");
    expect(detailSrc).not.toContain("dangerouslySetInnerHTML");
    expect(pageSrc).not.toContain("dangerouslySetInnerHTML");
    expect(detailSrc).not.toContain(".innerHTML");
    expect(pageSrc).not.toContain(".innerHTML");
  });

  it("renders linked PRs with shortened SHAs, full SHA titles, escaped HTML title, status, and safe links only", () => {
    const prs: TaskPullRequest[] = [
      {
        repoFullName: "example-org/example-repo",
        number: 101,
        title: '<img src=x onerror="alert(1)">',
        state: "open",
        merged: false,
        draft: true,
        headRef: "ai/t42-them-lien-ket-pr-task",
        headSha: HEAD_SHA,
        baseRef: "main",
        baseSha: BASE_SHA,
        matchedBy: "branch",
        htmlUrl: "https://github.com/example-org/example-repo/pull/101",
        ghUpdatedAt: "2026-12-04T10:00:00.000Z",
      },
      {
        repoFullName: "example-org/example-repo",
        number: 102,
        title: "Merged PR with bad URL",
        state: "closed",
        merged: true,
        draft: false,
        headRef: "feat/old",
        headSha: HEAD_SHA,
        baseRef: "main",
        baseSha: BASE_SHA,
        matchedBy: "title",
        htmlUrl: "javascript:alert(1)",
        ghUpdatedAt: "2026-12-04T09:00:00.000Z",
      },
    ];

    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prs,
        canWrite: false,
      }),
    );

    expect(html).toContain("Pull request");
    expect(html).toContain("#101");
    expect(html).toContain("#102");
    expect(html).not.toMatch(/<img\b/i);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("(open · draft)");
    expect(html).toContain("(merged)");
    expect(html).toContain(`title="${HEAD_SHA}"`);
    expect(html).toContain(`>${HEAD_SHA.slice(0, 7)}</code>`);
    expect(html).toContain(`title="${BASE_SHA}"`);
    expect(html).toContain(`>${BASE_SHA.slice(0, 7)}</code>`);
    expect(html).toContain('href="https://github.com/example-org/example-repo/pull/101"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="javascript:alert(1)"');
  });

  it("shows suggested branch name and PR title as plain text when no PR is linked, without create buttons", () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: [],
        canWrite: true,
      }),
    );

    expect(html).toContain("Chưa có Pull request nào gắn với task này.");
    expect(html).toContain("ai/t42-them-lien-ket-pr-task");
    expect(html).toContain("[core-app#42] Thêm liên kết PR &amp; task");
    const prSectionMatch = html.match(/<section aria-label="Pull request"[\s\S]*?<\/section>/);
    expect(prSectionMatch).not.toBeNull();
    expect(prSectionMatch![0]).not.toMatch(/<button\b/i);
    expect(prSectionMatch![0]).not.toMatch(/<form\b/i);
  });
});

describe("TaskDetailView PR Reviews (AC-7 / P5-06)", () => {
  const linkedPrs: TaskPullRequest[] = [
    {
      repoId: 7001,
      repoFullName: "example-org/example-repo",
      number: 101,
      title: "Add feature",
      state: "open",
      merged: false,
      draft: false,
      headRef: "ai/t42-add-feature",
      headSha: HEAD_SHA,
      baseRef: "main",
      baseSha: BASE_SHA,
      matchedBy: "branch",
      htmlUrl: "https://github.com/example-org/example-repo/pull/101",
      ghUpdatedAt: "2026-12-04T10:00:00.000Z",
    },
  ];

  it("shows Claude review button only for org_admin/maintainer when flag is enabled", () => {
    const shown = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        claudePrReviewEnabled: true,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(shown).toContain("Claude review");
    expect(shown).toContain('data-testid="claude-review-btn-101"');

    const hiddenRole = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        claudePrReviewEnabled: true,
        canRequestPrReview: false,
        canWrite: true,
      }),
    );
    expect(hiddenRole).not.toContain('data-testid="claude-review-btn-101"');

    const hiddenFlag = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        claudePrReviewEnabled: false,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(hiddenFlag).not.toContain('data-testid="claude-review-btn-101"');
  });

  it("renders disclaimer, stale label, inconclusive reason, and HTML-escaped findings as plain text", () => {
    const reviews: PrReview[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        repoId: 7001,
        repoFullName: "example-org/example-repo",
        prNumber: 101,
        headSha: "deadbee" + "0".repeat(33),
        baseSha: BASE_SHA,
        status: "completed",
        verdict: "INCONCLUSIVE",
        inconclusiveReason: "truncated",
        findings: [
          {
            severity: "minor",
            file: "src/app.ts",
            line: 12,
            text: '<script>alert(1)</script><img src=x onerror="alert(2)">',
          },
        ],
        acceptance: [{ id: "AC-1", result: "unclear", note: "<b>need test</b>" }],
        summary: "Review <i>summary</i>",
        truncated: true,
        model: "claude-opus-5-5",
        requestedAt: "2026-12-04T10:05:00.000Z",
        startedAt: "2026-12-04T10:05:01.000Z",
        completedAt: "2026-12-04T10:05:10.000Z",
        stale: true,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: reviews,
        claudePrReviewEnabled: true,
        canRequestPrReview: true,
        canWrite: false,
      }),
    );

    expect(html).toContain("INCONCLUSIVE");
    expect(html).toContain("Kết quả tham khảo của AI, không phải phê duyệt");
    expect(html).toContain("deadbee");
    expect(html).toContain("Đã cũ");
    expect(html).toContain("truncated");
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<b>need test<\/b>/i);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&quot;alert(2)&quot;&gt;");
  });

  it("renders pending state for queued/running without continuous setInterval polling", () => {
    const detailSrc = fs.readFileSync(path.resolve(__dirname, "task-detail.tsx"), "utf-8");
    expect(detailSrc).not.toContain("setInterval");

    const queuedReviews: PrReview[] = [
      {
        id: "22222222-2222-4222-8222-222222222222",
        repoId: 7001,
        repoFullName: "example-org/example-repo",
        prNumber: 101,
        headSha: null,
        baseSha: null,
        status: "running",
        verdict: null,
        inconclusiveReason: null,
        findings: [],
        acceptance: [],
        summary: null,
        truncated: false,
        model: null,
        requestedAt: "2026-12-04T10:05:00.000Z",
        startedAt: "2026-12-04T10:05:01.000Z",
        completedAt: null,
        stale: false,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: queuedReviews,
        claudePrReviewEnabled: true,
        canRequestPrReview: false,
        canWrite: false,
      }),
    );

    expect(html).toContain("Đang review…");
    expect(html).toContain('data-testid="pr-101-review-reload-btn"');
  });
});

describe("TaskDetailView Check Publish & Untrusted Badge (AC-7 / P5-07)", () => {
  const baseReview: PrReview = {
    id: "33333333-3333-4333-8333-333333333333",
    repoId: 7001,
    repoFullName: "example-org/example-repo",
    prNumber: 101,
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    status: "completed",
    verdict: "PASS",
    inconclusiveReason: null,
    findings: [],
    acceptance: [],
    summary: "All good",
    truncated: false,
    model: "claude-opus-5-5",
    requestedAt: "2026-12-04T10:05:00.000Z",
    startedAt: "2026-12-04T10:05:01.000Z",
    completedAt: "2026-12-04T10:05:10.000Z",
    stale: false,
    checkRunId: null,
    checkRunUrl: null,
    publishedAt: null,
  };

  const prsWithChecks: TaskPullRequest[] = [
    {
      repoId: 7001,
      repoFullName: "example-org/example-repo",
      number: 101,
      title: "Add feature",
      state: "open",
      merged: false,
      draft: false,
      headRef: "ai/t42-add-feature",
      headSha: HEAD_SHA,
      baseRef: "main",
      baseSha: BASE_SHA,
      matchedBy: "branch",
      htmlUrl: "https://github.com/example-org/example-repo/pull/101",
      ghUpdatedAt: "2026-12-04T10:00:00.000Z",
      checks: [
        {
          id: 9001,
          name: "claude-review",
          status: "completed",
          conclusion: "success",
          appSlug: "other-app",
          appId: 9999999,
          completedAt: "2026-12-04T10:06:00.000Z",
          trusted: false,
        },
      ],
    },
  ];

  it("does not use window.confirm or confirm() in task-detail.tsx", () => {
    const detailSrc = fs.readFileSync(path.resolve(__dirname, "task-detail.tsx"), "utf-8");
    expect(detailSrc).not.toContain("window.confirm");
    expect(detailSrc).not.toMatch(/\bconfirm\s*\(/);
  });

  it("shows Đăng lên GitHub button only for org_admin/maintainer when flag is enabled, review completed, non-stale, and unpublished", () => {
    const shown = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [baseReview],
        claudePrReviewEnabled: true,
        githubChecksPublishEnabled: true,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(shown).toContain("Đăng lên GitHub");
    expect(shown).toContain('data-testid="publish-check-btn-101"');

    // Flag disabled -> hidden
    const flagOff = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [baseReview],
        claudePrReviewEnabled: true,
        githubChecksPublishEnabled: false,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(flagOff).not.toContain('data-testid="publish-check-btn-101"');

    // Non-admin/maintainer -> hidden
    const roleOff = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [baseReview],
        claudePrReviewEnabled: true,
        githubChecksPublishEnabled: true,
        canRequestPrReview: false,
        canWrite: true,
      }),
    );
    expect(roleOff).not.toContain('data-testid="publish-check-btn-101"');

    // Stale -> hidden
    const staleHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [{ ...baseReview, stale: true }],
        claudePrReviewEnabled: true,
        githubChecksPublishEnabled: true,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(staleHtml).not.toContain('data-testid="publish-check-btn-101"');
  });

  it("renders inline confirmation step explaining check is not human approval", () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [baseReview],
        claudePrReviewEnabled: true,
        githubChecksPublishEnabled: true,
        canRequestPrReview: true,
        initialPublishConfirmReviewId: baseReview.id,
        canWrite: true,
      }),
    );

    expect(html).toContain('data-testid="publish-check-confirm-101"');
    expect(html).toContain("claude-review");
    expect(html).toContain("không phải phê duyệt");
    expect(html).toContain('data-testid="publish-check-confirm-btn-101"');
    expect(html).toContain('data-testid="publish-check-cancel-btn-101"');
  });

  it("renders published timestamp and safe GitHub check URL only", () => {
    const safePublished = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [
          {
            ...baseReview,
            checkRunId: 55501,
            checkRunUrl: "https://github.com/example-org/example-repo/runs/55501",
            publishedAt: "2026-12-04T10:10:00.000Z",
          },
        ],
        githubChecksPublishEnabled: true,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(safePublished).toContain("Đã đăng lúc");
    expect(safePublished).toContain('href="https://github.com/example-org/example-repo/runs/55501"');
    expect(safePublished).not.toContain('data-testid="publish-check-btn-101"');

    const unsafePublished = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        initialPrReviews: [
          {
            ...baseReview,
            checkRunId: 55501,
            checkRunUrl: "javascript:alert(1)",
            publishedAt: "2026-12-04T10:10:00.000Z",
          },
        ],
        githubChecksPublishEnabled: true,
        canRequestPrReview: true,
        canWrite: true,
      }),
    );
    expect(unsafePublished).toContain("Đã đăng lúc");
    expect(unsafePublished).not.toContain("javascript:");
    expect(unsafePublished).not.toContain('data-testid="pr-101-review-check-link"');
  });

  it("renders untrusted badge for spoofed claude-review check and omits it when trusted", () => {
    const untrustedHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: prsWithChecks,
        canWrite: false,
      }),
    );
    expect(untrustedHtml).toContain("Không tin cậy (App khác)");

    const trustedHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: [
          {
            ...prsWithChecks[0]!,
            checks: [{ ...prsWithChecks[0]!.checks![0]!, appId: 6002521, trusted: true }],
          },
        ],
        canWrite: false,
      }),
    );
    expect(trustedHtml).not.toContain("Không tin cậy (App khác)");
  });
});

describe("TaskDetailView Fix-Review Loop UI (AC-7 / P5-08)", () => {
  const changesReview: PrReview = {
    id: "44444444-4444-4444-8444-444444444444",
    repoId: 7001,
    repoFullName: "example-org/example-repo",
    prNumber: 101,
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    status: "completed",
    verdict: "CHANGES_REQUIRED",
    inconclusiveReason: null,
    findings: [
      {
        severity: "major",
        file: "src/fixme.ts",
        line: 9,
        text: "<script>xss()</script> Missing tenant scope",
      },
    ],
    acceptance: [{ id: "AC-1", result: "not_met", note: "Missing scope" }],
    summary: "Needs fix",
    truncated: false,
    model: "claude-opus-5-5",
    requestedAt: "2026-12-04T10:05:00.000Z",
    startedAt: "2026-12-04T10:05:01.000Z",
    completedAt: "2026-12-04T10:05:10.000Z",
    stale: false,
  };

  const linkedPrs: TaskPullRequest[] = [
    {
      repoId: 7001,
      repoFullName: "example-org/example-repo",
      number: 101,
      title: "Add feature",
      state: "open",
      merged: false,
      draft: false,
      headRef: "ai/t42-add-feature",
      headSha: HEAD_SHA,
      baseRef: "main",
      baseSha: BASE_SHA,
      matchedBy: "branch",
      htmlUrl: "https://github.com/example-org/example-repo/pull/101",
      ghUpdatedAt: "2026-12-04T10:00:00.000Z",
    },
  ];

  it("renders status badges for fixing, awaiting_review, passed, blocked, and needs_human", () => {
    const cases: Array<{ status: TaskPrFixLoop["fixLoop"]["status"]; expected: string }> = [
      { status: "fixing", expected: "Đang sửa" },
      { status: "awaiting_review", expected: "Chờ review lại" },
      { status: "passed", expected: "Đã đạt" },
      { status: "blocked", expected: "Cần người xử lý — đã sửa 2/2 lần" },
      { status: "needs_human", expected: "Cần người xem (review không kết luận được)" },
    ];

    for (const c of cases) {
      const html = renderToStaticMarkup(
        createElement(TaskDetailView, {
          projectSlug: "core-app",
          task: baseTask,
          initialDeps: emptyDeps,
          initialPullRequests: linkedPrs,
          initialPrReviews: [changesReview],
          initialFixLoops: [
            {
              repoId: 7001,
              prNumber: 101,
              latestReviewId: changesReview.id,
              fixLoop: {
                status: c.status,
                attemptsUsed: c.status === "blocked" ? 2 : 1,
                maxAttempts: 2,
                canRequestFix: false,
                reason: c.status === "blocked" ? "max_attempts" : c.status === "needs_human" ? "review_inconclusive" : null,
              },
            },
          ],
          canWrite: true,
        }),
      );
      expect(html).toContain('data-testid="pr-101-fix-loop-badge"');
      expect(html).toContain(c.expected);
    }
  });

  it("shows Gửi agent sửa (lần n/m) button + worker selector only when canRequestFix && canDispatch, with inline confirmation", () => {
    const readyFixLoop: TaskPrFixLoop[] = [
      {
        repoId: 7001,
        prNumber: 101,
        latestReviewId: changesReview.id,
        fixLoop: {
          status: "ready",
          attemptsUsed: 0,
          maxAttempts: 2,
          canRequestFix: true,
          reason: null,
        },
      },
    ];

    const shown = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: [changesReview],
        initialFixLoops: readyFixLoop,
        canDispatch: true,
        workers: [{ slug: "mock-1", name: "Mock Worker 1" }],
        canWrite: true,
      }),
    );
    expect(shown).toContain("Gửi agent sửa (lần 1/2)");
    expect(shown).toContain('data-testid="fix-loop-request-btn-101"');
    expect(shown).toContain('data-testid="fix-loop-worker-select-101"');
    expect(shown).toContain("Mock Worker 1");

    // Inline confirmation step renders without window.confirm
    const confirmed = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: [changesReview],
        initialFixLoops: readyFixLoop,
        canDispatch: true,
        workers: [{ slug: "mock-1", name: "Mock Worker 1" }],
        initialFixConfirmPrKey: "7001-101",
        canWrite: true,
      }),
    );
    expect(confirmed).toContain('data-testid="fix-loop-confirm-101"');
    expect(confirmed).toContain('data-testid="fix-loop-confirm-btn-101"');
    expect(confirmed).toContain('data-testid="fix-loop-cancel-btn-101"');
    expect(confirmed).toContain("Xác nhận gửi agent sửa (lần 1/2)");

    // No dispatch permission -> hidden
    const noDispatch = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: [changesReview],
        initialFixLoops: readyFixLoop,
        canDispatch: false,
        workers: [{ slug: "mock-1", name: "Mock Worker 1" }],
        canWrite: false,
      }),
    );
    expect(noDispatch).not.toContain('data-testid="fix-loop-request-btn-101"');

    // canRequestFix=false -> hidden
    const notReady = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: [changesReview],
        initialFixLoops: [
          {
            repoId: 7001,
            prNumber: 101,
            latestReviewId: changesReview.id,
            fixLoop: {
              status: "blocked",
              attemptsUsed: 2,
              maxAttempts: 2,
              canRequestFix: false,
              reason: "max_attempts",
            },
          },
        ],
        canDispatch: true,
        workers: [{ slug: "mock-1", name: "Mock Worker 1" }],
        canWrite: true,
      }),
    );
    expect(notReady).not.toContain('data-testid="fix-loop-request-btn-101"');
  });

  it("renders blocked message and plain-text escaped findings when blocked", () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: linkedPrs,
        initialPrReviews: [changesReview],
        initialFixLoops: [
          {
            repoId: 7001,
            prNumber: 101,
            latestReviewId: changesReview.id,
            fixLoop: {
              status: "blocked",
              attemptsUsed: 2,
              maxAttempts: 2,
              canRequestFix: false,
              reason: "max_attempts",
            },
          },
        ],
        canDispatch: true,
        workers: [{ slug: "mock-1", name: "Mock Worker 1" }],
        canWrite: true,
      }),
    );

    expect(html).toContain('data-testid="pr-101-fix-loop-blocked"');
    expect(html).toContain("Đã hết số lần sửa tự động, cần người xử lý");
    expect(html).toContain('data-testid="pr-101-blocked-findings"');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).toContain("&lt;script&gt;xss()&lt;/script&gt; Missing tenant scope");
  });
});

describe("TaskDetailView 3-step Agent Dispatch & Guard (UXR-2 / UXR-21)", () => {
  it("getDispatchGuardState enforces workers, taskStatus, and 4 contractStates for remote_coding while leaving mock unaffected", () => {
    expect(
      getDispatchGuardState({ workers: [], selectedWorkerSlug: "", taskStatus: "TODO", contractState: "missing" }),
    ).toEqual({ disabled: true, reason: "Chưa có worker khả dụng." });

    expect(
      getDispatchGuardState({
        workers: [{ slug: "w1", name: "Mock", type: "mock" }],
        selectedWorkerSlug: "w1",
        taskStatus: "BACKLOG",
        contractState: "approved",
      }),
    ).toEqual({
      disabled: true,
      reason: "Chỉ có thể giao việc khi task ở trạng thái Cần làm (TODO) hoặc Đang làm (IN_PROGRESS).",
    });

    // Coding worker ("remote_coding") requires approved contract
    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "TODO",
        contractState: "missing",
      }),
    ).toEqual({ disabled: true, reason: "Cần hợp đồng trước" });

    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "TODO",
        contractState: "pending",
      }),
    ).toEqual({ disabled: true, reason: "Hợp đồng chưa được duyệt" });

    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "IN_PROGRESS",
        contractState: "stale",
      }),
    ).toEqual({ disabled: true, reason: "Hợp đồng đã sửa sau khi duyệt, cần duyệt lại" });

    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "IN_PROGRESS",
        contractState: "approved",
      }),
    ).toEqual({ disabled: false, reason: null });

    // Mock worker is not blocked by any contractState
    for (const contractState of ["missing", "pending", "stale", "approved"] as const) {
      expect(
        getDispatchGuardState({
          workers: [{ slug: "m1", name: "Mock", type: "mock" }],
          selectedWorkerSlug: "m1",
          taskStatus: "TODO",
          contractState,
        }),
      ).toEqual({ disabled: false, reason: null });
    }

    // Backwards compatibility for callers like board.tsx (no contractState/hasContract passed)
    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "TODO",
      }),
    ).toEqual({ disabled: false, reason: null });

    // Backwards compatibility for legacy hasContract boolean callers
    expect(
      getDispatchGuardState({
        workers: [{ slug: "rc1", name: "Remote", type: "remote_coding" }],
        selectedWorkerSlug: "rc1",
        taskStatus: "TODO",
        hasContract: false,
      }),
    ).toEqual({ disabled: true, reason: "Cần hợp đồng trước" });
  });

  it("renders 3-step card with missing contract, no-worker link, and empty run state", () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [],
        contract: null,
        contractState: "missing",
        latestRun: null,
        canWrite: true,
      }),
    );

    expect(html).toContain("Giao việc cho agent");
    expect(html).toContain("1. Hợp đồng");
    expect(html).toContain("Chưa có");
    expect(html).toContain("Soạn hợp đồng");
    expect(html).toContain('href="/projects/core-app/tasks/42/contract"');
    expect(html).not.toContain("Duyệt ở tab Hợp đồng");
    expect(html).toContain("2. Giao cho worker");
    expect(html).toContain('href="/workers"');
    expect(html).toContain("Tạo worker");
    expect(html).toContain("3. Lượt chạy");
    expect(html).toContain("Chưa chạy");
    expect(html).toContain("Xem lịch sử chạy");
  });

  it("renders contract step states (missing, pending, stale, approved) and locks remote_coding unless approved", () => {
    const sampleContract: TaskContract = {
      version: 1,
      objective: "Build UXR-2 flow",
      acceptanceCriteria: [{ id: "AC-1", text: "Done" }],
      allowedPaths: ["apps/web/**", "docs/ux/**"],
      forbiddenPaths: [],
      testCommands: [["pnpm", "test"]],
      outOfScope: [],
      notes: null,
    };
    const sampleRun: Run = {
      id: "55555555-5555-4555-8555-555555555555",
      taskNumber: 42,
      projectSlug: "core-app",
      workerSlug: "rc-1",
      attempt: 2,
      status: "SUCCEEDED",
      queuedAt: "2026-12-17T00:00:00.000Z",
      startedAt: "2026-12-17T00:00:05.000Z",
      finishedAt: "2026-12-17T00:01:00.000Z",
      outputSummary: "Done",
      log: null,
      errorCode: null,
      retryOf: null,
      retryCount: 0,
      deadLetteredAt: null,
      deadLetterReason: null,
    };

    const approvedHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [{ slug: "rc-1", name: "Remote (agent code thật)", type: "remote_coding" }],
        contract: sampleContract,
        contractState: "approved",
        latestRun: sampleRun,
        canWrite: true,
      }),
    );

    expect(approvedHtml).toContain("badge badge-success");
    expect(approvedHtml).toContain("Đã duyệt");
    expect(approvedHtml).toContain("Sửa hợp đồng");
    expect(approvedHtml).not.toContain("Duyệt ở tab Hợp đồng");
    expect(approvedHtml).toContain("Build UXR-2 flow (2 file được phép)");
    expect(approvedHtml).toContain("SUCCEEDED");
    expect(approvedHtml).toContain('href="/runs/55555555-5555-4555-8555-555555555555"');
    expect(approvedHtml).not.toContain("Cần hợp đồng trước");
    expect(approvedHtml).not.toContain("Hợp đồng chưa được duyệt");
    expect(approvedHtml).not.toMatch(/<button[^>]*disabled[^>]*data-testid="dispatch-submit-btn-42"/);

    const pendingHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [{ slug: "rc-1", name: "Remote (agent code thật)", type: "remote_coding" }],
        contract: sampleContract,
        contractState: "pending",
        latestRun: null,
        canWrite: true,
      }),
    );
    expect(pendingHtml).toContain("Chờ duyệt");
    expect(pendingHtml).toContain("Duyệt ở tab Hợp đồng");
    expect(pendingHtml).toContain('href="/projects/core-app/contracts"');
    expect(pendingHtml).toContain("Hợp đồng chưa được duyệt");
    expect(pendingHtml).toMatch(/<button[^>]*disabled[^>]*data-testid="dispatch-submit-btn-42"/);
    expect(pendingHtml).not.toContain('data-testid="approve-contract-btn"');

    const staleHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [{ slug: "rc-1", name: "Remote (agent code thật)", type: "remote_coding" }],
        contract: sampleContract,
        contractState: "stale",
        latestRun: null,
        canWrite: true,
      }),
    );
    expect(staleHtml).toContain("Đã sửa sau khi duyệt — cần duyệt lại");
    expect(staleHtml).toContain("Duyệt ở tab Hợp đồng");
    expect(staleHtml).toContain('href="/projects/core-app/contracts"');
    expect(staleHtml).toContain("Hợp đồng đã sửa sau khi duyệt, cần duyệt lại");
    expect(staleHtml).toMatch(/<button[^>]*disabled[^>]*data-testid="dispatch-submit-btn-42"/);

    const missingHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [{ slug: "rc-1", name: "Remote (agent code thật)", type: "remote_coding" }],
        contract: null,
        contractState: "missing",
        latestRun: null,
        canWrite: true,
      }),
    );
    expect(missingHtml).toContain("Chưa có");
    expect(missingHtml).toContain("Soạn hợp đồng");
    expect(missingHtml).not.toContain("Duyệt ở tab Hợp đồng");
    expect(missingHtml).toContain("Cần hợp đồng trước");
    expect(missingHtml).toMatch(/<button[^>]*disabled[^>]*data-testid="dispatch-submit-btn-42"/);

    const mockWithPendingHtml = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: true,
        workers: [{ slug: "m-1", name: "Mock Worker", type: "mock" }],
        contract: sampleContract,
        contractState: "pending",
        latestRun: null,
        canWrite: true,
      }),
    );
    expect(mockWithPendingHtml).not.toContain("Hợp đồng chưa được duyệt");
    expect(mockWithPendingHtml).not.toMatch(/<button[^>]*disabled[^>]*data-testid="dispatch-submit-btn-42"/);
  });

  it("shows 'Không có quyền' and hides dispatch form when canDispatch is false (viewer, UAT-09-21)", () => {
    const html = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: { ...baseTask, status: "TODO" },
        initialDeps: emptyDeps,
        canDispatch: false,
        workers: [{ slug: "rc-1", name: "Remote (agent code thật)", type: "remote_coding" }],
        contract: null,
        contractState: "missing",
        latestRun: null,
        canWrite: false,
      }),
    );

    expect(html).toContain("2. Giao cho worker");
    expect(html).toContain("Không có quyền");
    expect(html).not.toContain('data-testid="dispatch-submit-btn-42"');
    expect(html).not.toContain('name="workerSlug"');
  });

  it("formats review publishedAt using the provided org timezone", () => {
    const htmlUtc = renderToStaticMarkup(
      createElement(TaskDetailView, {
        projectSlug: "core-app",
        task: baseTask,
        initialDeps: emptyDeps,
        initialPullRequests: [
          {
            repoId: 10,
            repoFullName: "example-org/core-app",
            number: 99,
            title: "PR",
            state: "open",
            merged: false,
            draft: false,
            matchedBy: "branch",
            htmlUrl: "https://github.com/example-org/core-app/pull/99",
            ghUpdatedAt: "2026-11-30T17:00:00.000Z",
            baseRef: "main",
            baseSha: "a".repeat(40),
            headRef: "ai/T42",
            headSha: "b".repeat(40),
            checks: [],
          },
        ],
        initialPrReviews: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            repoId: 10,
            repoFullName: "example-org/core-app",
            prNumber: 99,
            status: "completed",
            verdict: "PASS",
            summary: "Looks good",
            findings: [],
            acceptance: [],
            inconclusiveReason: null,
            headSha: "b".repeat(40),
            baseSha: "a".repeat(40),
            stale: false,
            truncated: false,
            model: "claude-opus-5-5",
            checkRunId: 123,
            checkRunUrl: "https://github.com/example-org/core-app/runs/123",
            publishedAt: "2026-11-30T17:30:00.000Z",
            requestedAt: "2026-11-30T17:00:00.000Z",
            startedAt: "2026-11-30T17:01:00.000Z",
            completedAt: "2026-11-30T17:05:00.000Z",
          },
        ],
        canWrite: false,
        timezone: "UTC",
      }),
    );

    expect(htmlUtc).toContain("Đã đăng lúc");
    expect(htmlUtc).toContain("30/11/2026");
  });
});
