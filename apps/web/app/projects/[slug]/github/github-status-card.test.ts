import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { GithubConnectionStatusCard, formatVietnamRelativeTime } from "./github-status-card";
import { ProjectGithubRepoManager, fetchGithubStatus } from "./repo-link-controls";

describe("GithubConnectionStatusCard & formatVietnamRelativeTime (UXR-19)", () => {
  it("does not import server-api, use dangerouslySetInnerHTML, innerHTML, or inline styles", () => {
    const code = fs.readFileSync(path.resolve(__dirname, "./github-status-card.tsx"), "utf-8");
    expect(code).not.toContain("server-api");
    expect(code).not.toContain("dangerouslySetInnerHTML");
    expect(code).not.toContain(".innerHTML");
    expect(code).not.toContain("style={{");
  });

  it("formats Vietnam relative time with Asia/Ho_Chi_Minh absolute time", () => {
    const now = new Date("2026-12-19T08:05:00.000Z");
    expect(formatVietnamRelativeTime(null, now)).toBeNull();
    expect(formatVietnamRelativeTime("not-a-date", now)).toBeNull();

    const sec = formatVietnamRelativeTime("2026-12-19T08:04:30.000Z", now);
    expect(sec?.relative).toBe("vừa xong");
    expect(sec?.absolute).toContain("(UTC+7)");

    const mins = formatVietnamRelativeTime("2026-12-19T08:00:00.000Z", now);
    expect(mins?.relative).toBe("5 phút trước");
    expect(mins?.absolute).toContain("(UTC+7)");

    const hrs = formatVietnamRelativeTime("2026-12-19T05:05:00.000Z", now);
    expect(hrs?.relative).toBe("3 giờ trước");

    const days = formatVietnamRelativeTime("2026-12-17T08:05:00.000Z", now);
    expect(days?.relative).toBe("2 ngày trước");
  });

  it("renders guidance when GitHub App is not configured", () => {
    const html = renderToStaticMarkup(
      createElement(GithubConnectionStatusCard, {
        status: {
          appConfigured: false,
          webhookEnabled: false,
          syncEnabled: false,
          lastWebhookAt: null,
          lastRepoSyncAt: null,
          linkableRepoCount: 0,
          linkedRepoCount: 0,
        },
      }),
    );

    expect(html).toContain("GitHub App: Chưa cấu hình");
    expect(html).toContain("GitHub App chưa được cấu hình trên server. Liên hệ người vận hành.");
    expect(html).toContain("badge-danger");
  });

  it("renders guidance when webhook is disabled and initial sync is needed", () => {
    const html = renderToStaticMarkup(
      createElement(GithubConnectionStatusCard, {
        status: {
          appConfigured: true,
          webhookEnabled: false,
          syncEnabled: false,
          lastWebhookAt: null,
          lastRepoSyncAt: null,
          linkableRepoCount: 0,
          linkedRepoCount: 0,
        },
      }),
    );

    expect(html).toContain("GitHub App: Đã cấu hình");
    expect(html).toContain("Webhook: Đang tắt");
    expect(html).toContain("Đồng bộ nền: Đang tắt");
    expect(html).toContain(
      "Webhook đang tắt: repo mới được cấp quyền sẽ không tự hiện. Bấm Đồng bộ từ GitHub sau khi cấp quyền.",
    );
    expect(html).toContain("Chưa đồng bộ lần nào.");
    expect(html).toContain("Gợi ý: Bấm Đồng bộ từ GitHub");
  });

  it("renders healthy state with relative Vietnam timestamps and title attributes", () => {
    const now = new Date("2026-12-19T08:05:00.000Z");
    const html = renderToStaticMarkup(
      createElement(GithubConnectionStatusCard, {
        now,
        status: {
          appConfigured: true,
          webhookEnabled: true,
          syncEnabled: true,
          lastWebhookAt: "2026-12-19T08:00:00.000Z",
          lastRepoSyncAt: "2026-12-19T07:05:00.000Z",
          linkableRepoCount: 4,
          linkedRepoCount: 2,
        },
      }),
    );

    expect(html).toContain("GitHub App: Đã cấu hình");
    expect(html).toContain("Webhook: Đang bật");
    expect(html).toContain("Đồng bộ nền: Đang bật");
    expect(html).toContain("4 repo khả dụng · 2 đã gắn");
    expect(html).toContain("5 phút trước");
    expect(html).toContain("1 giờ trước");
    expect(html).toContain("(UTC+7)");
    expect(html).not.toContain("Gợi ý: Bấm Đồng bộ từ GitHub");
  });

  it("renders status card above link-repo-block in ProjectGithubRepoManager and fetches status on reload", async () => {
    const html = renderToStaticMarkup(
      createElement(ProjectGithubRepoManager, {
        slug: "proj-a",
        linkedRepos: [],
        linkableRepos: [],
        initialStatus: {
          appConfigured: true,
          webhookEnabled: false,
          syncEnabled: false,
          lastWebhookAt: null,
          lastRepoSyncAt: null,
          linkableRepoCount: 0,
          linkedRepoCount: 0,
        },
      }),
    );

    const statusIdx = html.indexOf('data-testid="github-connection-status-card"');
    const linkIdx = html.indexOf('data-testid="link-repo-block"');
    expect(statusIdx).toBeGreaterThan(-1);
    expect(linkIdx).toBeGreaterThan(statusIdx);

    const mockFetch = vi.fn(async (url: string | URL) => {
      expect(String(url)).toBe("/api/projects/proj-a/github/status");
      return new Response(
        JSON.stringify({
          appConfigured: true,
          webhookEnabled: false,
          syncEnabled: false,
          lastWebhookAt: null,
          lastRepoSyncAt: "2026-12-19T08:05:00.000Z",
          linkableRepoCount: 2,
          linkedRepoCount: 0,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const refreshed = await fetchGithubStatus("proj-a", mockFetch);
    expect(refreshed?.linkableRepoCount).toBe(2);
    expect(refreshed?.lastRepoSyncAt).toBe("2026-12-19T08:05:00.000Z");
  });

  it("formats absolute timestamp in the provided org timezone", () => {
    const now = new Date("2026-12-01T00:05:00.000Z");
    const utcFormatted = formatVietnamRelativeTime("2026-11-30T17:30:00.000Z", now, "UTC");
    expect(utcFormatted?.absolute).toContain("30/11/2026");
    expect(utcFormatted?.absolute).toContain("(UTC)");
    expect(utcFormatted?.absolute).not.toContain("(UTC+7)");

    const html = renderToStaticMarkup(
      createElement(GithubConnectionStatusCard, {
        now,
        timezone: "Asia/Tokyo",
        status: {
          appConfigured: true,
          webhookEnabled: true,
          syncEnabled: true,
          lastWebhookAt: "2026-11-30T17:30:00.000Z",
          lastRepoSyncAt: null,
          linkableRepoCount: 1,
          linkedRepoCount: 1,
        },
      }),
    );
    expect(html).toContain("(UTC+9)");
    expect(html).not.toContain("(UTC+7)");
  });
});
