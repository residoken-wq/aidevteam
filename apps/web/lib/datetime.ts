import { isValidOrgTimezone, ORG_TIMEZONE_DEFAULT } from "@aidevteam/contracts";

/**
 * Resolve an org timezone to a validated IANA timezone string, falling back to
 * `ORG_TIMEZONE_DEFAULT` ("Asia/Ho_Chi_Minh") when missing or invalid.
 */
export function resolveOrgTimezone(timezone?: string | null): string {
  if (typeof timezone === "string" && isValidOrgTimezone(timezone)) {
    return timezone;
  }
  return ORG_TIMEZONE_DEFAULT;
}

/**
 * Format an ISO timestamp in Vietnamese locale using the resolved org timezone.
 * Returns "—" for null, empty, or invalid timestamps.
 */
export function formatDateTime(
  iso: string | null | undefined,
  timezone?: string | null,
): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const tz = resolveOrgTimezone(timezone);
  return d.toLocaleString("vi-VN", { timeZone: tz });
}

/**
 * Compute a display offset label (e.g. "UTC+7", "UTC", "UTC-5") via Intl.DateTimeFormat
 * for the given IANA timezone without hardcoding offset tables.
 */
export function formatTimezoneLabel(
  timezone?: string | null,
  at: Date = new Date(),
): string {
  const tz = resolveOrgTimezone(timezone);
  const safeAt = Number.isNaN(at.getTime()) ? new Date() : at;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    timeZoneName: "shortOffset",
  }).formatToParts(safeAt);
  const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  if (raw === "GMT" || raw === "GMT+0" || raw === "GMT-0") {
    return "UTC";
  }
  return raw.replace(/^GMT/, "UTC");
}

/**
 * Format an ISO timestamp as `<UTC ISO> (<local vi-VN> <UTC±offset>)` in the org timezone.
 * Returns "—" for null, empty, or invalid timestamps.
 */
export function formatUtcAndTimezone(
  iso: string | null | undefined,
  timezone?: string | null,
): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const tz = resolveOrgTimezone(timezone);
  const local = d.toLocaleString("vi-VN", { timeZone: tz });
  const label = formatTimezoneLabel(tz, d);
  return `${d.toISOString()} (${local} ${label})`;
}
