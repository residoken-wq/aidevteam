import {
  getTrainWindows,
  resolveProjectTrainConfig,
  validatePolicy104OverridesAtNow,
  type ProjectTrainOverride,
  type ReleasePolicy,
} from "./release-policy";

export const RELEASE_TRAIN_STATES = ["open", "manifest_attached", "cancelled"] as const;
export type ReleaseTrainState = (typeof RELEASE_TRAIN_STATES)[number];

export const RELEASE_TRAIN_PLAN_FAILURE_REASONS = [
  "train_disabled",
  "train_execution_time_unset",
  "train_config_invalid",
  "policy_invalid",
  "project_context_missing",
  "project_override_expired",
  "project_train_frozen",
] as const;
export type ReleaseTrainPlanFailureReason = (typeof RELEASE_TRAIN_PLAN_FAILURE_REASONS)[number];

export interface PlanReleaseTrainInput {
  policy: ReleasePolicy;
  now?: Date;
  timezone?: string;
  orgSlug?: string;
  projectSlug?: string;
  global?: boolean;
}

export type PlanGlobalReleaseTrainInput = Omit<
  PlanReleaseTrainInput,
  "orgSlug" | "projectSlug" | "global"
>;

export interface PlannedTrainWindow {
  readonly window: string;
  readonly cutoffAt: Date;
  readonly isBeforeCutoff: boolean;
  readonly earlyDeployFrom: Date;
}

export type PlanReleaseTrainWindowsResult =
  | {
      readonly ok: true;
      readonly trainDate: string;
      readonly timezone: string;
      readonly earlyDeployToleranceMinutes: number;
      readonly maxBatchesPerProjectPerDay: number;
      readonly globalMaxBatchesPerProjectPerDay: number;
      readonly globalWindows: readonly string[];
      readonly override: ProjectTrainOverride | null;
      readonly windows: readonly PlannedTrainWindow[];
      readonly currentWindow: PlannedTrainWindow | null;
      readonly nextWindow: PlannedTrainWindow | null;
    }
  | {
      readonly ok: false;
      readonly reason: ReleaseTrainPlanFailureReason;
    };

