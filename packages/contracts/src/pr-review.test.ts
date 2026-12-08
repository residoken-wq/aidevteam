import { describe, expect, it } from "vitest";
import { ZERO_WIDTH_SPACE } from "./github-issue";
import {
  CLAUDE_REVIEW_CHECK_NAME,
  decideReviewVerdict,
  GITHUB_CHECK_OUTPUT_MAX_LENGTH,
  isTrustedClaudeReviewCheck,
  mapReviewVerdictToCheckConclusion,
  PrReviewModelOutputSchema,
  renderClaudeReviewCheckOutput,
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

describe("AC-1 Check run mapping, source pinning, and output rendering (P5-07)", () => {
  it("maps PASS/CHANGES_REQUIRED/INCONCLUSIVE and throws on unknown verdict", () => {
    expect(mapReviewVerdictToCheckConclusion("PASS")).toBe("success");
    expect(mapReviewVerdictToCheckConclusion("CHANGES_REQUIRED")).toBe("failure");
    expect(mapReviewVerdictToCheckConclusion("INCONCLUSIVE")).toBe("neutral");

    for (const bad of ["", "pass", "APPROVED", "ERROR", "unknown", "success"]) {
      expect(() => mapReviewVerdictToCheckConclusion(bad)).toThrow();
    }
  });

  it("pins claude-review check run strictly to trustedAppId (fail-closed)", () => {
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: 6002521 },
        6002521,
      ),
    ).toBe(true);
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, app_id: 6002521 },
        6002521,
      ),
    ).toBe(true);

    // Different app_id -> false
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: 9999999 },
        6002521,
      ),
    ).toBe(false);
    // Null/undefined app_id -> false
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: null },
        6002521,
      ),
    ).toBe(false);
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, app_id: null },
        6002521,
      ),
    ).toBe(false);
    // Null/undefined/invalid trustedAppId -> false
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: 6002521 },
        null,
      ),
    ).toBe(false);
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: 6002521 },
        undefined,
      ),
    ).toBe(false);
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: 6002521 },
        0,
      ),
    ).toBe(false);
    // Different check name -> false
    expect(
      isTrustedClaudeReviewCheck(
        { name: "ci", appId: 6002521 },
        6002521,
      ),
    ).toBe(false);
    // Explicit appId: null overrides app_id
    expect(
      isTrustedClaudeReviewCheck(
        { name: CLAUDE_REVIEW_CHECK_NAME, appId: null, app_id: 6002521 },
        6002521,
      ),
    ).toBe(false);
  });

  it("renders summary with non-approval notice, severity counts, Control Center link, and neutralized/escaped/redacted markdown", () => {
    const fakeToken = ["gh", "p_"].join("") + "A".repeat(24);
    const out = renderClaudeReviewCheckOutput({
      projectSlug: "core-app",
      taskNumber: 42,
      reviewId: "11111111-1111-4111-8111-111111111111",
      prNumber: 101,
      verdict: "CHANGES_REQUIRED",
      summary: `Check @user and org/repo#1 and <script>alert(1)</script> email alice@example.com token ${fakeToken}`,
      findings: [
        {
          severity: "major",
          file: "src/<bad>.ts",
          line: 10,
          text: "Ping @team and ref org/repo#99 <img src=x onerror=alert(1)>",
        },
        { severity: "minor", text: "Minor note" },
        { severity: "info", text: "Info note" },
      ],
      publicBaseUrl: "https://cc.example.com",
    });

    expect(out.title).toBe("CHANGES_REQUIRED");
    expect(out.summary).toContain("AI quality check — not a human approval");
    expect(out.summary).toContain("major=1, minor=1, info=1");
    expect(out.summary).toContain("https://cc.example.com/projects/core-app/tasks/42");
    expect(out.summary).toContain(`@${ZERO_WIDTH_SPACE}user`);
    expect(out.summary).toContain(`org/repo#${ZERO_WIDTH_SPACE}1`);
    expect(out.summary).not.toContain("<script>");
    expect(out.summary).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out.summary).not.toContain("alice@example.com");
    expect(out.summary).not.toContain(fakeToken);

    expect(out.text).toContain(`@${ZERO_WIDTH_SPACE}team`);
    expect(out.text).toContain(`org/repo#${ZERO_WIDTH_SPACE}99`);
    expect(out.text).not.toContain("<img");
    expect(out.text).toContain("&lt;img");
  });

  it("caps oversized summary and text at 60,000 chars with a truncation marker", () => {
    const longSummary = "A".repeat(70_000);
    const longFinding = "B".repeat(70_000);
    const out = renderClaudeReviewCheckOutput({
      projectSlug: "core-app",
      taskNumber: 42,
      reviewId: "11111111-1111-4111-8111-111111111111",
      prNumber: 101,
      verdict: "PASS",
      summary: longSummary,
      findings: [{ severity: "info", text: longFinding }],
      publicBaseUrl: "https://cc.example.com",
    });

    expect(out.summary.length).toBeLessThanOrEqual(GITHUB_CHECK_OUTPUT_MAX_LENGTH);
    expect(out.summary.endsWith("...[truncated]")).toBe(true);
    expect(out.text.length).toBeLessThanOrEqual(GITHUB_CHECK_OUTPUT_MAX_LENGTH);
    expect(out.text.endsWith("...[truncated]")).toBe(true);
  });

  it("FIX-02: rejects null bytes in PrReviewModelOutputSchema while accepting Vietnamese text", () => {
    const valid = baseOutput({
      summary: "Đánh giá pull request tiếng Việt hợp lệ",
      findings: [{ severity: "info", file: "src/app.ts", text: "Cần bổ sung kiểm thử tiếng Việt" }],
      acceptance: [{ id: "AC-1", result: "met", note: "Đã đáp ứng đầy đủ tiêu chí" }],
    });
    expect(PrReviewModelOutputSchema.safeParse(valid).success).toBe(true);
    expect(PrReviewModelOutputSchema.safeParse({ ...valid, summary: "Tóm tắt\u0000" }).success).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...valid,
        findings: [{ severity: "info", file: "src/\u0000app.ts", text: "ok" }],
      }).success,
    ).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...valid,
        findings: [{ severity: "info", text: "Lỗi\u0000" }],
      }).success,
    ).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...valid,
        acceptance: [{ id: "AC\u00001", result: "met", note: "ok" }],
      }).success,
    ).toBe(false);
    expect(
      PrReviewModelOutputSchema.safeParse({
        ...valid,
        acceptance: [{ id: "AC-1", result: "met", note: "Ghi chú\u0000" }],
      }).success,
    ).toBe(false);
  });
});
