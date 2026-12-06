import type { ReleasePolicyV1_0_2 } from "./release-policy";

export const RELEASE_TRAIN_STATES = ["open", "manifest_attached", "cancelled"] as const;
export type ReleaseTrainState = (typeof RELEASE_TRAIN_STATES)[number];

export const RELEASE_TRAIN_PLAN_FAILURE_REASONS = [
  "train_disabled",
  "train_execution_time_unset",
  "train_config_invalid",
] as const;
export type ReleaseTrainPlanFailureReason = (typeof RELEASE_TRAIN_PLAN_FAILURE_REASONS)[number];

export interface PlanReleaseTrainInput {
  policy: ReleasePolicyV1_0_2;
  now?: Date;
  timezone?: string;
}

export type PlanReleaseTrainResult =
  | {
      readonly ok: true;
      readonly trainDate: string;
      readonly timezone: string;
      readonly executionTimeLocal: string;
      readonly cutoffAt: Date;
      readonly isBeforeCutoff: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: ReleaseTrainPlanFailureReason;
    };

const LOCAL_TIME_HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  yearStr: string;
  monthStr: string;
  dayStr: string;
}

function getZonedDateTimeParts(dtf: Intl.DateTimeFormat, date: Date): ZonedDateTimeParts {
  const parts = dtf.formatToParts(date);
  let yearStr = "";
  let monthStr = "";
  let dayStr = "";
  let hourStr = "";
  let minuteStr = "";
  let secondStr = "";

  for (const part of parts) {
    if (part.type === "year") yearStr = part.value;
    else if (part.type === "month") monthStr = part.value;
    else if (part.type === "day") dayStr = part.value;
    else if (part.type === "hour") hourStr = part.value;
    else if (part.type === "minute") minuteStr = part.value;
    else if (part.type === "second") secondStr = part.value;
  }

  return {
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    hour: Number(hourStr),
    minute: Number(minuteStr),
    second: Number(secondStr),
    yearStr,
    monthStr,
    dayStr,
  };
}

function resolveLocalWallClockToUtc(
  dtf: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const targetLocalAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let candidateMs = targetLocalAsUtcMs;

  for (let i = 0; i < 4; i++) {
    const p = getZonedDateTimeParts(dtf, new Date(candidateMs));
    const actualLocalAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diffMs = actualLocalAsUtcMs - targetLocalAsUtcMs;
    if (diffMs === 0) break;
    candidateMs -= diffMs;
  }

  return new Date(candidateMs);
}

/**
 * Pure planner for daily release train date and cutoff time (P6-03).
 * Uses `Intl.DateTimeFormat` with the policy's configured timezone and fails closed when disabled or unset.
 */
export function planReleaseTrain(input: PlanReleaseTrainInput): PlanReleaseTrainResult {
  const { policy } = input;
  if (policy.release_train.enabled !== true) {
    return { ok: false, reason: "train_disabled" };
  }

  const executionTimeLocal = policy.release_train.execution_time_local;
  if (executionTimeLocal === null) {
    return { ok: false, reason: "train_execution_time_unset" };
  }

  const timeMatch = LOCAL_TIME_HH_MM_RE.exec(executionTimeLocal);
  if (!timeMatch) {
    return { ok: false, reason: "train_config_invalid" };
  }

  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return { ok: false, reason: "train_config_invalid" };
  }

  const timezone = input.timezone ?? policy.timezone;
  if (typeof timezone !== "string" || timezone.trim().length === 0) {
    return { ok: false, reason: "train_config_invalid" };
  }

  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return { ok: false, reason: "train_config_invalid" };
  }

  const nowParts = getZonedDateTimeParts(dtf, now);
  const trainDate = `${nowParts.yearStr}-${nowParts.monthStr}-${nowParts.dayStr}`;
  const cutoffHour = Number(timeMatch[1]);
  const cutoffMinute = Number(timeMatch[2]);
  const cutoffAt = resolveLocalWallClockToUtc(
    dtf,
    nowParts.year,
    nowParts.month,
    nowParts.day,
    cutoffHour,
    cutoffMinute,
  );

  return {
    ok: true,
    trainDate,
    timezone,
    executionTimeLocal,
    cutoffAt,
    isBeforeCutoff: now.getTime() < cutoffAt.getTime(),
  };
}
