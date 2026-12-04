import fs from "node:fs";
import path from "node:path";
import type { Task, TaskDependencies, TaskPullRequest } from "@aidevteam/contracts";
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
