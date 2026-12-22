import type { RunAlertRule } from "@aidevteam/contracts";

export const NOTIFICATION_TIMEZONE = "Asia/Ho_Chi_Minh" as const;

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

export interface LocalDateAndMinutes {
  date: string;
  minutesOfDay: number;
}

/**
 * Convert an instant to YYYY-MM-DD and minutes-since-midnight in the given IANA timezone.
 */
export function getLocalDateAndMinutes(
  instant: Date,
  timeZone: string = NOTIFICATION_TIMEZONE,
): LocalDateAndMinutes {
  const parts = getFormatter(timeZone).formatToParts(instant);
  const byType = new Map<string, string>();
  for (const part of parts) {
    byType.set(part.type, part.value);
  }
  const year = byType.get("year");
  const month = byType.get("month");
  const day = byType.get("day");
  const hour = byType.get("hour");
  const minute = byType.get("minute");
  if (!year || !month || !day || !hour || !minute) {
    throw new Error(`failed to format ${timeZone} date parts`);
  }
  return {
    date: `${year}-${month}-${day}`,
    minutesOfDay: Number(hour) * 60 + Number(minute),
  };
}

/**
 * Parse an HH:MM string (00:00..23:59) into minutes since midnight.
 */
export function parseDigestTimeMinutes(hhmm: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) {
    throw new Error("NOTIFICATION_DIGEST_TIME_LOCAL must be in HH:MM format (00:00-23:59)");
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Return true if a daily digest is configured and the local clock in the given timezone
 * has reached or passed the configured HH:MM for the current local date.
 */
export function shouldTriggerDailyDigest(
  instant: Date,
  digestTimeLocal: string | null,
  timeZone: string = NOTIFICATION_TIMEZONE,
): boolean {
  if (digestTimeLocal === null) {
    return false;
  }
  const targetMinutes = parseDigestTimeMinutes(digestTimeLocal);
  const { minutesOfDay } = getLocalDateAndMinutes(instant, timeZone);
  return minutesOfDay >= targetMinutes;
}

export function buildRunAlertDedupeKey(
  orgId: string,
  rule: RunAlertRule,
  instant: Date,
  timeZone: string = NOTIFICATION_TIMEZONE,
): string {
  const { date } = getLocalDateAndMinutes(instant, timeZone);
  return `run_alert:${orgId}:${rule}:${date}`;
}

export function buildDailyDigestDedupeKey(
  orgId: string,
  instant: Date,
  timeZone: string = NOTIFICATION_TIMEZONE,
): string {
  const { date } = getLocalDateAndMinutes(instant, timeZone);
  return `digest:${orgId}:${date}`;
}
