import type { RunEvent, RunToolApproval } from "@aidevteam/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));

import { ToolApprovalInbox } from "../../tool-approvals/tool-approval-inbox";
import { agentCounters } from "../../../lib/run-agent";
import { AgentPanel } from "./agent-panel";
import { AgentTimeline } from "./agent-timeline";
import { ApprovalQueue } from "./approval-queue";

const RUN_ID = "a0000000-0000-4000-a000-000000000001";

const events: RunEvent[] = [
  { seq: 1, kind: "assistant_text", payload: { text: "Bắt đầu đọc repo (giả)" }, truncated: false, createdAt: "2026-12-24T03:00:00.000Z" },
  { seq: 2, kind: "tool_call", payload: { tool: "Bash", summary: "<script>alert(1)</script>" }, truncated: false, createdAt: "2026-12-24T03:00:05.000Z" },
  { seq: 3, kind: "tool_result", payload: { preview: "kết quả dài" }, truncated: true, createdAt: "2026-12-24T03:00:06.000Z" },
  { seq: 4, kind: "cost", payload: { totalUsdMicros: 125_000 }, truncated: false, createdAt: "2026-12-24T03:00:07.000Z" },
  { seq: 5, kind: "turn", payload: { turn: 2, maxTurns: 30 }, truncated: false, createdAt: "2026-12-24T03:00:08.000Z" },
];

const approval = (over: Partial<RunToolApproval>): RunToolApproval => ({
  id: "c0000000-0000-4000-a000-000000000001",
  runId: RUN_ID,
  projectSlug: "proj-alpha",
  taskNumber: 7,
  tool: "Bash",
  inputSummary: "npm test",
  status: "pending",
  requestedAt: "2026-12-24T03:00:10.000Z",
  expiresAt: "2026-12-24T03:30:10.000Z",
  decidedByGithubUserId: null,
  decidedAt: null,
  note: null,
  ...over,
});

describe("AgentTimeline (SDK-2a)", () => {
  it("renders events in order with kind labels, truncation flag and org-timezone times; payload text is escaped", () => {
    const html = renderToStaticMarkup(createElement(AgentTimeline, { events, timezone: "Asia/Ho_Chi_Minh" }));
    expect(html.indexOf("#1")).toBeLessThan(html.indexOf("#2"));
    expect(html).toContain("Agent trả lời");
    expect(html).toContain("Gọi tool");
    expect(html).toContain("đã cắt bớt");
    expect(html).toContain("Bash: &lt;script&gt;");
    expect(html).not.toContain("<script>");
    // 03:00 UTC = 10:00 in Asia/Ho_Chi_Minh
    expect(html).toContain("10:00:00");
  });

  it("shows an empty state", () => {
    expect(renderToStaticMarkup(createElement(AgentTimeline, { events: [] }))).toContain("Chưa có sự kiện nào");
  });
});

describe("ApprovalQueue (SDK-2a)", () => {
  it("shows Allow/Deny only to users who may decide", () => {
    const items = [approval({}), approval({ id: "c0000000-0000-4000-a000-000000000002", status: "expired", note: "timeout", decidedAt: "2026-12-24T03:31:00.000Z" })];
    const allowed = renderToStaticMarkup(createElement(ApprovalQueue, { runId: RUN_ID, approvals: items, canDecide: true }));
    expect(allowed).toContain("Chờ duyệt (1)");
    expect(allowed).toContain("Cho phép");
    expect(allowed).toContain("Từ chối");
    expect(allowed).toContain("npm test");
    expect(allowed).toContain("Hết hạn (coi như từ chối)");
    expect(allowed).toContain("quá 30 phút không ai quyết định");

    const readOnly = renderToStaticMarkup(createElement(ApprovalQueue, { runId: RUN_ID, approvals: items, canDecide: false }));
    expect(readOnly).not.toContain("Cho phép");
    expect(readOnly).not.toContain("Từ chối</button>");
    expect(readOnly).toContain("Chỉ maintainer của dự án được quyết định.");
  });

  it("shows an empty queue", () => {
    const html = renderToStaticMarkup(createElement(ApprovalQueue, { runId: RUN_ID, approvals: [], canDecide: true }));
    expect(html).toContain("Chờ duyệt (0)");
    expect(html).toContain("Không có lệnh tool nào chờ duyệt.");
  });
});

describe("AgentPanel (SDK-2a)", () => {
  it("renders cumulative cost, turns, queue and timeline", () => {
    const html = renderToStaticMarkup(
      createElement(AgentPanel, { runId: RUN_ID, initialEvents: events, initialApprovals: [approval({})], canDecide: false, live: false }),
    );
    expect(html).toContain("Theo dõi agent");
    expect(html).toContain("0.125 USD");
    expect(html).toContain("2 / 30");
    expect(html).toContain("Đã dừng cập nhật");
    expect(html).toContain("Bắt đầu đọc repo");
    expect(html).not.toContain("Cho phép");
  });
});

describe("AgentPanel for remote_coding (RUN-PROGRESS-1)", () => {
  const at = "2026-12-24T03:00:00.000Z";
  const milestones: RunEvent[] = [
    { milestone: "repo_prepared" },
    { milestone: "agent_started" },
    { milestone: "patch_ready" },
    { milestone: "tests_started" },
    { milestone: "tests_finished", exitCode: 1 },
    { milestone: "tests_finished", exitCode: null },
    { milestone: "push_done" },
  ].map((payload, i) => ({ seq: i + 1, kind: "turn", payload, truncated: false, createdAt: at }));
  const render = (initialEvents: RunEvent[], live = false) =>
    renderToStaticMarkup(
      createElement(AgentPanel, { runId: RUN_ID, variant: "progress", initialEvents, initialApprovals: [], canDecide: true, live }),
    );

  it("shows the milestones in Vietnamese, without cost, turns or the approval queue", () => {
    const html = render(milestones);
    for (const text of [
      "Tiến trình lượt chạy",
      "Đã chuẩn bị repo",
      "Agent bắt đầu viết patch",
      "Patch đã sẵn sàng",
      "Bắt đầu chạy test",
      "Test đã chạy xong, mã thoát 1",
      "Test dừng mà không có mã thoát",
      "Đã push branch",
      "Đã dừng cập nhật",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Lượt</");
    expect(html).not.toContain("agent-cost");
    expect(html).not.toContain("agent-turns");
    expect(html).not.toContain("Chờ duyệt");
    expect(html).not.toContain("milestone");
  });

  it("has its own empty state and live mode", () => {
    const html = render([], true);
    expect(html).toContain("Chưa có mốc nào.");
    expect(html).toContain("Đang cập nhật trực tiếp");
  });

  it("milestones never change the turn counter", () => {
    expect(agentCounters(milestones)).toEqual({ costUsdMicros: null, turn: null, maxTurns: null });
  });
});

describe("ToolApprovalInbox (SDK-2a)", () => {
  it("links each pending approval to its run page", () => {
    const html = renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [approval({})] }));
    expect(html).toContain(`href="/runs/${RUN_ID}"`);
    expect(html).toContain("proj-alpha");
    expect(html).toContain("#7");
    expect(renderToStaticMarkup(createElement(ToolApprovalInbox, { items: [] }))).toContain("Không có lệnh tool nào chờ duyệt.");
  });
});
