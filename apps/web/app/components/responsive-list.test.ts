import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ApprovalQueuesResponse, ReleaseCalendarResponse, SupportProduct } from "@aidevteam/contracts";
import { RELEASE_CALENDAR_DISPLAY_NOTE, RELEASE_CALENDAR_TIMEZONE } from "@aidevteam/contracts";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalQueuesSections } from "../approvals/approval-queues";
import { ReleaseCalendarView } from "../releases/calendar/calendar-view";
import { SupportListView } from "../support/support-views";
import { FilterToolbar } from "./filter-toolbar";
import { TableWrap } from "./ui";

function extractAttrValues(html: string, attr: string): string[] {
  const regex = new RegExp(`${attr}="([^"]+)"`, "g");
  const values: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    if (match[1] !== undefined) values.push(match[1]);
  }
  return values;
}

function findDuplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const v of values) {
    if (seen.has(v)) dups.add(v);
    seen.add(v);
  }
  return [...dups];
}

describe("TableWrap responsive (UX-03B)", () => {
  it("renders single responsive table wrapper without mobile-card-list or table-desktop-only", () => {
    const html = renderToStaticMarkup(
      React.createElement(TableWrap, {
        label: "Danh sách dự án",
        responsive: true,
        children: React.createElement(
          "table",
          null,
          React.createElement(
            "thead",
            null,
            React.createElement("tr", null, React.createElement("th", null, "Mã")),
          ),
          React.createElement(
            "tbody",
            null,
            React.createElement(
              "tr",
              { "data-testid": "project-alpha" },
              React.createElement("td", { "data-label": "Mã" }, "alpha"),
            ),
          ),
        ),
      }),
    );

    expect(html).toContain('class="table-wrap table-wrap-responsive"');
    expect(html).toContain('data-label="Mã"');
    expect(html).not.toContain("table-desktop-only");
    expect(html).not.toContain("mobile-card-list");
    expect(findDuplicates(extractAttrValues(html, "data-testid"))).toEqual([]);
  });
});

describe("FilterToolbar (UX-03)", () => {
  it("renders toggle button with active count badge and panel", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        FilterToolbar,
        {
          label: "Bộ lọc",
          activeCount: 2,
          testId: "runs-filter",
        },
        React.createElement("form", { method: "get" }, "Form fields"),
      ),
    );

    expect(html).toContain('data-testid="runs-filter"');
    expect(html).toContain('data-testid="runs-filter-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Bộ lọc");
    expect(html).toContain(">2<");
    expect(html).toContain("Form fields");
  });
});

describe("No duplicate data-testid or href in list views (UX-03B)", () => {
  it("ApprovalQueuesSections has zero duplicate data-testid and zero duplicate PR links", () => {
    const digest = `sha256:${"a".repeat(64)}`;
    const queues: ApprovalQueuesResponse = {
      display_only: true,
      note: "Chỉ để xem.",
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
      trains: [
        {
          project_slug: "proj-a",
          train_date: "2026-12-06",
          train_window: "14:00",
          state: "manifest_attached",
          manifest_digest: digest,
          manifest_pr_url: "https://github.com/owner/repo/pull/1",
        },
      ],
      hotfixes: [
        {
          project_slug: "proj-a",
          incident_id: "INC-20261206-001",
          severity: "SEV1",
          state: "HOTFIX_BRANCH",
          manifest_digest: digest,
          manifest_pr_url: "https://github.com/owner/repo/pull/2",
          opened_at: "2026-12-06T06:00:00.000Z",
          latest_event: { to_state: "HOTFIX_BRANCH", recorded_at: "2026-12-06T06:05:00.000Z" },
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
          expires_at: "2026-12-07T07:00:00.000Z",
          reasons: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(ApprovalQueuesSections, { queues, nowMs: Date.parse("2026-12-06T07:00:00.000Z") }),
    );

    expect(findDuplicates(extractAttrValues(html, "data-testid"))).toEqual([]);
    expect(findDuplicates(extractAttrValues(html, "href"))).toEqual([]);
    expect(html).not.toContain("mobile-card-list");
    expect(html).not.toContain("table-desktop-only");
    expect(html.match(/INC-20261206-001/g)?.length).toBe(1);
  });

  it("ReleaseCalendarView has zero duplicate data-testid", () => {
    const data: ReleaseCalendarResponse = {
      month: "2026-12",
      timezone: RELEASE_CALENDAR_TIMEZONE,
      project: null,
      range_utc: { from: "2026-11-30T17:00:00.000Z", to: "2026-12-31T17:00:00.000Z" },
      note: RELEASE_CALENDAR_DISPLAY_NOTE,
      days: [
        {
          date: "2026-12-01",
          trains: [
            {
              project_slug: "proj-a",
              train_date: "2026-12-01",
              train_window: "14:00",
              state: "manifest_attached",
              manifest_digest: `sha256:${"a".repeat(64)}`,
            },
          ],
          manifests: [],
          approvals: [],
          hotfixes: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(ReleaseCalendarView, {
        data,
        month: "2026-12",
        currentMonth: "2026-12",
        selectedProject: "",
        projects: [],
        orgSlug: "org-test-a",
      }),
    );

    expect(findDuplicates(extractAttrValues(html, "data-testid"))).toEqual([]);
    expect(html).not.toContain("mobile-card-list");
  });

  it("SupportListView has zero duplicate data-testid", () => {
    const product: SupportProduct = {
      id: "11111111-1111-4111-8111-111111111111",
      project_slug: "demo-project",
      product_slug: "demo-erp",
      display_name: "Demo ERP",
      status: "active",
      created_at: "2026-12-07T01:00:00.000Z",
      updated_at: "2026-12-07T02:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      React.createElement(SupportListView, {
        orgSlug: "org-test-a",
        canRead: true,
        items: [{ product, environmentCount: 2 }],
        showArchived: false,
      }),
    );

    expect(findDuplicates(extractAttrValues(html, "data-testid"))).toEqual([]);
    expect(html).not.toContain("mobile-card-list");
  });

  it("all 13 list pages/views do not use MobileCardList or desktopOnly", () => {
    const files = [
      "app/agents/page.tsx",
      "app/approvals/approval-queues.tsx",
      "app/members/page.tsx",
      "app/projects/(list)/page.tsx",
      "app/projects/[slug]/members/page.tsx",
      "app/provider-accounts/page.tsx",
      "app/releases/calendar/calendar-view.tsx",
      "app/runs/runs-list.tsx",
      "app/support/[slug]/kb/kb-views.tsx",
      "app/support/[slug]/tickets/tickets-views.tsx",
      "app/support/support-views.tsx",
      "app/tasks/page.tsx",
      "app/workers/page.tsx",
    ];
    for (const rel of files) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src, `${rel} must not use MobileCardList`).not.toContain("MobileCardList");
      expect(src, `${rel} must not use desktopOnly`).not.toContain("desktopOnly");
      expect(src, `${rel} must use responsive TableWrap`).toContain("responsive");
    }
  });
});
