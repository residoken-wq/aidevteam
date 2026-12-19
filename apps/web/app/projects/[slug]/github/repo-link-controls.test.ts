import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { ProjectGithubRepoManager, formatRepoLinkError } from "./repo-link-controls";

describe("ProjectGithubRepoManager & formatRepoLinkError (UXR-13)", () => {
  it("does not import server-api, use dangerouslySetInnerHTML, innerHTML, or inline styles", () => {
    const code = fs.readFileSync(path.resolve(__dirname, "./repo-link-controls.tsx"), "utf-8");
    expect(code).not.toContain("server-api");
    expect(code).not.toContain("dangerouslySetInnerHTML");
    expect(code).not.toContain(".innerHTML");
    expect(code).not.toContain("style={{");
  });

  it("renders Gắn repo select, linked repo list with Gỡ button, and disables repos linked to other projects", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectGithubRepoManager, {
        slug: "proj-a",
        linkedRepos: [
          { id: 9001, fullName: "example-org/repo-linked", private: true, archived: false, removed: false },
        ],
        linkableRepos: [
          { fullName: "example-org/repo-free", private: false, linkedProjectSlug: null },
          { fullName: "example-org/repo-linked", private: true, linkedProjectSlug: "proj-a" },
          { fullName: "example-org/repo-other", private: false, linkedProjectSlug: "proj-b" },
        ],
      }),
    );

    expect(html).toContain("Gắn repo");
    expect(html).toContain('data-testid="repo-9001"');
    expect(html).toContain('data-testid="unlink-repo-9001"');
    expect(html).toContain(">Gỡ</button>");
    expect(html).toContain("example-org/repo-free");
    expect(html).toContain("example-org/repo-other — đang gắn ở proj-b");
    expect(html).toContain("disabled");
    expect(html).toContain(">Gắn</button>");
  });

  it("renders GitHub App sync explanation when linkableRepos is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectGithubRepoManager, {
        slug: "proj-a",
        linkedRepos: [],
        linkableRepos: [],
      }),
    );

    expect(html).toContain(
      "GitHub App chưa được cấp quyền vào repo nào, hoặc chưa đồng bộ. Cấp quyền cho GitHub App trên GitHub rồi đợi đồng bộ.",
    );
    expect(html).not.toContain("admin repo link");
  });

  it("formats Vietnamese error messages with original error codes for all 3 repo-link errors", () => {
    const otherOrg = formatRepoLinkError(409, { message: "repo_linked_other_org" });
    expect(otherOrg).toContain("repo_linked_other_org");
    expect(otherOrg).toContain("tổ chức khác");

    const otherProj = formatRepoLinkError(409, { message: "repo_linked_other_project" });
    expect(otherProj).toContain("repo_linked_other_project");
    expect(otherProj).toContain("dự án khác");

    const notFound = formatRepoLinkError(404, { message: "repo_not_found" });
    expect(notFound).toContain("repo_not_found");
    expect(notFound).toContain("Không tìm thấy repository");

    expect(formatRepoLinkError(403, { message: "Forbidden" })).toContain("không có quyền");
  });
});
