import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatTimezoneLabel,
  formatUtcAndTimezone,
  resolveOrgTimezone,
} from "./datetime";

describe("web datetime helpers (MO-09B)", () => {
  it("resolves valid org timezones and falls back to Asia/Ho_Chi_Minh on missing/invalid input", () => {
    expect(resolveOrgTimezone("UTC")).toBe("UTC");
    expect(resolveOrgTimezone("Asia/Tokyo")).toBe("Asia/Tokyo");
    expect(resolveOrgTimezone("America/New_York")).toBe("America/New_York");

    expect(resolveOrgTimezone(undefined)).toBe("Asia/Ho_Chi_Minh");
    expect(resolveOrgTimezone(null)).toBe("Asia/Ho_Chi_Minh");
    expect(resolveOrgTimezone("")).toBe("Asia/Ho_Chi_Minh");
    expect(resolveOrgTimezone("Invalid/Timezone")).toBe("Asia/Ho_Chi_Minh");
    expect(resolveOrgTimezone("../etc/passwd")).toBe("Asia/Ho_Chi_Minh");
    expect(resolveOrgTimezone("Asia/Ho_Chi_Minh".repeat(10))).toBe("Asia/Ho_Chi_Minh");
  });

  it("formats timestamps across midnight boundaries in two different timezones", () => {
    // 2026-11-30T17:30:00.000Z is 2026-12-01 00:30:00 in Asia/Ho_Chi_Minh (Dec 1),
    // but still 2026-11-30 17:30:00 in UTC (Nov 30).
    const iso = "2026-11-30T17:30:00.000Z";
    const expectedVn = new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
    const expectedUtc = new Date(iso).toLocaleString("vi-VN", { timeZone: "UTC" });

    expect(formatDateTime(iso, "Asia/Ho_Chi_Minh")).toBe(expectedVn);
    expect(formatDateTime(iso, "UTC")).toBe(expectedUtc);
    expect(formatDateTime(iso, "Asia/Ho_Chi_Minh")).not.toBe(formatDateTime(iso, "UTC"));
    expect(expectedVn).toContain("1/12/2026");
    expect(expectedUtc).toContain("30/11/2026");
  });

  it("falls back to Asia/Ho_Chi_Minh when timezone is invalid or missing, and returns '—' on bad iso", () => {
    const iso = "2026-11-30T17:30:00.000Z";
    expect(formatDateTime(iso, "Not/A_Zone")).toBe(formatDateTime(iso, "Asia/Ho_Chi_Minh"));
    expect(formatDateTime(iso, undefined)).toBe(formatDateTime(iso, "Asia/Ho_Chi_Minh"));
    expect(formatDateTime(null, "UTC")).toBe("—");
    expect(formatDateTime(undefined, "UTC")).toBe("—");
    expect(formatDateTime("not-a-date", "UTC")).toBe("—");
  });

  it("computes timezone offset labels via Intl without hardcoding", () => {
    const winter = new Date("2026-12-06T12:00:00.000Z");
    const summer = new Date("2026-07-06T12:00:00.000Z");

    expect(formatTimezoneLabel("Asia/Ho_Chi_Minh", winter)).toBe("UTC+7");
    expect(formatTimezoneLabel("UTC", winter)).toBe("UTC");
    expect(formatTimezoneLabel("Asia/Tokyo", winter)).toBe("UTC+9");
    expect(formatTimezoneLabel("Asia/Kolkata", winter)).toBe("UTC+5:30");
    expect(formatTimezoneLabel("America/New_York", winter)).toBe("UTC-5");
    expect(formatTimezoneLabel("America/New_York", summer)).toBe("UTC-4");
    expect(formatTimezoneLabel("Invalid/Zone", winter)).toBe("UTC+7");
  });

  it("formats combined UTC + org local timestamp string", () => {
    const iso = "2026-11-30T17:30:00.000Z";
    const vn = formatUtcAndTimezone(iso, "Asia/Ho_Chi_Minh");
    const utc = formatUtcAndTimezone(iso, "UTC");

    expect(vn).toContain("2026-11-30T17:30:00.000Z");
    expect(vn).toContain("1/12/2026");
    expect(vn).toContain("UTC+7)");
    expect(utc).toContain("2026-11-30T17:30:00.000Z");
    expect(utc).toContain("30/11/2026");
    expect(utc).toContain("UTC)");
    expect(formatUtcAndTimezone(null, "UTC")).toBe("—");
  });
});
