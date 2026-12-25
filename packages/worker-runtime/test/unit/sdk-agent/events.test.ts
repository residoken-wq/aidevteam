import { RUN_EVENT_MAX_PAYLOAD_BYTES } from "@aidevteam/contracts";
import { describe, expect, it } from "vitest";
import { toRunEvent, toRunEvents } from "../../../src/sdk-agent";

function fakeToken(prefix: string): string {
  return prefix + "a".repeat(24);
}

describe("sdk-agent events (ADR-013 §2.6)", () => {
  it("redacts tokens and emails, increments seq, and maps SDK messages cleanly", () => {
    const ghToken = fakeToken(["gh", "p_"].join(""));
    const skToken = fakeToken(["sk", "-ant-"].join(""));
    const seqState = { next: 1 };

    const init = toRunEvent({ type: "system", subtype: "init", model: "claude-sonnet-4-5-20250929", tools: ["Read"] }, seqState, { maxTurns: 40 });
    expect(init).toEqual({
      seq: 1,
      kind: "turn",
      payload: { turn: 0, maxTurns: 40, model: "claude-sonnet-4-5-20250929" },
      truncated: false,
    });

    const assistantEvents = toRunEvents(
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: `Contact test01@example.com with token ${ghToken}` },
            { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: `echo ${skToken}` } },
          ],
        },
      },
      seqState,
    );

    expect(assistantEvents).toHaveLength(2);
    expect(assistantEvents[0]).toMatchObject({ seq: 2, kind: "assistant_text", truncated: false });
    expect(JSON.stringify(assistantEvents[0]!.payload)).not.toContain(ghToken);
    expect(JSON.stringify(assistantEvents[0]!.payload)).not.toContain("test01@example.com");
    expect(JSON.stringify(assistantEvents[0]!.payload)).toContain("[REDACTED]");

    expect(assistantEvents[1]).toMatchObject({ seq: 3, kind: "tool_call", truncated: false });
    expect(JSON.stringify(assistantEvents[1]!.payload)).not.toContain(skToken);
    expect(JSON.stringify(assistantEvents[1]!.payload)).toContain("[REDACTED]");

    const resultEvents = toRunEvents(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 3,
        total_cost_usd: 0.1234,
        result: "Done",
      },
      seqState,
      { maxTurns: 40 },
    );

    expect(resultEvents.map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(resultEvents[0]).toMatchObject({ kind: "turn", payload: { turn: 3, maxTurns: 40 } });
    expect(resultEvents[1]).toMatchObject({ kind: "cost", payload: { totalUsdMicros: 123400 } });
    expect(resultEvents[2]).toMatchObject({ kind: "finished", payload: { status: "success", summary: "Done" } });
  });

  it("truncates payloads exceeding 8 KB and marks truncated=true", () => {
    const huge = "x".repeat(RUN_EVENT_MAX_PAYLOAD_BYTES + 2000);
    const ev = toRunEvent(
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: false, content: huge }],
        },
      },
      1,
    );

    expect(ev).not.toBeNull();
    expect(ev!.truncated).toBe(true);
    expect(typeof ev!.payload.preview).toBe("string");
    expect(Buffer.byteLength(JSON.stringify(ev!.payload), "utf8")).toBeLessThanOrEqual(RUN_EVENT_MAX_PAYLOAD_BYTES);
  });
});
