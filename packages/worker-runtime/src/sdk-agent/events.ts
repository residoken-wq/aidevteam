import {
  redactDeep,
  RUN_EVENT_MAX_PAYLOAD_BYTES,
  type RunEventKind,
} from "@aidevteam/contracts";

/**
 * SDK-2b (ADR-013 §2.6): converts SDK messages into redacted, 8 KB-bounded run events with monotonic `seq`.
 */

export interface PreparedRunEvent {
  seq: number;
  kind: RunEventKind;
  payload: Record<string, unknown>;
  truncated: boolean;
}

export interface SeqState {
  next: number;
}

export interface ToRunEventOptions {
  maxTurns?: number;
  maxPayloadBytes?: number;
}

/**
 * Redacts an event payload deeply and fits its JSON representation within `maxBytes` UTF-8 bytes.
 * Larger payloads are cut into `{ preview }` and marked `truncated: true`.
 */
export function fitEventPayload(
  payload: Record<string, unknown>,
  maxBytes: number = RUN_EVENT_MAX_PAYLOAD_BYTES,
): { payload: Record<string, unknown>; truncated: boolean } {
  const redacted = redactDeep(payload);
  const obj =
    redacted !== null && typeof redacted === "object" && !Array.isArray(redacted)
      ? (redacted as Record<string, unknown>)
      : {};
  const json = JSON.stringify(obj);
  if (Buffer.byteLength(json, "utf8") <= maxBytes) {
    return { payload: obj, truncated: false };
  }
  let budget = Math.max(16, maxBytes - 64);
  for (;;) {
    const preview = Buffer.from(json, "utf8")
      .subarray(0, budget)
      .toString("utf8")
      .replace(/\uFFFD+$/, "");
    const out = { preview };
    if (Buffer.byteLength(JSON.stringify(out), "utf8") <= maxBytes || budget <= 1) {
      return { payload: out, truncated: true };
    }
    budget = Math.floor(budget * 0.8);
  }
}

function takeSeq(seqOrState: number | SeqState): number {
  if (typeof seqOrState === "number") return seqOrState;
  const seq = seqOrState.next;
  seqOrState.next += 1;
  return seq;
}

function summarizeToolInput(toolName: string, input: unknown): string {
  if (input === null || typeof input !== "object") return "";
  const rec = input as Record<string, unknown>;
  if (typeof rec.command === "string") return rec.command;
  if (typeof rec.file_path === "string") return rec.file_path;
  if (typeof rec.pattern === "string") {
    return typeof rec.path === "string" ? `${rec.pattern} in ${rec.path}` : rec.pattern;
  }
  return `${toolName}(${JSON.stringify(rec)})`;
}

function extractToolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (item !== null && typeof item === "object" && typeof (item as { text?: unknown }).text === "string") {
          return (item as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return content === undefined || content === null ? "" : JSON.stringify(content);
}

/**
 * Converts a single SDK message into zero or more redacted, size-bounded run events with incrementing `seq`.
 */
export function toRunEvents(
  message: unknown,
  seqState: SeqState,
  options: ToRunEventOptions = {},
): PreparedRunEvent[] {
  if (message === null || typeof message !== "object") return [];
  const msg = message as Record<string, unknown>;
  const maxBytes = options.maxPayloadBytes ?? RUN_EVENT_MAX_PAYLOAD_BYTES;
  const out: PreparedRunEvent[] = [];

  const push = (kind: RunEventKind, payload: Record<string, unknown>) => {
    const fitted = fitEventPayload(payload, maxBytes);
    out.push({
      seq: takeSeq(seqState),
      kind,
      payload: fitted.payload,
      truncated: fitted.truncated,
    });
  };

  if (msg.type === "system" && msg.subtype === "init") {
    push("turn", {
      turn: 0,
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      ...(typeof msg.model === "string" ? { model: msg.model } : {}),
    });
    return out;
  }

  if (msg.type === "assistant") {
    const inner = msg.message as { content?: unknown } | undefined;
    const blocks = Array.isArray(inner?.content) ? inner.content : [];
    for (const rawBlock of blocks) {
      if (rawBlock === null || typeof rawBlock !== "object") continue;
      const block = rawBlock as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string" && block.text.trim().length > 0) {
        push("assistant_text", { text: block.text });
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        push("tool_call", {
          tool: block.name,
          ...(typeof block.id === "string" ? { toolUseId: block.id } : {}),
          summary: summarizeToolInput(block.name, block.input),
        });
      }
    }
    return out;
  }

  if (msg.type === "user") {
    const inner = msg.message as { content?: unknown } | undefined;
    const blocks = Array.isArray(inner?.content) ? inner.content : [];
    for (const rawBlock of blocks) {
      if (rawBlock === null || typeof rawBlock !== "object") continue;
      const block = rawBlock as Record<string, unknown>;
      if (block.type === "tool_result") {
        push("tool_result", {
          ...(typeof block.tool_use_id === "string" ? { toolUseId: block.tool_use_id } : {}),
          isError: Boolean(block.is_error),
          summary: extractToolResultText(block.content),
        });
      }
    }
    return out;
  }

  if (msg.type === "result") {
    if (typeof msg.num_turns === "number" && Number.isInteger(msg.num_turns) && msg.num_turns >= 0) {
      push("turn", {
        turn: msg.num_turns,
        ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      });
    }
    if (typeof msg.total_cost_usd === "number" && Number.isFinite(msg.total_cost_usd) && msg.total_cost_usd >= 0) {
      push("cost", {
        totalUsdMicros: Math.round(msg.total_cost_usd * 1_000_000),
      });
    }
    const summary =
      typeof msg.result === "string"
        ? msg.result
        : Array.isArray(msg.errors)
          ? msg.errors.map((e) => String(e)).join("; ")
          : "";
    push("finished", {
      status: msg.is_error ? "error" : typeof msg.subtype === "string" ? msg.subtype : "done",
      ...(typeof msg.subtype === "string" ? { subtype: msg.subtype } : {}),
      summary,
    });
    return out;
  }

  return out;
}

/**
 * Convenience single-event converter: returns the first event produced by `message` (or null),
 * advancing `seqOrState` when a `SeqState` is passed.
 */
export function toRunEvent(
  message: unknown,
  seqOrState: number | SeqState,
  options: ToRunEventOptions = {},
): PreparedRunEvent | null {
  const state: SeqState = typeof seqOrState === "number" ? { next: seqOrState } : seqOrState;
  const events = toRunEvents(message, state, options);
  return events[0] ?? null;
}
