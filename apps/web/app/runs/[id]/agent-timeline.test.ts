import { RUN_EVENT_KINDS, type RunEvent } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EVENT_KIND_LABELS, mergeEvents } from "../../../lib/run-agent";
import { AgentTimeline } from "./agent-timeline";

const allKindEvents: RunEvent[] = [
  { seq: 1, kind: "assistant_text", payload: { text: "Phân tích yêu cầu" }, truncated: false, createdAt: "2026-12-24T03:00:00.000Z" },
  { seq: 2, kind: "tool_call", payload: { tool: "Bash", summary: "pnpm test" }, truncated: false, createdAt: "2026-12-24T03:00:05.000Z" },
  { seq: 3, kind: "approval_requested", payload: { tool: "Bash", summary: "Chờ duyệt" }, truncated: false, createdAt: "2026-12-24T03:00:06.000Z" },
  { seq: 4, kind: "approval_decided", payload: { status: "allowed" }, truncated: false, createdAt: "2026-12-24T03:00:10.000Z" },
  { seq: 5, kind: "tool_result", payload: { preview: "42 passed" }, truncated: true, createdAt: "2026-12-24T03:00:15.000Z" },
  { seq: 6, kind: "cost", payload: { totalUsdMicros: 250_000 }, truncated: false, createdAt: "2026-12-24T03:00:16.000Z" },
  { seq: 7, kind: "turn", payload: { turn: 3, maxTurns: 20 }, truncated: false, createdAt: "2026-12-24T03:00:17.000Z" },
  { seq: 8, kind: "finished", payload: { status: "completed" }, truncated: false, createdAt: "2026-12-24T03:00:20.000Z" },
];

describe("AgentTimeline (QA-WEB-016)", () => {
  it("renders events in chronological sequence order and mergeEvents sorts/dedupes by seq", () => {
    const merged = mergeEvents([allKindEvents[2]!, allKindEvents[0]!], [allKindEvents[1]!, allKindEvents[0]!]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);

    const html = renderToStaticMarkup(createElement(AgentTimeline, { events: allKindEvents, timezone: "Asia/Ho_Chi_Minh" }));
    for (let i = 1; i < allKindEvents.length; i += 1) {
      expect(html.indexOf(`#${i} `)).toBeLessThan(html.indexOf(`#${i + 1} `));
    }
  });

  it("renders exact Vietnamese labels for all RunEventKind values and truncation marker", () => {
    const html = renderToStaticMarkup(createElement(AgentTimeline, { events: allKindEvents, timezone: "Asia/Ho_Chi_Minh" }));

    for (const kind of RUN_EVENT_KINDS) {
      expect(html).toContain(`data-kind="${kind}"`);
      expect(html).toContain(EVENT_KIND_LABELS[kind]);
    }

    expect(html).toContain("Agent trả lời");
    expect(html).toContain("Gọi tool");
    expect(html).toContain("Kết quả tool");
    expect(html).toContain("Xin duyệt tool");
    expect(html).toContain("Đã có quyết định");
    expect(html).toContain("Chi phí");
    expect(html).toContain("Lượt");
    expect(html).toContain("Kết thúc");
    expect(html).toContain("đã cắt bớt");
  });

  it("treats untrusted agent event payloads strictly as plain text (no HTML/script execution)", () => {
    const untrustedEvents: RunEvent[] = [
      {
        seq: 1,
        kind: "assistant_text",
        payload: { text: '<script>alert("xss-1")</script><b>bold</b>' },
        truncated: false,
        createdAt: "2026-12-24T03:00:00.000Z",
      },
      {
        seq: 2,
        kind: "tool_call",
        payload: { tool: "Bash", summary: "<img src=x onerror=alert(1)>" },
        truncated: false,
        createdAt: "2026-12-24T03:00:01.000Z",
      },
      {
        seq: 3,
        kind: "tool_result",
        payload: { preview: "<svg onload=alert(2)>output</svg>" },
        truncated: false,
        createdAt: "2026-12-24T03:00:02.000Z",
      },
    ];

    const html = renderToStaticMarkup(createElement(AgentTimeline, { events: untrustedEvents }));
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).not.toContain("<svg ");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;svg onload=alert(2)&gt;");
  });

  it("formats event timestamps according to the org timezone (and falls back to Asia/Ho_Chi_Minh)", () => {
    const single: RunEvent[] = [
      { seq: 1, kind: "assistant_text", payload: { text: "ping" }, truncated: false, createdAt: "2026-12-24T15:00:00.000Z" },
    ];

    // 15:00:00 UTC -> 22:00:00 in Asia/Ho_Chi_Minh (UTC+7)
    const vnHtml = renderToStaticMarkup(createElement(AgentTimeline, { events: single, timezone: "Asia/Ho_Chi_Minh" }));
    expect(vnHtml).toContain("22:00:00");

    // 15:00:00 UTC -> 10:00:00 in America/New_York (UTC-5 in December)
    const nyHtml = renderToStaticMarkup(createElement(AgentTimeline, { events: single, timezone: "America/New_York" }));
    expect(nyHtml).toContain("10:00:00");

    // 15:00:00 UTC -> 15:00:00 in UTC
    const utcHtml = renderToStaticMarkup(createElement(AgentTimeline, { events: single, timezone: "UTC" }));
    expect(utcHtml).toContain("15:00:00");

    // Null/undefined timezone falls back to Asia/Ho_Chi_Minh
    const fallbackHtml = renderToStaticMarkup(createElement(AgentTimeline, { events: single, timezone: null }));
    expect(fallbackHtml).toContain("22:00:00");
  });
});
