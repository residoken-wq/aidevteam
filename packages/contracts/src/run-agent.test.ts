import { describe, expect, it } from "vitest";
import {
  RUN_EVENT_KINDS,
  RUN_MILESTONE_EVENT_KIND,
  RUN_MILESTONE_MAX_SEQ,
  RUN_MILESTONES,
  RunEventTurnPayloadSchema,
  RunMilestonePayloadSchema,
  WorkerApiMilestoneEventsSchema,
} from "./run-agent";

describe("run milestones (RUN-PROGRESS-1)", () => {
  const event = (payload: unknown, over: Record<string, unknown> = {}) => ({ seq: 1, kind: RUN_MILESTONE_EVENT_KIND, payload, ...over });
  const accepts = (e: unknown) => WorkerApiMilestoneEventsSchema.safeParse([e]).success;

  it("reuses an existing event kind and is never read as a turn counter", () => {
    expect(RUN_EVENT_KINDS).toContain(RUN_MILESTONE_EVENT_KIND);
    for (const milestone of RUN_MILESTONES) {
      const payload = milestone === "tests_finished" ? { milestone, exitCode: 0 } : { milestone };
      expect(RunMilestonePayloadSchema.safeParse(payload).success).toBe(true);
      expect(RunEventTurnPayloadSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("accepts only the fixed codes and the test exit code, so no free text can be stored", () => {
    expect(accepts(event({ milestone: "repo_prepared" }))).toBe(true);
    expect(accepts(event({ milestone: "tests_finished", exitCode: 137 }))).toBe(true);
    expect(accepts(event({ milestone: "tests_finished", exitCode: null }))).toBe(true);
    for (const bad of [
      {},
      { milestone: "anything else" },
      { milestone: "repo_prepared", text: "output" },
      { milestone: "repo_prepared", exitCode: 0 },
      { milestone: "tests_finished" },
      { milestone: "tests_finished", exitCode: "1" },
      { milestone: "tests_finished", exitCode: 256 },
      { milestone: "tests_finished", exitCode: 1, output: "x" },
      { turn: 1, maxTurns: 2 },
    ]) {
      expect(accepts(event(bad))).toBe(false);
    }
  });

  it("rejects other kinds and seq values above the small cap", () => {
    expect(accepts(event({ milestone: "repo_prepared" }, { kind: "assistant_text" }))).toBe(false);
    expect(accepts(event({ milestone: "repo_prepared" }, { seq: RUN_MILESTONE_MAX_SEQ }))).toBe(true);
    expect(accepts(event({ milestone: "repo_prepared" }, { seq: RUN_MILESTONE_MAX_SEQ + 1 }))).toBe(false);
  });
});