export type PlanReleaseTrainResult =
  | {
      readonly ok: true;
      readonly trainDate: string;
      readonly timezone: string;
      readonly executionTimeLocal: string;
      readonly cutoffAt: Date;
      readonly isBeforeCutoff: boolean;
      readonly windows?: readonly PlannedTrainWindow[];
      readonly currentWindow?: PlannedTrainWindow | null;
      readonly nextWindow?: PlannedTrainWindow | null;
      readonly earlyDeployToleranceMinutes?: number;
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
 * Pure multi-window planner for daily release trains across v1.0.2, v1.0.3, and v1.0.4 (P6-03B / MO-14B).
 * Uses `Intl.DateTimeFormat` with the policy's configured timezone and fails closed when disabled, unset, or overridden to blocked.
 */
export function planReleaseTrainWindows(
  input: PlanReleaseTrainInput,
): PlanReleaseTrainWindowsResult {
  const { policy } = input;
  if (policy.release_train.enabled !== true) {
    return { ok: false, reason: "train_disabled" };
  }

  if (input.global === true && (input.orgSlug !== undefined || input.projectSlug !== undefined)) {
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

  const globalRawWindows = getTrainWindows(policy);
  if (globalRawWindows === null) {
    return { ok: false, reason: "train_execution_time_unset" };
  }
  if (globalRawWindows.length === 0) {
    return { ok: false, reason: "train_config_invalid" };
  }

  let rawWindows: readonly string[] = globalRawWindows;
  let globalWindows: readonly string[] = globalRawWindows;
  let maxBatchesPerProjectPerDay =
    policy.policy_version === "1.0.2" ? 1 : policy.release_train.max_batches_per_project_per_day;
  let globalMaxBatchesPerProjectPerDay = maxBatchesPerProjectPerDay;
  let override: ProjectTrainOverride | null = null;

  if (input.global === true) {
    if (policy.policy_version === "1.0.4") {
      const validated = validatePolicy104OverridesAtNow(policy, now);
      if (!validated.ok) {
        return { ok: false, reason: "policy_invalid" };
      }
    }
  } else if (
    policy.policy_version === "1.0.4" ||
    input.orgSlug !== undefined ||
    input.projectSlug !== undefined
  ) {
    const resolved = resolveProjectTrainConfig({
      policy,
      orgSlug: input.orgSlug ?? "",
      projectSlug: input.projectSlug ?? "",
      now,
    });
    if (!resolved.ok) {
      return { ok: false, reason: resolved.reason };
    }
    rawWindows = resolved.windows;
    globalWindows = resolved.globalWindows;
    maxBatchesPerProjectPerDay = resolved.maxBatchesPerProjectPerDay;
    globalMaxBatchesPerProjectPerDay = resolved.globalMaxBatchesPerProjectPerDay;
    override = resolved.override;
  }

  if (rawWindows.length === 0) {
    return { ok: false, reason: "train_config_invalid" };
  }

  const parsedTimes: Array<{ window: string; hour: number; minute: number; totalMinutes: number }> = [];
  for (const w of rawWindows) {
    const match = LOCAL_TIME_HH_MM_RE.exec(w);
    if (!match) {
      return { ok: false, reason: "train_config_invalid" };
    }
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const totalMinutes = hour * 60 + minute;
    if (
      parsedTimes.length > 0 &&
      totalMinutes <= parsedTimes[parsedTimes.length - 1]!.totalMinutes
    ) {
      return { ok: false, reason: "train_config_invalid" };
    }
    parsedTimes.push({ window: w, hour, minute, totalMinutes });
  }

  const toleranceRaw =
    policy.policy_version === "1.0.3" || policy.policy_version === "1.0.4"
      ? (policy.release_train.early_deploy_tolerance_minutes ?? 0)
      : 0;
  if (
    typeof toleranceRaw !== "number" ||
    !Number.isInteger(toleranceRaw) ||
    toleranceRaw < 0 ||
    toleranceRaw > 15
  ) {
    return { ok: false, reason: "train_config_invalid" };
  }

  const nowParts = getZonedDateTimeParts(dtf, now);
  const trainDate = `${nowParts.yearStr}-${nowParts.monthStr}-${nowParts.dayStr}`;
  const nowMs = now.getTime();
  const toleranceMs = toleranceRaw * 60_000;

  const windows: PlannedTrainWindow[] = parsedTimes.map((t) => {
    const cutoffAt = resolveLocalWallClockToUtc(
      dtf,
      nowParts.year,
      nowParts.month,
      nowParts.day,
      t.hour,
      t.minute,
    );
    return {
      window: t.window,
      cutoffAt,
      isBeforeCutoff: nowMs < cutoffAt.getTime(),
      earlyDeployFrom: new Date(cutoffAt.getTime() - toleranceMs),
    };
  });

  const nextWindow = windows.find((w) => nowMs < w.cutoffAt.getTime()) ?? null;
  let currentWindow: PlannedTrainWindow | null = null;
  for (const w of windows) {
    if (nowMs >= w.earlyDeployFrom.getTime()) {
      currentWindow = w;
    }
  }

  return {
    ok: true,
    trainDate,
    timezone,
    earlyDeployToleranceMinutes: toleranceRaw,
    maxBatchesPerProjectPerDay,
    globalMaxBatchesPerProjectPerDay,
    globalWindows,
    override,
    windows,
    currentWindow,
    nextWindow,
  };
}

/**
 * Pure planner for daily release train date and cutoff time (P6-03 / P6-03B).
 * Preserves exact 6-field output for v1.0.2; includes multi-window metadata for v1.0.3.
 */
export function planReleaseTrain(input: PlanReleaseTrainInput): PlanReleaseTrainResult {
  const planned = planReleaseTrainWindows(input);
  if (!planned.ok) {
    return planned;
  }

  if (input.policy.policy_version === "1.0.2") {
    const single = planned.windows[0]!;
    return {
      ok: true,
      trainDate: planned.trainDate,
      timezone: planned.timezone,
      executionTimeLocal: single.window,
      cutoffAt: single.cutoffAt,
      isBeforeCutoff: single.isBeforeCutoff,
    };
  }

  const active = planned.nextWindow ?? planned.windows[planned.windows.length - 1]!;
  return {
    ok: true,
    trainDate: planned.trainDate,
    timezone: planned.timezone,
    executionTimeLocal: active.window,
    cutoffAt: active.cutoffAt,
    isBeforeCutoff: planned.nextWindow !== null,
    windows: planned.windows,
    currentWindow: planned.currentWindow,
    nextWindow: planned.nextWindow,
    earlyDeployToleranceMinutes: planned.earlyDeployToleranceMinutes,
  };
}

/**
 * Pure planner for global daily release train windows without project context (MO-14C).
 * Under v1.0.4, validates the 90-day override horizon and fails closed on invalid policy,
 * while computing the global windows regardless of per-project overrides.
 */
export function planGlobalReleaseTrainWindows(
  input: PlanGlobalReleaseTrainInput,
): PlanReleaseTrainWindowsResult {
  return planReleaseTrainWindows({
    policy: input.policy,
    ...(input.now !== undefined ? { now: input.now } : {}),
    ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
    global: true,
  });
}
