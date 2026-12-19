import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  ProjectGithubRepoManager,
  SyncGithubReposButton,
  executeSyncGithubRepos,
  formatRepoLinkError,
} from "./repo-link-controls";

describe("ProjectGithubRepoManager & formatRepoLinkError (UXR-13, UXR-16)", () => {
  it("does not import server-api, use dangerouslySetInnerHTML, innerHTML, or inline styles", () => {
    const code = fs.readFileSync(path.resolve(__dirname, "./repo-link-controls.tsx"), "utf-8");
    expect(code).not.toContain("server-api");
    expect(code).not.toContain("dangerouslySetInnerHTML");
    expect(code).not.toContain(".innerHTML");
    expect(code).not.toContain("style={{");
  });

  it("renders Gắn repo select, sync button, linked repo list with Gỡ button, and disables repos linked to other projects", () => {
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
    expect(html).toContain('data-testid="sync-github-repos-btn"');
    expect(html).toContain(">Đồng bộ từ GitHub</button>");
    expect(html).toContain('data-testid="repo-9001"');
    expect(html).toContain('data-testid="unlink-repo-9001"');
    expect(html).toContain(">Gỡ</button>");
    expect(html).toContain("example-org/repo-free");
    expect(html).toContain("example-org/repo-other — đang gắn ở proj-b");
    expect(html).toContain("disabled");
    expect(html).toContain(">Gắn</button>");
  });

  it("renders GitHub App sync explanation and sync button when linkableRepos is empty", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectGithubRepoManager, {
        slug: "proj-a",
        linkedRepos: [],
        linkableRepos: [],
      }),
    );

    expect(html).toContain(
      "Chưa thấy repo nào. Kiểm tra GitHub App đã được cấp quyền vào repo trên GitHub, rồi bấm Đồng bộ từ GitHub.",
    );
    expect(html).toContain(">Đồng bộ từ GitHub</button>");
    expect(html).not.toContain("admin repo link");
  });

  it("renders disabled loading state on SyncGithubReposButton when syncing", () => {
    const idleHtml = renderToStaticMarkup(
      createElement(SyncGithubReposButton, { syncing: false, onClick: vi.fn() }),
    );
    expect(idleHtml).toContain(">Đồng bộ từ GitHub</button>");
    expect(idleHtml).not.toContain("disabled");

    const loadingHtml = renderToStaticMarkup(
      createElement(SyncGithubReposButton, { syncing: true, onClick: vi.fn() }),
    );
    expect(loadingHtml).toContain(">Đang đồng bộ…</button>");
    expect(loadingHtml).toContain("disabled");
  });

  it("executes sync POST, reloads linkable-repos on success, and formats errors", async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const okFetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method, body: init?.body ? String(init.body) : undefined });
      if (u.endsWith("/linkable-repos/sync")) {
        return new Response(JSON.stringify({ seen: 3, upserted: 3 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          repos: [{ fullName: "example-org/repo-new", private: true, linkedProjectSlug: null }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const okRes = await executeSyncGithubRepos("proj-a", okFetch);
    expect(okRes).toEqual({
      ok: true,
      seen: 3,
      upserted: 3,
      message: "Đã đồng bộ 3 repo.",
      repos: [{ fullName: "example-org/repo-new", private: true, linkedProjectSlug: null }],
    });
    expect(calls).toEqual([
      { url: "/api/projects/proj-a/github/linkable-repos/sync", method: "POST", body: "{}" },
      { url: "/api/projects/proj-a/github/linkable-repos", method: undefined, body: undefined },
    ]);

    const errCases: Array<[number, string]> = [
      [503, "github_app_not_configured"],
      [502, "github_unavailable"],
      [409, "sync_in_progress"],
      [429, "sync_cooldown"],
    ];
    for (const [status, code] of errCases) {
      const failFetch = vi.fn(async () =>
        new Response(JSON.stringify({ statusCode: status, message: code }), {
          status,
          headers: { "content-type": "application/json" },
        }),
      ) as unknown as typeof fetch;
      const errRes = await executeSyncGithubRepos("proj-a", failFetch);
      expect(errRes.ok).toBe(false);
      if (!errRes.ok) {
        expect(errRes.error).toContain(code);
      }
    }
  });

  it("formats Vietnamese error messages with original error codes for repo-link and sync errors", () => {
    const otherOrg = formatRepoLinkError(409, { message: "repo_linked_other_org" });
    expect(otherOrg).toContain("repo_linked_other_org");
    expect(otherOrg).toContain("tổ chức khác");

    const otherProj = formatRepoLinkError(409, { message: "repo_linked_other_project" });
    expect(otherProj).toContain("repo_linked_other_project");
    expect(otherProj).toContain("dự án khác");

    const notFound = formatRepoLinkError(404, { message: "repo_not_found" });
    expect(notFound).toContain("repo_not_found");
    expect(notFound).toContain("Không tìm thấy repository");

    const notConfigured = formatRepoLinkError(503, { message: "github_app_not_configured" });
    expect(notConfigured).toContain("github_app_not_configured");
    expect(notConfigured).toContain("chưa được cấu hình");

    const unavailable = formatRepoLinkError(502, { message: "github_unavailable" });
    expect(unavailable).toContain("github_unavailable");
    expect(unavailable).toContain("GitHub");

    const inProgress = formatRepoLinkError(409, { message: "sync_in_progress" });
    expect(inProgress).toContain("sync_in_progress");
    expect(inProgress).toContain("đồng bộ");

    const cooldown = formatRepoLinkError(429, { message: "sync_cooldown" });
    expect(cooldown).toContain("sync_cooldown");
    expect(cooldown).toContain("30 giây");

    expect(formatRepoLinkError(403, { message: "Forbidden" })).toContain("không có quyền");
  });
});
