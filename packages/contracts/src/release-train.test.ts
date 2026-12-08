import { describe, expect, it } from "vitest";
import type { ReleasePolicyV1_0_2, ReleasePolicyV1_0_3 } from "./release-policy";
import {
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_DRAFT_FIXTURE,
} from "./release-policy.fixture";
import { planReleaseTrain, planReleaseTrainWindows } from "./release-train";

function makePolicy(overrides?: {
  enabled?: boolean;
  execution_time_local?: string | null;
  timezone?: string;
}): ReleasePolicyV1_0_2 {
  const cloned = structuredClone(RELEASE_POLICY_V1_0_2_FIXTURE) as unknown as ReleasePolicyV1_0_2;
  const mutable = cloned as unknown as {
    timezone: string;
    release_train: {
      enabled: boolean;
      execution_time_local: string | null;
    };
  };
  if (overrides?.timezone !== undefined) {
    mutable.timezone = overrides.timezone;
  }
  if (overrides?.enabled !== undefined) {
    mutable.release_train.enabled = overrides.enabled;
  }
  if (overrides && "execution_time_local" in overrides) {
    mutable.release_train.execution_time_local = overrides.execution_time_local ?? null;
  }
  return cloned;
}

describe("planReleaseTrain (P6-03)", () => {
  it("1. refuses with train_execution_time_unset when execution_time_local is null", () => {
    const policy = makePolicy({ execution_time_local: null });
    const res = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T06:00:00.000Z"),
    });
    expect(res).toEqual({
      ok: false,
      reason: "train_execution_time_unset",
    });
  });

  it("2. refuses with train_disabled when release_train.enabled is false", () => {
    const policy = makePolicy({ enabled: false, execution_time_local: null });
    const res = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T06:00:00.000Z"),
    });
    expect(res).toEqual({
      ok: false,
      reason: "train_disabled",
    });
  });

  it("3. computes trainDate in policy timezone across local midnight (23:30 and 00:30 +07)", () => {
    const policy = makePolicy({
      timezone: "Asia/Ho_Chi_Minh",
      execution_time_local: "14:00",
    });

    // 2026-12-05T16:30:00Z = 2026-12-05 23:30 +07 -> 2026-12-05
    const lateEvening = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T16:30:00.000Z"),
    });
    expect(lateEvening).toEqual({
      ok: true,
      trainDate: "2026-12-05",
      timezone: "Asia/Ho_Chi_Minh",
      executionTimeLocal: "14:00",
      cutoffAt: new Date("2026-12-05T07:00:00.000Z"),
      isBeforeCutoff: false,
    });

    // 2026-12-05T17:30:00Z = 2026-12-06 00:30 +07 -> 2026-12-06
    const afterMidnight = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T17:30:00.000Z"),
    });
    expect(afterMidnight).toEqual({
      ok: true,
      trainDate: "2026-12-06",
      timezone: "Asia/Ho_Chi_Minh",
      executionTimeLocal: "14:00",
      cutoffAt: new Date("2026-12-06T07:00:00.000Z"),
      isBeforeCutoff: true,
    });
  });

  it("4. computes cutoffAt for 2026-12-05 14:00 +07 as 2026-12-05T07:00:00.000Z and checks boundary", () => {
    const policy = makePolicy({
      timezone: "Asia/Ho_Chi_Minh",
      execution_time_local: "14:00",
    });

    const beforeCutoff = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T06:59:59.999Z"),
    });
    expect(beforeCutoff).toMatchObject({
      ok: true,
      trainDate: "2026-12-05",
      cutoffAt: new Date("2026-12-05T07:00:00.000Z"),
      isBeforeCutoff: true,
    });

    const atCutoff = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T07:00:00.000Z"),
    });
    expect(atCutoff).toMatchObject({
      ok: true,
      trainDate: "2026-12-05",
      cutoffAt: new Date("2026-12-05T07:00:00.000Z"),
      isBeforeCutoff: false,
    });
  });

  it("supports non-UTC negative-offset and DST timezones from policy without hard-coding", () => {
    const policy = makePolicy({
      timezone: "America/New_York",
      execution_time_local: "09:30",
    });

    // July is EDT (-04:00): 2026-07-15 09:30 EDT = 2026-07-15T13:30:00.000Z
    const summer = planReleaseTrain({
      policy,
      now: new Date("2026-07-15T12:00:00.000Z"),
    });
    expect(summer).toMatchObject({
      ok: true,
      trainDate: "2026-07-15",
      timezone: "America/New_York",
      executionTimeLocal: "09:30",
      cutoffAt: new Date("2026-07-15T13:30:00.000Z"),
      isBeforeCutoff: true,
    });

    // December is EST (-05:00): 2026-12-05T04:00:00Z = 2026-12-04 23:00 EST -> trainDate 2026-12-04
    const winterLate = planReleaseTrain({
      policy,
      now: new Date("2026-12-05T04:00:00.000Z"),
    });
    expect(winterLate).toMatchObject({
      ok: true,
      trainDate: "2026-12-04",
      cutoffAt: new Date("2026-12-04T14:30:00.000Z"),
      isBeforeCutoff: false,
    });
  });

  it("fails closed when timezone or now is invalid", () => {
    const badTz = planReleaseTrain({
      policy: makePolicy({ timezone: "Invalid/Zone" }),
      now: new Date("2026-12-05T06:00:00.000Z"),
    });
    expect(badTz).toEqual({ ok: false, reason: "train_config_invalid" });

    const badNow = planReleaseTrain({
      policy: makePolicy(),
      now: new Date("invalid"),
    });
    expect(badNow).toEqual({ ok: false, reason: "train_config_invalid" });
  });

  it("plans 1.0.3 multi-window train with currentWindow, nextWindow, and earlyDeployFrom tolerance", () => {
    const policy103 = structuredClone(
      RELEASE_POLICY_V1_0_3_DRAFT_FIXTURE,
    ) as unknown as ReleasePolicyV1_0_3;
    policy103.release_train.early_deploy_tolerance_minutes = 15;

    // 08:30 +07 = 01:30Z -> before first earlyDeployFrom (08:45 +07)
    const beforeFirst = planReleaseTrainWindows({
      policy: policy103,
      now: new Date("2026-12-08T01:30:00.000Z"),
    });
    expect(beforeFirst).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      earlyDeployToleranceMinutes: 15,
      currentWindow: null,
      nextWindow: { window: "09:00" },
    });

    // 08:50 +07 = 01:50Z -> within 15m tolerance of 09:00
    const inFirstTol = planReleaseTrain({
      policy: policy103,
      now: new Date("2026-12-08T01:50:00.000Z"),
    });
    expect(inFirstTol).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      executionTimeLocal: "09:00",
      isBeforeCutoff: true,
      currentWindow: { window: "09:00" },
      nextWindow: { window: "09:00" },
    });

    // 10:00 +07 = 03:00Z -> after 09:00, before 14:00
    const between = planReleaseTrain({
      policy: policy103,
      now: new Date("2026-12-08T03:00:00.000Z"),
    });
    expect(between).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      executionTimeLocal: "14:00",
      isBeforeCutoff: true,
      currentWindow: { window: "09:00" },
      nextWindow: { window: "14:00" },
    });

    // 15:00 +07 = 08:00Z -> after 14:00
    const afterAll = planReleaseTrain({
      policy: policy103,
      now: new Date("2026-12-08T08:00:00.000Z"),
    });
    expect(afterAll).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      executionTimeLocal: "14:00",
      isBeforeCutoff: false,
      currentWindow: { window: "14:00" },
      nextWindow: null,
    });
  });
});
