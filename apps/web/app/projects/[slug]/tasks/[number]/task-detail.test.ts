import fs from "node:fs";
import path from "node:path";
import type { PrReview, Task, TaskDependencies, TaskPullRequest } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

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
