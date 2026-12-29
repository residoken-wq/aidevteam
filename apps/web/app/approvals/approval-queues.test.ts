import type { ApprovalQueuesResponse } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalQueuesSections, safeGithubHttpsUrl } from "./approval-queues";

const nowMs = Date.parse("2026-12-06T07:00:00.000Z");

const emptyQueues: ApprovalQueuesResponse = {
  display_only: true,
  note: "Chỉ để xem. Deploy vẫn phải qua gate lúc deploy (admin release gate).",
  train_window: {
    available: true,
    train_date: "2026-12-06",
    timezone: "Asia/Ho_Chi_Minh",
    execution_time_local: "14:00",
    cutoff_at: "2026-12-06T07:00:00.000Z",
    is_before_cutoff: false,
    reason: null,
  },
  project_train_overrides: [],
  trains: [],
  hotfixes: [],
  approval_windows: [],
};

describe("ApprovalQueuesSections (P6-06b)", () => {
  it("renders all 3 sections with Vietnamese empty states, disclaimer, zero buttons/forms", () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalQueuesSections, { queues: emptyQueues, nowMs }),
    );
    expect(html).toContain("Release train");
    expect(html).toContain("Chưa có train nào trong 14 ngày");
    expect(html).toContain("Hotfix đang mở");
    expect(html).toContain("Không có hotfix nào đang mở");
    expect(html).toContain("Hạn hiệu lực approval");
    expect(html).toContain("Chỉ để xem. Deploy vẫn phải qua gate lúc deploy.");
    expect(html).not.toContain("Giới hạn release train theo project");
    expect(html).not.toContain('data-testid="project-train-overrides-section"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<form");
  });

  it("renders project_train_overrides block with Vietnamese state labels and zero buttons", () => {
    const queues: ApprovalQueuesResponse = {
      ...emptyQueues,
      project_train_overrides: [
        {
          project_slug: "proj-active",
          max_batches_per_project_per_day: 1,
          windows: ["09:00"],
          expires_on: "2027-01-15",
          state: "active",
        },
        {
          project_slug: "proj-expired",
          max_batches_per_project_per_day: 1,
          windows: ["17:00"],
          expires_on: "2026-12-20",
          state: "expired",
        },
        {
          project_slug: "proj-frozen",
          max_batches_per_project_per_day: 0,
          windows: [],
          expires_on: "2027-01-20",
          state: "frozen",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ApprovalQueuesSections, { queues, nowMs }),
    );
    expect(html).toContain("Giới hạn release train theo project");
    expect(html).toContain('data-testid="project-train-overrides-section"');
    expect(html).toContain("proj-active");
    expect(html).toContain("đang áp dụng");
    expect(html).toContain("proj-expired");
    expect(html).toContain("hết hạn – đang chặn");
    expect(html).toContain("proj-frozen");
    expect(html).toContain("tạm khoá");
    expect(html).toContain("09:00");
    expect(html).toContain("2027-01-15");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<form");
  });

  it("renders train, open hotfix, active countdown (UTC + VN), expired label, and escapes HTML", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const queues: ApprovalQueuesResponse = {
      ...emptyQueues,
      trains: [
        {
          project_slug: "proj-a<script>alert(1)</script>",
          train_date: "2026-12-06",
          train_window: "14:00",
          state: "manifest_attached",
          manifest_digest: digest,
          manifest_pr_url: `https://github.com/owner/repo/pulls?q=${encodeURIComponent(digest)}`,
        },
      ],
      hotfixes: [
        {
          project_slug: "proj-a",
          incident_id: "INC-20261206-001",
          severity: "SEV1",
          state: "HOTFIX_BRANCH",
          manifest_digest: null,
          manifest_pr_url: null,
          opened_at: "2026-12-06T06:00:00.000Z",
          latest_event: {
            to_state: "HOTFIX_BRANCH",
            recorded_at: "2026-12-06T06:05:00.000Z",
          },
          has_justification: true,
          has_evidence: false,
        },
      ],
      approval_windows: [
        {
          manifest_id: "a0000000-0000-4000-8000-000000000001",
          project_slug: "proj-a",
          release_version: "0.2.0",
          kind: "release_train",
          digest,
          target_sha: "a".repeat(40),
          environment: "production",
          eligible: true,
          expires_at: "2026-12-06T08:30:15.000Z",
          reasons: [],
        },
        {
          manifest_id: "a0000000-0000-4000-8000-000000000002",
          project_slug: "proj-a",
          release_version: "0.1.9",
          kind: "release_train",
          digest: `sha256:${"b".repeat(64)}`,
          target_sha: "b".repeat(40),
          environment: "uat",
          eligible: false,
          expires_at: null,
          reasons: ["approval_expired"],
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ApprovalQueuesSections, { queues, nowMs }),
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("14:00");
    expect(html).toContain("INC-20261206-001");
    expect(html).toContain("HOTFIX_BRANCH (2026-12-06T06:05:00.000Z)");
    expect(html).toContain("Còn 1g 30p 15s");
    expect(html).toContain("2026-12-06 08:30:15 UTC");
    expect(html).toContain("2026-12-06 15:30:15 (UTC+7)");
    expect(html).toContain("Hết hạn");
    expect(html).toContain('href="https://github.com/owner/repo/pulls?q=');
    expect(html).toMatch(new RegExp(`<code[^>]*data-capture-mask=""[^>]*>${digest}</code>`));
  });

  it("rejects non-github.com external URLs", () => {
    expect(safeGithubHttpsUrl("https://github.com/owner/repo/pulls?q=1")).toBe(
      "https://github.com/owner/repo/pulls?q=1",
    );
    expect(safeGithubHttpsUrl("http://github.com/owner/repo")).toBeNull();
    expect(safeGithubHttpsUrl("https://evil.com/github.com")).toBeNull();
    expect(safeGithubHttpsUrl("javascript:alert(1)")).toBeNull();
  });
});
