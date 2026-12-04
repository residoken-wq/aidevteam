import { describe, expect, it } from "vitest";
import { deriveFixLoopState, FixLoopStateSchema, TaskPrFixLoopSchema } from "./fix-loop";

const REVIEW_ID_1 = "11111111-1111-4111-8111-111111111111";
const REVIEW_ID_2 = "22222222-2222-4222-8222-222222222222";

describe("AC-1 deriveFixLoopState (P5-08)", () => {
  it("returns idle when no review exists", () => {
    const state = deriveFixLoopState({
      latestReview: null,
      attemptsUsed: 0,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(FixLoopStateSchema.parse(state)).toEqual({
      status: "idle",
      attemptsUsed: 0,
      maxAttempts: 2,
      canRequestFix: false,
      reason: null,
    });
  });

  it("returns ready when latest review is CHANGES_REQUIRED, not stale, and attemptsUsed < maxAttempts", () => {
    const state = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: false },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(state).toEqual({
      status: "ready",
      attemptsUsed: 1,
      maxAttempts: 2,
      canRequestFix: true,
      reason: null,
    });
  });

  it("returns blocked when latest review is CHANGES_REQUIRED and attemptsUsed >= maxAttempts (including FAILED runs counted in attemptsUsed)", () => {
    const atCeiling = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: false },
      attemptsUsed: 2,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(atCeiling).toEqual({
      status: "blocked",
      attemptsUsed: 2,
      maxAttempts: 2,
      canRequestFix: false,
      reason: "max_attempts",
    });

    const overCeiling = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: true },
      attemptsUsed: 3,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(overCeiling.status).toBe("blocked");
    expect(overCeiling.canRequestFix).toBe(false);
    expect(overCeiling.reason).toBe("max_attempts");
  });

  it("never returns ready for stale reviews", () => {
    const staleChangesRequired = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: true },
      attemptsUsed: 0,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(staleChangesRequired.status).toBe("awaiting_review");
    expect(staleChangesRequired.canRequestFix).toBe(false);

    const stalePass = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "PASS", stale: true },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(stalePass.status).toBe("awaiting_review");
    expect(stalePass.canRequestFix).toBe(false);
  });

  it("returns passed only when latest review is PASS and not stale", () => {
    const state = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "PASS", stale: false },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(state).toEqual({
      status: "passed",
      attemptsUsed: 1,
      maxAttempts: 2,
      canRequestFix: false,
      reason: null,
    });
  });

  it("returns fixing when an active fix run is QUEUED or RUNNING", () => {
    for (const runStatus of ["QUEUED", "RUNNING"] as const) {
      const state = deriveFixLoopState({
        latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: false },
        attemptsUsed: 1,
        maxAttempts: 2,
        activeFixRun: { id: "33333333-3333-4333-8333-333333333333", status: runStatus, fixReviewId: REVIEW_ID_1 },
      });
      expect(state).toEqual({
        status: "fixing",
        attemptsUsed: 1,
        maxAttempts: 2,
        canRequestFix: false,
        reason: null,
      });
    }
  });

  it("returns awaiting_review when latest fix run SUCCEEDED without a newer review, or when a review is queued/running", () => {
    const afterFixSuccess = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "CHANGES_REQUIRED", stale: false },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: { id: "33333333-3333-4333-8333-333333333333", status: "SUCCEEDED", fixReviewId: REVIEW_ID_1 },
    });
    expect(afterFixSuccess).toEqual({
      status: "awaiting_review",
      attemptsUsed: 1,
      maxAttempts: 2,
      canRequestFix: false,
      reason: null,
    });

    // When a newer review has arrived (REVIEW_ID_2 !== REVIEW_ID_1), an old SUCCEEDED run does not keep it awaiting_review
    const withNewReview = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_2, status: "completed", verdict: "CHANGES_REQUIRED", stale: false },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: { id: "33333333-3333-4333-8333-333333333333", status: "SUCCEEDED", fixReviewId: REVIEW_ID_1 },
    });
    expect(withNewReview.status).toBe("ready");
    expect(withNewReview.canRequestFix).toBe(true);

    // Queued/running review -> awaiting_review
    for (const revStatus of ["queued", "running"] as const) {
      const pendingReview = deriveFixLoopState({
        latestReview: { id: REVIEW_ID_2, status: revStatus, verdict: null, stale: false },
        attemptsUsed: 1,
        maxAttempts: 2,
        activeFixRun: null,
      });
      expect(pendingReview.status).toBe("awaiting_review");
      expect(pendingReview.canRequestFix).toBe(false);
    }
  });

  it("returns needs_human when latest review is INCONCLUSIVE", () => {
    const state = deriveFixLoopState({
      latestReview: { id: REVIEW_ID_1, status: "completed", verdict: "INCONCLUSIVE", stale: false },
      attemptsUsed: 1,
      maxAttempts: 2,
      activeFixRun: null,
    });
    expect(state).toEqual({
      status: "needs_human",
      attemptsUsed: 1,
      maxAttempts: 2,
      canRequestFix: false,
      reason: "review_inconclusive",
    });
  });

  it("validates TaskPrFixLoopSchema strictly", () => {
    expect(
      TaskPrFixLoopSchema.parse({
        repoId: 100,
        prNumber: 12,
        latestReviewId: REVIEW_ID_1,
        activeFixRunId: null,
        fixLoop: {
          status: "ready",
          attemptsUsed: 0,
          maxAttempts: 2,
          canRequestFix: true,
          reason: null,
        },
      }),
    ).toBeDefined();
  });
});
