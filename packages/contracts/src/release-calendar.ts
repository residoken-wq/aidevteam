import { z } from "zod";
import { APPROVAL_DECISIONS, APPROVAL_ENVIRONMENTS } from "./approval";
import { HOTFIX_STATES } from "./hotfix";
import { OrgTimezoneSchema } from "./org";
import { ProjectSlugSchema } from "./project";
import { RELEASE_TRAIN_STATES } from "./release-train";
import {
  getCurrentHoChiMinhMonth,
  getCurrentMonthInTimezone,
  resolveUsageMonth,
  shiftUsageMonth,
  toDateStringInTimezone,
  toHoChiMinhDateString,
  USAGE_MONTH_WINDOW,
  USAGE_TIMEZONE,
} from "./usage-analytics";

export const RELEASE_CALENDAR_TIMEZONE = USAGE_TIMEZONE;
export const RELEASE_CALENDAR_MONTH_WINDOW = USAGE_MONTH_WINDOW;
export const RELEASE_CALENDAR_DISPLAY_NOTE =
  "Chỉ hiển thị. Duyệt qua comment /approve-* trên PR (O-07)." as const;

const MONTH_REGEX = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const ReleaseCalendarMonthSchema = z
  .string()
  .regex(MONTH_REGEX, "month must match YYYY-MM");

export const ReleaseCalendarQuerySchema = z
  .object({
    month: ReleaseCalendarMonthSchema.optional(),
    project: ProjectSlugSchema.optional(),
  })
  .strict();

export type ReleaseCalendarQuery = z.infer<typeof ReleaseCalendarQuerySchema>;

export const ReleaseCalendarTrainSchema = z
  .object({
    project_slug: z.string(),
    train_date: z.string().regex(DATE_REGEX, "train_date must match YYYY-MM-DD"),
    train_window: z.string(),
    state: z.enum(RELEASE_TRAIN_STATES),
    manifest_digest: z.string().nullable(),
  })
  .strict();

export type ReleaseCalendarTrain = z.infer<typeof ReleaseCalendarTrainSchema>;

export const ReleaseCalendarManifestSchema = z
  .object({
    project_slug: z.string(),
    digest: z.string(),
    release_version: z.string(),
    kind: z.enum(["release_train", "emergency_hotfix"]),
    created_at: z.string(),
  })
  .strict();

export type ReleaseCalendarManifest = z.infer<typeof ReleaseCalendarManifestSchema>;

export const ReleaseCalendarApprovalSchema = z
  .object({
    project_slug: z.string(),
    environment: z.enum(APPROVAL_ENVIRONMENTS),
    decision: z.enum(APPROVAL_DECISIONS),
    release_manifest_digest: z.string(),
    decided_at: z.string(),
    approver_github_user_id: z.number().int().positive(),
  })
  .strict();

export type ReleaseCalendarApproval = z.infer<typeof ReleaseCalendarApprovalSchema>;

export const ReleaseCalendarHotfixSchema = z
  .object({
    project_slug: z.string(),
    incident_id: z.string(),
    severity: z.enum(["SEV1", "SEV2"]),
    state: z.enum(HOTFIX_STATES),
    created_at: z.string(),
  })
  .strict();

export type ReleaseCalendarHotfix = z.infer<typeof ReleaseCalendarHotfixSchema>;

export const ReleaseCalendarDaySchema = z
  .object({
    date: z.string().regex(DATE_REGEX, "date must match YYYY-MM-DD"),
    trains: z.array(ReleaseCalendarTrainSchema),
    manifests: z.array(ReleaseCalendarManifestSchema),
    approvals: z.array(ReleaseCalendarApprovalSchema),
    hotfixes: z.array(ReleaseCalendarHotfixSchema),
  })
  .strict();

export type ReleaseCalendarDay = z.infer<typeof ReleaseCalendarDaySchema>;

export const ReleaseCalendarRangeUtcSchema = z
  .object({
    from: z.string(),
    to: z.string(),
  })
  .strict();

export const ReleaseCalendarResponseSchema = z
  .object({
    month: ReleaseCalendarMonthSchema,
    timezone: OrgTimezoneSchema,
    project: z.string().nullable(),
    range_utc: ReleaseCalendarRangeUtcSchema,
    note: z.literal(RELEASE_CALENDAR_DISPLAY_NOTE),
    days: z.array(ReleaseCalendarDaySchema),
  })
  .strict();

export type ReleaseCalendarResponse = z.infer<typeof ReleaseCalendarResponseSchema>;

export {
  getCurrentHoChiMinhMonth,
  getCurrentMonthInTimezone,
  shiftUsageMonth as shiftReleaseCalendarMonth,
  toDateStringInTimezone,
  toHoChiMinhDateString as toVietnamDateString,
};

export function resolveReleaseCalendarMonth(
  month: string | undefined,
  now: Date = new Date(),
  timeZone: string = RELEASE_CALENDAR_TIMEZONE,
) {
  return resolveUsageMonth(month, now, timeZone);
}

export interface ReleaseCalendarRawTrain {
  project_slug: string;
  train_date: string;
  train_window: string;
  state: (typeof RELEASE_TRAIN_STATES)[number];
  manifest_digest: string | null;
}

