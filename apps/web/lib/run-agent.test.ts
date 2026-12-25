import type { RunEvent } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { agentCounters, approvalNoteText, eventPreview, lastSeq, mergeEvents, minutesLeft, parseStreamEvent, pendingApprovals } from "./run-agent";

const ev = (seq: number, kind: RunEvent["kind"], payload: Record<string, unknown> = {}): RunEvent => ({
  seq,
  kind,
  payload,
  truncated: false,
  createdAt: "2026-12-24T03:00:00.000Z",
});

describe("run-agent helpers (SDK-2a)", () => {
  it("mergeEvents dedupes by seq, keeps order and caps the list", () => {
    const merged = mergeEvents([ev(1, "turn"), ev(3, "turn")], [ev(2, "cost"), ev(3, "finished")]);
    expect(merged.map((e) => [e.seq, e.kind])).toEqual([
      [1, "turn"],
      [2, "cost"],
      [3, "turn"],
    ]);
    expect(lastSeq(merged)).toBe(3);
    expect(mergeEvents([], [ev(1, "turn"), ev(2, "turn"), ev(3, "turn")], 2).map((e) => e.seq)).toEqual([2, 3]);
    expect(lastSeq([])).toBe(0);
  });

  it("agentCounters reads the latest cost and turn events and ignores malformed payloads", () => {
    const c = agentCounters([
      ev(1, "turn", { turn: 1, maxTurns: 20 }),
      ev(2, "cost", { totalUsdMicros: 1500 }),
      ev(3, "turn", { turn: 2 }),
      ev(4, "cost", { totalUsdMicros: "lots" }),
    ]);
    expect(c).toEqual({ costUsdMicros: 1500, turn: 2, maxTurns: 20 });
    expect(agentCounters([])).toEqual({ costUsdMicros: null, turn: null, maxTurns: null });
  });

  it("eventPreview gives one short line of text", () => {
    expect(eventPreview(ev(1, "assistant_text", { text: "Xin  chào\n bạn" }))).toBe("Xin chào bạn");
    expect(eventPreview(ev(2, "tool_call", { tool: "Bash", summary: "git status" }))).toBe("Bash: git status");
    expect(eventPreview(ev(3, "cost", { totalUsdMicros: 2_500_000 }))).toBe("2.50 USD");
    expect(eventPreview(ev(4, "turn", { turn: 3, maxTurns: 10 }))).toBe("3/10");
    expect(eventPreview(ev(5, "tool_result", { preview: "x".repeat(400) })).length).toBe(301);
    expect(eventPreview(ev(6, "finished", { other: 1 }))).toBe('{"other":1}');
  });

  it("pendingApprovals, approvalNoteText, minutesLeft, parseStreamEvent", () => {
    const base = {
      runId: "a0000000-0000-4000-a000-000000000001",
      projectSlug: "proj-alpha",
      taskNumber: 1,
      tool: "Bash",
      inputSummary: "ls",
      expiresAt: "2026-12-24T03:30:00.000Z",
      decidedByGithubUserId: null,
      decidedAt: null,
      note: null,
    };
    const items = [
      { ...base, id: "b1", status: "pending" as const, requestedAt: "2026-12-24T03:05:00.000Z" },
      { ...base, id: "b2", status: "allowed" as const, requestedAt: "2026-12-24T03:01:00.000Z" },
      { ...base, id: "b3", status: "pending" as const, requestedAt: "2026-12-24T03:02:00.000Z" },
    ];
    expect(pendingApprovals(items).map((a) => a.id)).toEqual(["b3", "b1"]);
    expect(approvalNoteText("timeout")).toBe("quá 30 phút không ai quyết định");
    expect(approvalNoteText("ghi chú của người duyệt")).toBe("ghi chú của người duyệt");
    expect(approvalNoteText(null)).toBeNull();
    expect(minutesLeft("2026-12-24T03:30:00.000Z", new Date("2026-12-24T03:10:30.000Z"))).toBe(20);
    expect(minutesLeft("2026-12-24T03:30:00.000Z", new Date("2026-12-24T04:00:00.000Z"))).toBe(0);
    expect(parseStreamEvent(JSON.stringify(ev(7, "turn", { turn: 1 })))?.seq).toBe(7);
    expect(parseStreamEvent("not json")).toBeNull();
    expect(parseStreamEvent('{"seq":"1"}')).toBeNull();
  });
});
