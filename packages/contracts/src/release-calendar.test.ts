import { describe, expect, it } from "vitest";
import {
  buildCalendarMonthGrid,
  buildReleaseCalendarResponse,
  RELEASE_CALENDAR_DISPLAY_NOTE,
  RELEASE_CALENDAR_TIMEZONE,
  ReleaseCalendarQuerySchema,
  resolveReleaseCalendarMonth,
} from "./release-calendar";

describe("ReleaseCalendar contracts (P7-05)", () => {
  it("slices UTC timestamps into Asia/Ho_Chi_Minh dates and months (2026-11-30T17:30:00Z -> 2026-12-01)", () => {
    const manifestDigest = `sha256:${"a".repeat(64)}`;
    const response = buildReleaseCalendarResponse({
      month: "2026-12",
      project: null,
      rangeUtc: {
        from: "2026-11-30T17:00:00.000Z",
        to: "2026-12-31T17:00:00.000Z",
      },
      trains: [
        {
          project_slug: "proj-a",
          train_date: "2026-12-01",
          train_window: "14:00",
          state: "manifest_attached",
          manifest_digest: manifestDigest,
        },
        {
          project_slug: "proj-a",
          train_date: "2026-11-30",
          train_window: "14:00",
          state: "open",
          manifest_digest: null,
        },
      ],
      manifests: [
        {
          project_slug: "proj-a",
          digest: manifestDigest,
          release_version: "1.2.0",
          kind: "release_train",
          created_at: "2026-11-30T17:30:00.000Z", // 2026-12-01 00:30 UTC+7
        },
        {
          project_slug: "proj-a",
          digest: `sha256:${"b".repeat(64)}`,
          release_version: "1.1.9",
          kind: "release_train",
          created_at: "2026-11-30T16:30:00.000Z", // 2026-11-30 23:30 UTC+7 -> excluded from 2026-12
        },
      ],
      approvals: [
        {
          project_slug: "proj-a",
          environment: "production",
          decision: "approved",
          release_manifest_digest: manifestDigest,
          decided_at: "2026-11-30T17:30:00.000Z",
          approver_github_user_id: 900000001,
        },
      ],
      hotfixes: [
        {
          project_slug: "proj-a",
          incident_id: "INC-20261201-001",
          severity: "SEV1",
          state: "INCIDENT_CONFIRMED",
          created_at: "2026-11-30T17:30:00.000Z",
        },
      ],
    });

    expect(response.timezone).toBe(RELEASE_CALENDAR_TIMEZONE);
    expect(response.note).toBe(RELEASE_CALENDAR_DISPLAY_NOTE);
    expect(response.days).toHaveLength(1);
    expect(response.days[0]?.date).toBe("2026-12-01");
    expect(response.days[0]?.trains).toHaveLength(1);
    expect(response.days[0]?.manifests).toHaveLength(1);
    expect(response.days[0]?.manifests[0]?.release_version).toBe("1.2.0");
    expect(response.days[0]?.approvals).toHaveLength(1);
    expect(response.days[0]?.hotfixes).toHaveLength(1);
  });

  it("validates 24-month rolling window in Asia/Ho_Chi_Minh and strict query schema", () => {
    const now = new Date("2026-12-07T01:00:00.000Z"); // 2026-12 in VN
    expect(resolveReleaseCalendarMonth(undefined, now)).toMatchObject({
      ok: true,
      month: "2026-12",
    });
    expect(resolveReleaseCalendarMonth("2025-01", now)).toMatchObject({
      ok: true,
      month: "2025-01",
    });
    expect(resolveReleaseCalendarMonth("2024-12", now)).toMatchObject({
      ok: false,
      code: "month_out_of_range",
    });
    expect(resolveReleaseCalendarMonth("2027-01", now)).toMatchObject({
      ok: false,
      code: "month_out_of_range",
    });

    expect(ReleaseCalendarQuerySchema.safeParse({ month: "2026-12", project: "proj-a" }).success).toBe(true);
    expect(ReleaseCalendarQuerySchema.safeParse({ month: "2026-12", org_id: "x" }).success).toBe(false);
    expect(ReleaseCalendarQuerySchema.safeParse({ month: "2026-13" }).success).toBe(false);
  });

  it("builds Monday-first 7-column calendar grids", () => {
    const weeks = buildCalendarMonthGrid("2026-12");
    expect(weeks.length).toBeGreaterThanOrEqual(4);
    for (const week of weeks) {
      expect(week).toHaveLength(7);
    }
    const dates = weeks.flat().filter((c) => c.date !== null).map((c) => c.date);
    expect(dates[0]).toBe("2026-12-01");
    expect(dates[dates.length - 1]).toBe("2026-12-31");
    expect(dates).toHaveLength(31);
  });
});
