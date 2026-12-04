import { describe, expect, it } from "vitest";
import {
  decideReviewVerdict,
  PrReviewModelOutputSchema,
  type PrReviewModelOutput,
} from "./pr-review";

function baseOutput(overrides: Partial<PrReviewModelOutput> = {}): PrReviewModelOutput {
  return {
    verdict: "PASS",
    findings: [],
    acceptance: [{ id: "AC-1", result: "met", note: "Implemented and tested" }],
    summary: "Looks good",
    ...overrides,
  };
}

describe("AC-1 decideReviewVerdict & PrReviewModelOutputSchema", () => {
  it("returns PASS only when model says PASS, no major, no not_met/unclear, and not truncated", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({
          findings: [
            { severity: "info", file: "a.ts", line: 10, text: "Nice" },
            { severity: "minor", file: "b.ts", text: "Small nit" },
          ],
        }),
        truncated: false,
      }),
    ).toEqual({ verdict: "PASS", inconclusiveReason: null });
  });

  it("forces CHANGES_REQUIRED when any major finding exists even if model says PASS", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({
          verdict: "PASS",
          findings: [{ severity: "major", file: "auth.ts", line: 5, text: "Missing tenant check" }],
        }),
        truncated: false,
      }),
    ).toEqual({ verdict: "CHANGES_REQUIRED", inconclusiveReason: null });
  });

  it("forces CHANGES_REQUIRED when any acceptance criterion is not_met even if model says PASS", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({
          verdict: "PASS",
          acceptance: [
            { id: "AC-1", result: "met", note: "OK" },
            { id: "AC-2", result: "not_met", note: "Missing test" },
          ],
        }),
        truncated: false,
      }),
    ).toEqual({ verdict: "CHANGES_REQUIRED", inconclusiveReason: null });
  });

  it("forces INCONCLUSIVE when model says PASS but diff was truncated", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({ verdict: "PASS" }),
        truncated: true,
      }),
    ).toEqual({ verdict: "INCONCLUSIVE", inconclusiveReason: "truncated" });
  });

  it("forces INCONCLUSIVE when model says PASS but an acceptance criterion is unclear", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({
          verdict: "PASS",
          acceptance: [{ id: "AC-1", result: "unclear", note: "Cannot verify without tests" }],
        }),
        truncated: false,
      }),
    ).toEqual({ verdict: "INCONCLUSIVE", inconclusiveReason: "acceptance_unclear" });
  });

  it("preserves CHANGES_REQUIRED and INCONCLUSIVE when model returns them", () => {
    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({ verdict: "CHANGES_REQUIRED" }),
        truncated: false,
      }),
    ).toEqual({ verdict: "CHANGES_REQUIRED", inconclusiveReason: null });

    expect(
      decideReviewVerdict({
        modelOutput: baseOutput({ verdict: "INCONCLUSIVE" }),
        truncated: false,
      }),
    ).toEqual({ verdict: "INCONCLUSIVE", inconclusiveReason: "model_inconclusive" });
  });

  it("returns INCONCLUSIVE with errorReason for error cases (head_moved, budget_exceeded, refused, invalid_output, github errors)", () => {
    for (const reason of ["head_moved", "budget_exceeded", "refused", "invalid_output", "rate_limited", "forbidden"]) {
      expect(
        decideReviewVerdict({
          modelOutput: baseOutput({ verdict: "PASS" }),
          errorReason: reason,
        }),
      ).toEqual({ verdict: "INCONCLUSIVE", inconclusiveReason: reason });
    }
    expect(decideReviewVerdict({ modelOutput: null })).toEqual({
      verdict: "INCONCLUSIVE",
      inconclusiveReason: "missing_model_output",
    });
  });

  it("validates PrReviewModelOutputSchema strictly", () => {
    expect(PrReviewModelOutputSchema.safeParse(baseOutput()).success).toBe(true);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...baseOutput(),
        extraField: "disallowed",
      }).success,
    ).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...baseOutput(),
        findings: Array.from({ length: 51 }, () => ({ severity: "info", text: "x" })),
      }).success,
    ).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...baseOutput(),
        findings: [{ severity: "minor", line: 0, text: "bad line" }],
      }).success,
    ).toBe(false);
  });
});