export interface ReleaseCalendarRawManifest {
  project_slug: string;
  digest: string;
  release_version: string;
  kind: "release_train" | "emergency_hotfix";
  created_at: Date | string;
}

export interface ReleaseCalendarRawApproval {
  project_slug: string;
  environment: (typeof APPROVAL_ENVIRONMENTS)[number];
  decision: (typeof APPROVAL_DECISIONS)[number];
  release_manifest_digest: string;
  decided_at: Date | string;
  approver_github_user_id: number | string;
}

export interface ReleaseCalendarRawHotfix {
  project_slug: string;
  incident_id: string;
  severity: "SEV1" | "SEV2";
  state: (typeof HOTFIX_STATES)[number];
  created_at: Date | string;
}

function toIsoString(input: Date | string): string {
  return input instanceof Date ? input.toISOString() : new Date(input).toISOString();
}

function getOrCreateDay(
  dayMap: Map<string, ReleaseCalendarDay>,
  date: string,
): ReleaseCalendarDay {
  let day = dayMap.get(date);
  if (!day) {
    day = { date, trains: [], manifests: [], approvals: [], hotfixes: [] };
    dayMap.set(date, day);
  }
  return day;
}

/**
 * Pure aggregator: buckets trains, manifests, approvals, and hotfixes into Asia/Ho_Chi_Minh dates
 * for the requested YYYY-MM month, returning only days that have at least one event.
 */
export function buildReleaseCalendarResponse(params: {
  month: string;
  timezone?: string;
  project: string | null;
  rangeUtc: { from: string; to: string };
  trains: readonly ReleaseCalendarRawTrain[];
  manifests: readonly ReleaseCalendarRawManifest[];
  approvals: readonly ReleaseCalendarRawApproval[];
  hotfixes: readonly ReleaseCalendarRawHotfix[];
}): ReleaseCalendarResponse {
  const timezone = params.timezone ?? RELEASE_CALENDAR_TIMEZONE;
  const monthPrefix = `${params.month}-`;
  const dayMap = new Map<string, ReleaseCalendarDay>();

  for (const train of params.trains) {
    if (!train.train_date.startsWith(monthPrefix)) continue;
    getOrCreateDay(dayMap, train.train_date).trains.push({
      project_slug: train.project_slug,
      train_date: train.train_date,
      train_window: train.train_window,
      state: train.state,
      manifest_digest: train.manifest_digest,
    });
  }

  for (const manifest of params.manifests) {
    const createdAtIso = toIsoString(manifest.created_at);
    const localDate = toDateStringInTimezone(createdAtIso, timezone);
    if (!localDate.startsWith(monthPrefix)) continue;
    getOrCreateDay(dayMap, localDate).manifests.push({
      project_slug: manifest.project_slug,
      digest: manifest.digest,
      release_version: manifest.release_version,
      kind: manifest.kind,
      created_at: createdAtIso,
    });
  }

  for (const approval of params.approvals) {
    const decidedAtIso = toIsoString(approval.decided_at);
    const localDate = toDateStringInTimezone(decidedAtIso, timezone);
    if (!localDate.startsWith(monthPrefix)) continue;
    getOrCreateDay(dayMap, localDate).approvals.push({
      project_slug: approval.project_slug,
      environment: approval.environment,
      decision: approval.decision,
      release_manifest_digest: approval.release_manifest_digest,
      decided_at: decidedAtIso,
      approver_github_user_id: Number(approval.approver_github_user_id),
    });
  }

  for (const hotfix of params.hotfixes) {
    const createdAtIso = toIsoString(hotfix.created_at);
    const localDate = toDateStringInTimezone(createdAtIso, timezone);
    if (!localDate.startsWith(monthPrefix)) continue;
    getOrCreateDay(dayMap, localDate).hotfixes.push({
      project_slug: hotfix.project_slug,
      incident_id: hotfix.incident_id,
      severity: hotfix.severity,
      state: hotfix.state,
      created_at: createdAtIso,
    });
  }

  const days = [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  return ReleaseCalendarResponseSchema.parse({
    month: params.month,
    timezone,
    project: params.project,
    range_utc: params.rangeUtc,
    note: RELEASE_CALENDAR_DISPLAY_NOTE,
    days,
  });
}

export interface CalendarGridCell {
  date: string | null;
  dayOfMonth: number | null;
}

/**
 * Pure helper to build a Monday-first 7-column calendar grid for YYYY-MM.
 */
export function buildCalendarMonthGrid(month: string): CalendarGridCell[][] {
  const match = MONTH_REGEX.exec(month);
  if (!match) {
    throw new Error(`Invalid month: ${month}`);
  }
  const year = Number(match[1]);
  const monthNum = Number(match[2]);
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const firstDayUtc = new Date(Date.UTC(year, monthNum - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  const leadingBlanks = (firstDayUtc + 6) % 7; // Monday=0 .. Sunday=6

  const cells: CalendarGridCell[] = [];
  for (let i = 0; i < leadingBlanks; i++) {
    cells.push({ date: null, dayOfMonth: null });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      date: `${month}-${String(d).padStart(2, "0")}`,
      dayOfMonth: d,
    });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: null, dayOfMonth: null });
  }

  const weeks: CalendarGridCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return weeks;
}
