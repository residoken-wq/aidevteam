import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyAgyRun, parseAgyStream, summarizeAgyResult } from "../../../src/agy";

const FIXTURES_DIR = path.join(__dirname, "fixtures");

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

describe("classifyAgyRun (AC-4)", () => {
  const okStream = parseAgyStream(readFixture("success.jsonl"));
  const missingResultStream = parseAgyStream(readFixture("missing-result.jsonl"));
  const errorStatusStream = parseAgyStream(readFixture("error-steps-and-status.jsonl"));
  const invalidStream = parseAgyStream(readFixture("corrupt-middle-line.jsonl"));

  it("returns SUCCEEDED only when exitCode===0, no signal, not timedOut, stream ok, result non-null and status==='SUCCESS'", () => {
    expect(
      classifyAgyRun({
        exitCode: 0,
        signal: null,
        timedOut: false,
        stream: okStream,
      }),
    ).toEqual({ status: "SUCCEEDED", reason: "success" });
  });

  it("returns FAILED/missing_result when exitCode===0 but result event is absent", () => {
    expect(
      classifyAgyRun({
        exitCode: 0,
        signal: null,
        timedOut: false,
        stream: missingResultStream,
      }),
    ).toEqual({ status: "FAILED", reason: "missing_result" });
  });

  it("returns FAILED/result_not_success when exitCode===0 and result.status is not SUCCESS", () => {
    expect(
      classifyAgyRun({
        exitCode: 0,
        signal: null,
        timedOut: false,
        stream: errorStatusStream,
      }),
    ).toEqual({ status: "FAILED", reason: "result_not_success" });
  });

  it("returns FAILED/nonzero_exit when exitCode!==0 even if stream has SUCCESS", () => {
    expect(
      classifyAgyRun({
        exitCode: 1,
        signal: null,
        timedOut: false,
        stream: okStream,
      }),
    ).toEqual({ status: "FAILED", reason: "nonzero_exit" });
  });

  it("returns FAILED/timed_out with highest priority even when exitCode===0", () => {
    expect(
      classifyAgyRun({
        exitCode: 0,
        signal: "SIGTERM",
        timedOut: true,
        stream: invalidStream,
      }),
    ).toEqual({ status: "FAILED", reason: "timed_out" });
  });

  it("returns FAILED/killed_by_signal ahead of nonzero_exit and stream_invalid", () => {
    expect(
      classifyAgyRun({
        exitCode: 1,
        signal: "SIGKILL",
        timedOut: false,
        stream: invalidStream,
      }),
    ).toEqual({ status: "FAILED", reason: "killed_by_signal" });
  });

  it("returns FAILED/stream_invalid with sub-reason when stream is invalid and exitCode===0", () => {
    expect(
      classifyAgyRun({
        exitCode: 0,
        signal: null,
        timedOut: false,
        stream: invalidStream,
      }),
    ).toEqual({
      status: "FAILED",
      reason: "stream_invalid",
      streamReason: "invalid_event",
      streamLine: 3,
    });
  });
});

describe("summarizeAgyResult (AC-5)", () => {
  it("redacts fake tokens and emails before truncating responsePreview to <= 2000 chars", () => {
    const fakeGhToken = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
    const fakeEmail = "test@example.com";

    const summary = summarizeAgyResult({
      conversation_id: "conv-mock-001",
      status: "SUCCESS",
      response: `Used token ${fakeGhToken} and emailed ${fakeEmail}.`,
      duration_seconds: 1.5,
      num_turns: 3,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        thinking_tokens: 10,
        cache_read_tokens: 20,
        total_tokens: 180,
      },
    });

    expect(summary.status).toBe("SUCCESS");
    expect(summary.durationSeconds).toBe(1.5);
    expect(summary.numTurns).toBe(3);
    expect(summary.usage.total_tokens).toBe(180);
    expect(summary.responsePreview).not.toContain(fakeGhToken);
    expect(summary.responsePreview).not.toContain(fakeEmail);
    expect(summary.responsePreview).toContain("[REDACTED]");
  });

  it("truncates 10,000-char response to <= 2000 chars and still redacts secrets near boundary", () => {
    const fakeGhToken = "ghp_" + "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2";
    const longResponse = `${"x".repeat(1989)} ${fakeGhToken} ${"y".repeat(8000)}`;

    const summary = summarizeAgyResult({
      conversation_id: "conv-mock-002",
      status: "SUCCESS",
      response: longResponse,
      duration_seconds: 2.0,
      num_turns: 2,
      usage: {
        input_tokens: 10,
        output_tokens: 10,
        thinking_tokens: 0,
        cache_read_tokens: 0,
        total_tokens: 20,
      },
    });

    expect(summary.responsePreview.length).toBeLessThanOrEqual(2000);
    expect(summary.responsePreview).not.toContain("ghp_");
    expect(summary.responsePreview).not.toContain(fakeGhToken);
    expect(summary.responsePreview).toContain("[REDACTED]");
  });

  it("rejects negative usage counts via schema validation", () => {
    expect(() =>
      summarizeAgyResult({
        conversation_id: "conv-mock-003",
        status: "SUCCESS",
        response: "ok",
        duration_seconds: 1.0,
        num_turns: 1,
        usage: {
          input_tokens: -1,
          output_tokens: 0,
          thinking_tokens: 0,
          cache_read_tokens: 0,
          total_tokens: -1,
        },
      }),
    ).toThrow();
  });
});
