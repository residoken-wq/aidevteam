/**
 * SDK-1: reads token usage from an Anthropic Messages SSE stream while the bytes are passed through unchanged.
 *
 * Per the streaming docs (https://platform.claude.com/docs/en/build-with-claude/streaming): `message_start` carries
 * `message.model` and `message.usage`; the `usage` in `message_delta` is cumulative and may repeat input/cache fields,
 * so a field present in a later event replaces the earlier value. An `error` event or a stream without
 * `message_stop` is treated as failed. Content is never kept: only the usage numbers and the model id.
 */
export interface StreamUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export interface SseUsageResult {
  model: string | null;
  messageId: string | null;
  usage: StreamUsage | null;
  completed: boolean;
  errored: boolean;
}

/** A data line longer than this is skipped (content deltas can be large; usage events are small). */
const MAX_PARSED_LINE_CHARS = 64 * 1024;

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

export function readUsage(raw: unknown, base: StreamUsage | null): StreamUsage | null {
  if (typeof raw !== "object" || raw === null) return base;
  const u = raw as Record<string, unknown>;
  const next: StreamUsage = base ? { ...base } : { inputTokens: 0, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null };
  const input = nonNegInt(u.input_tokens);
  const output = nonNegInt(u.output_tokens);
  const cacheRead = nonNegInt(u.cache_read_input_tokens);
  const cacheWrite = nonNegInt(u.cache_creation_input_tokens);
  if (input !== null) next.inputTokens = input;
  if (output !== null) next.outputTokens = output;
  if (cacheRead !== null) next.cacheReadTokens = cacheRead;
  if (cacheWrite !== null) next.cacheWriteTokens = cacheWrite;
  return next;
}

export class SseUsageTracker {
  private readonly decoder = new TextDecoder();
  private buffer = "";
  private skippingLine = false;
  private readonly state: SseUsageResult = { model: null, messageId: null, usage: null, completed: false, errored: false };

  push(chunk: Uint8Array): void {
    this.consume(this.decoder.decode(chunk, { stream: true }));
  }

  finish(): SseUsageResult {
    this.consume(this.decoder.decode());
    if (this.buffer.length > 0) this.line(this.buffer);
    this.buffer = "";
    return { ...this.state, usage: this.state.usage ? { ...this.state.usage } : null };
  }

  private consume(text: string): void {
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl < 0) break;
      const piece = text.slice(start, nl);
      start = nl + 1;
      if (this.skippingLine) {
        this.skippingLine = false;
        this.buffer = "";
        continue;
      }
      this.line(this.buffer + piece);
      this.buffer = "";
    }
    if (!this.skippingLine) {
      this.buffer += text.slice(start);
      if (this.buffer.length > MAX_PARSED_LINE_CHARS) {
        this.buffer = "";
        this.skippingLine = true;
      }
    }
  }

  private line(rawLine: string): void {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line.startsWith("data:") || line.length > MAX_PARSED_LINE_CHARS) return;
    let evt: unknown;
    try {
      evt = JSON.parse(line.slice(5).trim());
    } catch {
      return;
    }
    if (typeof evt !== "object" || evt === null) return;
    const e = evt as Record<string, unknown>;
    switch (e.type) {
      case "message_start": {
        const msg = (typeof e.message === "object" && e.message !== null ? e.message : {}) as Record<string, unknown>;
        if (typeof msg.model === "string") this.state.model = msg.model.slice(0, 100);
        if (typeof msg.id === "string") this.state.messageId = msg.id.slice(0, 200);
        this.state.usage = readUsage(msg.usage, this.state.usage);
        break;
      }
      case "message_delta":
        this.state.usage = readUsage(e.usage, this.state.usage);
        break;
      case "message_stop":
        this.state.completed = true;
        break;
      case "error":
        this.state.errored = true;
        break;
      default:
        break;
    }
  }
}
