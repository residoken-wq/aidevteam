import fs from "node:fs";
import path from "node:path";
import type { ProjectGithubResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectGithubView } from "./github-view";

const SHA40_1 = "1".repeat(40);
const SHA40_2 = "2".repeat(40);
const BASE_SHA = "0".repeat(40);

describe("ProjectGithubView security & rendering (AC-4 / P5-11)", () => {
  const viewPath = path.resolve(__dirname, "./github-view.tsx");
  const pagePath = path.resolve(__dirname, "./page.tsx");

  it("does not use dangerouslySetInnerHTML or innerHTML or write buttons/forms", () => {
    const viewCode = fs.readFileSync(viewPath, "utf-8");
    const pageCode = fs.readFileSync(pagePath, "utf-8");
    expect(viewCode).not.toContain("dangerouslySetInnerHTML");
    expect(pageCode).not.toContain("dangerouslySetInnerHTML");
    expect(viewCode).not.toContain(".innerHTML");
    expect(pageCode).not.toContain(".innerHTML");
    expect(viewCode).not.toMatch(/<button\b/i);
    expect(viewCode).not.toMatch(/<form\b/i);
  });

  it("renders PR title containing HTML payload as escaped plain text without creating an img element (AC-4)", () => {
    const data: ProjectGithubResponse = {
      repos: [
        {
          id: 9000000901,
          fullName: "example-org/example-repo",
          private: false,
          archived: false,
          removed: false,
        },
      ],
      pulls: [
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 1,
          title: '<img src=x onerror="alert(1)">',
          state: "open",
          draft: false,
          merged: false,
          headRef: "feat/xss",
          headSha: SHA40_1,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: "test-user-01",
          htmlUrl: "https://github.com/example-org/example-repo/pull/1",
          ghUpdatedAt: "2026-12-01T10:00:00.000Z",
          checks: [
            {
              id: 9000000921,
              name: "ci",
              status: "completed",
              conclusion: "success",
              appSlug: "example-app",
              appId: 9000000931,
              completedAt: "2026-12-01T10:00:00.000Z",
            },
            {
              id: 9000000922,
              name: "claude-review",
              status: "completed",
              conclusion: "failure",
              appSlug: "example-app",
              appId: 9000000931,
              completedAt: "2026-12-01T10:00:00.000Z",
            },
          ],
          statuses: [],
          summary: "failure",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ProjectGithubView, { slug: "example-project", state: "open", data }),
    );

    expect(html).not.toMatch(/<img\b/i);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain('data-testid="pr-9000000901-1-summary"');
    expect(html).toContain("Lỗi");
    expect(html).toContain(`title="${SHA40_1}"`);
    expect(html).toContain(`>${SHA40_1.slice(0, 7)}</code>`);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Mở trên GitHub");
    expect(html).toContain('data-check-failure="true"');
  });

  it("renders empty state when project has no linked repo", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectGithubView, {
        slug: "empty-proj",
        state: "open",
        data: { repos: [], pulls: [] },
      }),
    );

    expect(html).toContain("Project chưa liên kết repository GitHub. Liên kết bằng CLI admin");
    expect(html).toContain("admin repo link");
    expect(html).toContain("Cần quyền quản trị tổ chức để gắn repo.");
  });

  it("renders removed label, all summary labels, and omits unsafe/null htmlUrl", () => {
    const data: ProjectGithubResponse = {
      repos: [
        {
          id: 9000000901,
          fullName: "example-org/example-repo",
          private: true,
          archived: true,
          removed: true,
        },
      ],
      pulls: [
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 10,
          title: "Success PR",
          state: "open",
          draft: true,
          merged: false,
          headRef: "feat/a",
          headSha: SHA40_1,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: null,
          htmlUrl: null,
          ghUpdatedAt: "2026-12-01T10:00:00.000Z",
          checks: [
            {
              id: 1,
              name: "ci",
              status: "completed",
              conclusion: "success",
              appSlug: null,
              appId: null,
              completedAt: null,
            },
          ],
          statuses: [],
          summary: "success",
        },
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 11,
          title: "Pending PR",
          state: "open",
          draft: false,
          merged: false,
          headRef: "feat/b",
          headSha: SHA40_2,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: "test-user-02",
          htmlUrl: "javascript:alert(1)",
          ghUpdatedAt: "2026-12-01T09:00:00.000Z",
          checks: [
            {
              id: 2,
              name: "lint",
              status: "in_progress",
              conclusion: null,
              appSlug: null,
              appId: null,
              completedAt: null,
            },
          ],
          statuses: [],
          summary: "pending",
        },
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 12,
          title: "No Check PR",
          state: "closed",
          draft: false,
          merged: true,
          headRef: "feat/c",
          headSha: SHA40_2,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: "test-user-02",
          htmlUrl: null,
          ghUpdatedAt: "2026-12-01T08:00:00.000Z",
          checks: [],
          statuses: [],
          summary: "none",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ProjectGithubView, { slug: "example-project", state: "all", data }),
    );

    expect(html).toContain("Đã gỡ khỏi App");
    expect(html).toContain("Đạt");
    expect(html).toContain("Đang chạy");
    expect(html).toContain("Chưa có check");
    expect(html).toContain("Draft");
    expect(html).toContain("Merged · Closed");
    expect(html).not.toContain("Mở trên GitHub");
    expect(html).not.toContain("javascript:");
  });

  it("shows untrusted badge for untrusted claude-review checks and omits it when trusted (AC-7 / P5-07)", () => {
    const data: ProjectGithubResponse = {
      repos: [
        {
          id: 9000000901,
          fullName: "example-org/example-repo",
          private: false,
          archived: false,
          removed: false,
        },
      ],
      pulls: [
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 20,
          title: "Spoofed check PR",
          state: "open",
          draft: false,
          merged: false,
          headRef: "feat/spoof",
          headSha: SHA40_1,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: "test-user-01",
          htmlUrl: "https://github.com/example-org/example-repo/pull/20",
          ghUpdatedAt: "2026-12-04T10:00:00.000Z",
          checks: [
            {
              id: 9000000991,
              name: "claude-review",
              status: "completed",
              conclusion: "success",
              appSlug: "other-bot",
              appId: 9999999,
              completedAt: "2026-12-04T10:01:00.000Z",
              trusted: false,
            },
          ],
          statuses: [],
          summary: "none",
        },
        {
          repoId: 9000000901,
          repoFullName: "example-org/example-repo",
          number: 21,
          title: "Trusted check PR",
          state: "open",
          draft: false,
          merged: false,
          headRef: "feat/trusted",
          headSha: SHA40_2,
          baseRef: "main",
          baseSha: BASE_SHA,
          authorLogin: "test-user-01",
          htmlUrl: "https://github.com/example-org/example-repo/pull/21",
          ghUpdatedAt: "2026-12-04T10:02:00.000Z",
          checks: [
            {
              id: 9000000992,
              name: "claude-review",
              status: "completed",
              conclusion: "success",
              appSlug: "conixaicenter",
              appId: 6002521,
              completedAt: "2026-12-04T10:03:00.000Z",
              trusted: true,
            },
          ],
          statuses: [],
          summary: "success",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ProjectGithubView, { slug: "example-project", state: "open", data }),
    );
    expect(html).toContain('data-testid="check-untrusted-9000000991"');
    expect(html).toContain("Không tin cậy (App khác)");
    expect(html).not.toContain('data-testid="check-untrusted-9000000992"');
  });
});
