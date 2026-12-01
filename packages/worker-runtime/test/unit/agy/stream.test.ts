import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_AGY_MAX_BYTES, parseAgyStream } from "../../../src/agy";

const FIXTURES_DIR = path.join(__dirname, "fixtures");

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8");
}

describe("parseAgyStream (AC-3)", () => {
  it("parses a valid stream-json fixture into ok result with counts", () => {
    const res = parseAgyStream(readFixture("success.jsonl"));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.init).toEqual({
      model: "gemini-4-hydrogen",
      cwd: "/work/example",
      tools: ["read_file", "edit_file", "run_command"],
      permission_mode: "always-proceed",
    });
    expect(res.steps).toBe(3);
    expect(res.errorSteps).toBe(0);
    expect(res.result?.status).toBe("SUCCESS");
    expect(res.result?.usage.total_tokens).toBe(210);
  });

  it("fails closed on corrupt JSON line in the middle and reports exact 1-based line number", () => {
    const res = parseAgyStream(readFixture("corrupt-middle-line.jsonl"));
    expect(res).toEqual({
      ok: false,
      reason: "invalid_event",
      line: 3,
    });
  });

  it("rejects stream missing init event as invalid_sequence", () => {
    expect(parseAgyStream(readFixture("missing-init.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_sequence",
    });
  });

  it("rejects stream where init is not the first event as invalid_sequence", () => {
    expect(parseAgyStream(readFixture("init-not-first.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_sequence",
    });
  });

  it("rejects stream with two result events as invalid_sequence", () => {
    expect(parseAgyStream(readFixture("two-results.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_sequence",
    });
  });

  it("rejects stream where result is not the last event as invalid_sequence", () => {
    expect(parseAgyStream(readFixture("result-not-last.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_sequence",
    });
  });

  it("rejects stream with mismatched conversation_id as invalid_sequence", () => {
    expect(parseAgyStream(readFixture("conversation-id-mismatch.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_sequence",
    });
  });

  it("rejects stream exceeding maxBytes as output_too_large", () => {
    const raw = readFixture("exceeds-max-bytes.jsonl");
    expect(Buffer.byteLength(raw, "utf8")).toBeGreaterThan(200);
    expect(parseAgyStream(raw, { maxBytes: 200 })).toEqual({
      ok: false,
      reason: "output_too_large",
    });
    expect(DEFAULT_AGY_MAX_BYTES).toBe(5 * 1024 * 1024);
  });

  it("rejects negative usage counts as invalid_event", () => {
    expect(parseAgyStream(readFixture("negative-usage.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_event",
      line: 2,
    });
  });

  it("rejects extra fields at root level of an event as invalid_event", () => {
    expect(parseAgyStream(readFixture("extra-root-field.jsonl"))).toEqual({
      ok: false,
      reason: "invalid_event",
      line: 1,
    });
  });

  it("accepts CRLF line endings cleanly", () => {
    const crlfText = readFixture("crlf-success.jsonl").replace(/\r?\n/g, "\r\n");
    expect(crlfText).toContain("\r\n");
    const res = parseAgyStream(crlfText);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.steps).toBe(1);
    expect(res.result?.response).toBe("CRLF parsed cleanly.");
  });

  it("parses stream with missing result as ok with result: null and counts errorSteps", () => {
    const noRes = parseAgyStream(readFixture("missing-result.jsonl"));
    expect(noRes.ok).toBe(true);
    if (noRes.ok) {
      expect(noRes.result).toBeNull();
      expect(noRes.steps).toBe(2);
    }

    const errRes = parseAgyStream(readFixture("error-steps-and-status.jsonl"));
    expect(errRes.ok).toBe(true);
    if (errRes.ok) {
      expect(errRes.steps).toBe(2);
      expect(errRes.errorSteps).toBe(2);
      expect(errRes.result?.status).toBe("ERROR");
    }
  });
});
