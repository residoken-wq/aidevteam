import {
  RunEventCostPayloadSchema,
  RunEventTurnPayloadSchema,
  RunMilestonePayloadSchema,
  RUN_MILESTONE_EVENT_KIND,
  type RunEvent,
  type RunEventKind,
  type RunMilestone,
  type RunMilestonePayload,
  type RunToolApproval,
  type ToolApprovalStatus,
} from "@aidevteam/contracts";

/** SDK-2a (ADR-013 §2.5, §2.6): pure helpers for the agent timeline and the tool approval queue. */

export const TOOL_APPROVAL_DECIDE_PERMISSION = "run_tool_approval:decide";

export const EVENT_KIND_LABELS: Record<RunEventKind, string> = {
  assistant_text: "Agent trả lời",
  tool_call: "Gọi tool",
  tool_result: "Kết quả tool",
  approval_requested: "Xin duyệt tool",
  approval_decided: "Đã có quyết định",
  cost: "Chi phí",
  turn: "Lượt",
  finished: "Kết thúc",
};

/** RUN-PROGRESS-1: fixed text of each remote_coding milestone. */
export const MILESTONE_LABELS: Record<RunMilestone, string> = {
  repo_prepared: "Đã chuẩn bị repo",
  agent_started: "Agent bắt đầu viết patch",
  patch_ready: "Patch đã sẵn sàng (đã commit trên branch của lượt chạy)",
  tests_started: "Bắt đầu chạy test",
  tests_finished: "Test đã chạy xong",
  push_done: "Đã push branch của lượt chạy",
};

/** The milestone carried by an event, or null for an ordinary agent event. */
export function eventMilestone(event: RunEvent): RunMilestonePayload | null {
  if (event.kind !== RUN_MILESTONE_EVENT_KIND) return null;
  const m = RunMilestonePayloadSchema.safeParse(event.payload);
  return m.success ? m.data : null;
}

export function eventLabel(event: RunEvent): string {
  return eventMilestone(event) ? "Tiến trình" : (EVENT_KIND_LABELS[event.kind] ?? event.kind);
}

function milestoneText(m: RunMilestonePayload): string {
  if (m.milestone !== "tests_finished") return MILESTONE_LABELS[m.milestone];
  return m.exitCode === null
    ? "Test dừng mà không có mã thoát (quá giờ hoặc lỗi sandbox)"
    : `${MILESTONE_LABELS.tests_finished}, mã thoát ${m.exitCode}`;
}

export const APPROVAL_STATUS_LABELS: Record<ToolApprovalStatus, string> = {
  pending: "Chờ duyệt",
  allowed: "Đã cho phép",
  denied: "Đã từ chối",
  expired: "Hết hạn (coi như từ chối)",
};

export const APPROVAL_NOTE_LABELS: Record<string, string> = {
  timeout: "quá 30 phút không ai quyết định",
  run_cancelled: "lượt chạy đã bị huỷ",
  run_interrupted: "lượt chạy bị gián đoạn",
  run_finished: "lượt chạy đã kết thúc",
  lease_lost: "worker mất quyền giữ lượt chạy",
};

/** Merge newly received events into the list: dedupe by seq, keep seq order, cap the list kept in the page. */
export function mergeEvents(existing: readonly RunEvent[], incoming: readonly RunEvent[], max = 1000): RunEvent[] {
  const bySeq = new Map<number, RunEvent>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) if (!bySeq.has(e.seq)) bySeq.set(e.seq, e);
  const out = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  return out.length > max ? out.slice(out.length - max) : out;
}

export function lastSeq(events: readonly RunEvent[]): number {
  return events.length ? events[events.length - 1]!.seq : 0;
}

const PREVIEW_MAX = 300;

/** One-line text preview of an event payload (already redacted by the api); never rendered as HTML. */
export function eventPreview(event: RunEvent): string {
  const milestone = eventMilestone(event);
  if (milestone) return milestoneText(milestone);
  const p = event.payload;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = p[k];
      if (typeof v === "string" && v.trim()) return v;
    }
    return null;
  };
  let text: string;
  if (event.kind === "cost") {
    const c = RunEventCostPayloadSchema.safeParse(p);
    text = c.success ? formatUsdMicros(c.data.totalUsdMicros) : JSON.stringify(p);
  } else if (event.kind === "turn") {
    const t = RunEventTurnPayloadSchema.safeParse(p);
    text = t.success ? (t.data.maxTurns ? `${t.data.turn}/${t.data.maxTurns}` : String(t.data.turn)) : JSON.stringify(p);
  } else {
    text = pick("text", "summary", "tool", "status", "preview") ?? JSON.stringify(p);
    if (event.kind === "tool_call" && typeof p.tool === "string" && typeof p.summary === "string") text = `${p.tool}: ${p.summary}`;
  }
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > PREVIEW_MAX ? `${oneLine.slice(0, PREVIEW_MAX)}…` : oneLine;
}

export function formatUsdMicros(micros: number): string {
  return `${(micros / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })} USD`;
}

/** Cumulative cost (latest `cost` event) and turns (latest `turn` event), if the run sent them. */
export function agentCounters(events: readonly RunEvent[]): { costUsdMicros: number | null; turn: number | null; maxTurns: number | null } {
  let costUsdMicros: number | null = null;
  let turn: number | null = null;
  let maxTurns: number | null = null;
  for (const e of events) {
    if (e.kind === "cost") {
      const c = RunEventCostPayloadSchema.safeParse(e.payload);
      if (c.success) costUsdMicros = c.data.totalUsdMicros;
    } else if (e.kind === "turn") {
      const t = RunEventTurnPayloadSchema.safeParse(e.payload);
      if (t.success) {
        turn = t.data.turn;
        maxTurns = t.data.maxTurns ?? maxTurns;
      }
    }
  }
  return { costUsdMicros, turn, maxTurns };
}

export function pendingApprovals(items: readonly RunToolApproval[]): RunToolApproval[] {
  return items.filter((a) => a.status === "pending").sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
}

export function approvalNoteText(note: string | null): string | null {
  if (!note) return null;
  return APPROVAL_NOTE_LABELS[note] ?? note;
}

/** Whole minutes left before a pending approval expires (0 when already due). */
export function minutesLeft(expiresAt: string, now: Date = new Date()): number {
  const ms = Date.parse(expiresAt) - now.getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 60_000) : 0;
}

/** SSE `data:` lines are JSON produced by the api; anything else is ignored. */
export function parseStreamEvent(data: string): RunEvent | null {
  try {
    const v = JSON.parse(data) as Partial<RunEvent>;
    if (typeof v?.seq === "number" && typeof v.kind === "string" && v.payload && typeof v.payload === "object") return v as RunEvent;
  } catch {
    /* ignore */
  }
  return null;
}
