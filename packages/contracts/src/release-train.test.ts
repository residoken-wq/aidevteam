import { describe, expect, it } from "vitest";
import type {
  ReleasePolicyV1_0_2,
  ReleasePolicyV1_0_3,
  ReleasePolicyV1_0_4,
} from "./release-policy";
import {
  RELEASE_POLICY_V1_0_2_FIXTURE,
  RELEASE_POLICY_V1_0_3_FIXTURE,
  RELEASE_POLICY_V1_0_4_FIXTURE,
} from "./release-policy.fixture";
import { planGlobalReleaseTrainWindows, planReleaseTrain, planReleaseTrainWindows } from "./release-train";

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
      RELEASE_POLICY_V1_0_3_FIXTURE,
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

    // 10:00 +07 = 03:00Z -> after 09:00, before 17:00
    const between = planReleaseTrain({
      policy: policy103,
      now: new Date("2026-12-08T03:00:00.000Z"),
    });
    expect(between).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      executionTimeLocal: "17:00",
      isBeforeCutoff: true,
      currentWindow: { window: "09:00" },
      nextWindow: { window: "17:00" },
    });

    // 18:00 +07 = 11:00Z -> after 17:00
    const afterAll = planReleaseTrain({
      policy: policy103,
      now: new Date("2026-12-08T11:00:00.000Z"),
    });
    expect(afterAll).toMatchObject({
      ok: true,
      trainDate: "2026-12-08",
      executionTimeLocal: "17:00",
      isBeforeCutoff: false,
      currentWindow: { window: "17:00" },
      nextWindow: null,
    });
  });

  it("plans 1.0.4 per-project train overrides and fails closed on missing context, expiry, or freeze", () => {
    const policy104 = structuredClone(
      RELEASE_POLICY_V1_0_4_FIXTURE,
    ) as unknown as ReleasePolicyV1_0_4;
    (
      policy104.release_train as unknown as {
        project_overrides: Array<{
          org_slug: string;
          project_slug: string;
          max_batches_per_project_per_day: number;
          windows: string[];
          reason: string;
          approved_by: number;
          expires_on: string;
        }>;
      }
    ).project_overrides = [
      {
        org_slug: "org-a",
        project_slug: "proj-once",
        max_batches_per_project_per_day: 1,
        windows: ["09:00"],
        reason: "Single window pilot",
        approved_by: 228839459,
        expires_on: "2026-12-28",
      },
      {
        org_slug: "org-a",
        project_slug: "proj-frozen",
        max_batches_per_project_per_day: 0,
        windows: [],
        reason: "Year-end freeze",
        approved_by: 228839459,
        expires_on: "2027-01-15",
      },
    ];

    const nowOk = new Date("2026-12-28T01:00:00.000Z"); // 08:00 +07 on 2026-12-28

    // Missing orgSlug/projectSlug on 1.0.4 fails closed
    expect(planReleaseTrainWindows({ policy: policy104, now: nowOk })).toEqual({
      ok: false,
      reason: "project_context_missing",
    });

    // Overridden project gets single window 09:00 while globalWindows stays 2
    const onceRes = planReleaseTrainWindows({
      policy: policy104,
      orgSlug: "org-a",
      projectSlug: "proj-once",
      now: nowOk,
    });
    expect(onceRes).toMatchObject({
      ok: true,
      trainDate: "2026-12-28",
      maxBatchesPerProjectPerDay: 1,
      globalMaxBatchesPerProjectPerDay: 2,
      globalWindows: ["09:00", "17:00"],
    });
    if (onceRes.ok) {
      expect(onceRes.windows.map((w) => w.window)).toEqual(["09:00"]);
    }

    // Frozen project fails closed with project_train_frozen
    expect(
      planReleaseTrainWindows({
        policy: policy104,
        orgSlug: "org-a",
        projectSlug: "proj-frozen",
        now: nowOk,
      }),
    ).toEqual({ ok: false, reason: "project_train_frozen" });

    // Expired override fails closed with project_override_expired
    expect(
      planReleaseTrainWindows({
        policy: policy104,
        orgSlug: "org-a",
        projectSlug: "proj-once",
        now: new Date("2026-12-29T01:00:00.000Z"),
      }),
    ).toEqual({ ok: false, reason: "project_override_expired" });

    // Unoverridden project uses global 2 windows
    const unoverridden = planReleaseTrainWindows({
      policy: policy104,
      orgSlug: "org-b",
      projectSlug: "proj-once",
      now: nowOk,
    });
    expect(unoverridden).toMatchObject({
      ok: true,
      maxBatchesPerProjectPerDay: 2,
    });
    if (unoverridden.ok) {
      expect(unoverridden.windows.map((w) => w.window)).toEqual(["09:00", "17:00"]);
    }

    // Explicit global plan succeeds under 1.0.4 even when overrides include active, frozen, and expired entries
    const globalPlan = planGlobalReleaseTrainWindows({
      policy: policy104,
      now: new Date("2026-12-29T01:00:00.000Z"),
    });
    expect(globalPlan).toMatchObject({
      ok: true,
      trainDate: "2026-12-29",
      maxBatchesPerProjectPerDay: 2,
      globalMaxBatchesPerProjectPerDay: 2,
      globalWindows: ["09:00", "17:00"],
      override: null,
    });
    if (globalPlan.ok) {
      expect(globalPlan.windows.map((w) => w.window)).toEqual(["09:00", "17:00"]);
    }

    // Global plan rejects mixing with project slugs
    expect(
      planReleaseTrainWindows({
        policy: policy104,
        global: true,
        orgSlug: "org-a",
        now: nowOk,
      }),
    ).toEqual({ ok: false, reason: "train_config_invalid" });

    // Global plan under 1.0.3 stays identical to planReleaseTrainWindows({ policy, now })
    const policy103 = RELEASE_POLICY_V1_0_3_FIXTURE as unknown as ReleasePolicyV1_0_3;
    expect(planGlobalReleaseTrainWindows({ policy: policy103, now: nowOk })).toEqual(
      planReleaseTrainWindows({ policy: policy103, now: nowOk }),
    );
  });
});
