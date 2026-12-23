import fs from "node:fs";
import path from "node:path";
import type { ContractApprovalStatus, ProjectGithubRepo, TaskGithubIssue } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { ContractActions } from "./contract-actions";

const baseApproval: ContractApprovalStatus = {
  approvedAt: null,
  approvedBy: null,
  approvedSha256: null,
  currentSha256: "a".repeat(64),
  matchesCurrentContract: false,
};

const approvedApproval: ContractApprovalStatus = {
  approvedAt: "2026-12-04T08:00:00.000Z",
  approvedBy: {
    userId: "11111111-1111-4111-8111-111111111111",
    githubUserId: 900000001,
    githubLogin: "test-user-01",
  },
  approvedSha256: "a".repeat(64),
  currentSha256: "a".repeat(64),
  matchesCurrentContract: true,
};

const repos: ProjectGithubRepo[] = [
  { id: 900000901, fullName: "example-org/repo-one", private: false, archived: false, removed: false },
  { id: 900000902, fullName: "example-org/repo-two", private: true, archived: false, removed: false },
];

describe("AC-7 ContractActions Web UI", () => {
  it("shows approval and GitHub issue buttons for org_admin/maintainer when flag is enabled", () => {
    const html = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Normal title",
        hasContract: true,
        approval: approvedApproval,
        githubIssue: null,
        githubIssuesEnabled: true,
        linkedRepos: repos,
        canApproveOrCreateIssue: true,
      }),
    );

    expect(html).toContain("Duyệt contract");
    expect(html).toContain("Huỷ duyệt");
    expect(html).toContain("Tạo issue trên GitHub");
    expect(html).toContain("test-user-01");
    expect(html).toContain("Đã duyệt bởi");
    expect(html).toContain("example-org/repo-one");
    expect(html).toContain("example-org/repo-two");
  });

  it("hides GitHub issue creation button when GITHUB_ISSUES_ENABLED is false", () => {
    const html = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Normal title",
        hasContract: true,
        approval: approvedApproval,
        githubIssue: null,
        githubIssuesEnabled: false,
        linkedRepos: repos,
        canApproveOrCreateIssue: true,
      }),
    );

    expect(html).toContain("Duyệt contract");
    expect(html).not.toContain("Tạo issue trên GitHub");
  });

  it("hides all approval and issue creation buttons for viewer / project_member", () => {
    const html = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Normal title",
        hasContract: true,
        approval: approvedApproval,
        githubIssue: null,
        githubIssuesEnabled: true,
        linkedRepos: repos,
        canApproveOrCreateIssue: false,
      }),
    );

    expect(html).not.toContain("Duyệt contract");
    expect(html).not.toContain("Huỷ duyệt");
    expect(html).not.toContain("Tạo issue trên GitHub");
    expect(html).toContain("Đã duyệt bởi test-user-01");
  });

  it("renders stale approval message when contract changed after approval", () => {
    const html = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Title",
        hasContract: true,
        approval: {
          ...approvedApproval,
          currentSha256: "b".repeat(64),
          matchesCurrentContract: false,
        },
        githubIssue: null,
        githubIssuesEnabled: true,
        linkedRepos: repos,
        canApproveOrCreateIssue: true,
      }),
    );

    expect(html).toContain("Contract đã sửa sau khi duyệt, cần duyệt lại");
  });

  it("escapes HTML in task title so it renders strictly as text", () => {
    const html = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: '<script>alert("xss")</script><img src=x onerror=alert(1)>',
        hasContract: true,
        approval: baseApproval,
        githubIssue: null,
        githubIssuesEnabled: false,
        linkedRepos: [],
        canApproveOrCreateIssue: false,
      }),
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });

  it("renders GitHub issue link with rel=noopener noreferrer only for https://github.com/ URLs", () => {
    const validIssue: TaskGithubIssue = {
      repoId: 900000901,
      repoFullName: "example-org/repo-one",
      number: 42,
      url: "https://github.com/example-org/repo-one/issues/42",
      createdAt: "2026-12-04T08:10:00.000Z",
    };
    const safeHtml = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Title",
        hasContract: true,
        approval: approvedApproval,
        githubIssue: validIssue,
        githubIssuesEnabled: true,
        linkedRepos: repos,
        canApproveOrCreateIssue: true,
      }),
    );
    expect(safeHtml).toContain('href="https://github.com/example-org/repo-one/issues/42"');
    expect(safeHtml).toContain('rel="noopener noreferrer"');

    const unsafeIssue: TaskGithubIssue = {
      ...validIssue,
      url: "javascript:alert(1)",
    };
    const unsafeHtml = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Title",
        hasContract: true,
        approval: approvedApproval,
        githubIssue: unsafeIssue,
        githubIssuesEnabled: true,
        linkedRepos: repos,
        canApproveOrCreateIssue: true,
      }),
    );
    expect(unsafeHtml).not.toContain("javascript:");
    expect(unsafeHtml).not.toContain("<a ");
  });

  it("does not use window.confirm or dangerouslySetInnerHTML in contract components", () => {
    const actionsSrc = fs.readFileSync(path.resolve(__dirname, "contract-actions.tsx"), "utf-8");
    const pageSrc = fs.readFileSync(path.resolve(__dirname, "page.tsx"), "utf-8");
    expect(actionsSrc).not.toContain("window.confirm");
    expect(actionsSrc).not.toMatch(/\bconfirm\s*\(/);
    expect(actionsSrc).not.toContain("dangerouslySetInnerHTML");
    expect(pageSrc).not.toContain("dangerouslySetInnerHTML");
  });

  it("formats approvedAt using the provided org timezone", () => {
    const htmlUtc = renderToStaticMarkup(
      createElement(ContractActions, {
        slug: "proj-a",
        taskNumber: "1",
        taskTitle: "Title",
        hasContract: true,
        approval: {
          ...approvedApproval,
          approvedAt: "2026-11-30T17:30:00.000Z",
        },
        githubIssue: null,
        githubIssuesEnabled: false,
        linkedRepos: [],
        canApproveOrCreateIssue: false,
        timezone: "UTC",
      }),
    );

    expect(htmlUtc).toContain("30/11/2026");
  });
});
