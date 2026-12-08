import {
  RELEASE_CALENDAR_DISPLAY_NOTE,
  RELEASE_CALENDAR_TIMEZONE,
  type ReleaseCalendarResponse,
} from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReleaseCalendarView } from "./calendar-view";

const sampleCalendar: ReleaseCalendarResponse = {
  month: "2026-12",
  timezone: RELEASE_CALENDAR_TIMEZONE,
  project: null,
  range_utc: {
    from: "2026-11-30T17:00:00.000Z",
    to: "2026-12-31T17:00:00.000Z",
  },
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
      manifests: [
        {
          project_slug: "proj-a",
          digest: `sha256:${"a".repeat(64)}`,
          release_version: "1.0.0",
          kind: "release_train",
          created_at: "2026-11-30T17:30:00.000Z",
        },
      ],
      approvals: [
        {
          project_slug: "proj-a",
          environment: "production",
          decision: "approved",
          release_manifest_digest: `sha256:${"a".repeat(64)}`,
          decided_at: "2026-12-01T02:00:00.000Z",
          approver_github_user_id: 900000001,
        },
      ],
      hotfixes: [
        {
          project_slug: "proj-a",
          incident_id: "INC-20261201-001",
          severity: "SEV1",
          state: "INCIDENT_CONFIRMED",
          created_at: "2026-12-01T03:00:00.000Z",
        },
      ],
    },
  ],
};

describe("ReleaseCalendarView (P7-05)", () => {
  it("renders O-07 display-only note, month navigation links, event links, and zero POST forms", () => {
    const html = renderToStaticMarkup(
      createElement(ReleaseCalendarView, {
        data: sampleCalendar,
        month: "2026-12",
        currentMonth: "2026-12",
        selectedProject: "",
        projects: [],
        orgSlug: "org-test-a",
      }),
    );

    expect(html).toContain("Chỉ hiển thị. Duyệt qua comment /approve-* trên PR (O-07).");
    expect(html).toContain('href="/releases/calendar?month=2026-11"');
    expect(html).toContain('href="/approvals"');
    expect(html).toContain('href="/projects/proj-a/tasks"');
    expect(html).toContain("INC-20261201-001");
    expect(html).not.toMatch(/<form[^>]*method="post"/i);
    expect(html).not.toContain("/approve-production");
  });

  it("still renders O-07 note when caller lacks permission", () => {
    const html = renderToStaticMarkup(
      createElement(ReleaseCalendarView, {
        data: null,
        month: "2026-12",
        currentMonth: "2026-12",
        selectedProject: "",
        projects: [],
        orgSlug: "org-test-a",
      }),
    );

    expect(html).toContain("Chỉ hiển thị. Duyệt qua comment /approve-* trên PR (O-07).");
    expect(html).not.toMatch(/<form[^>]*method="post"/i);
  });
});
