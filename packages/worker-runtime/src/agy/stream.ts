import {
  AgyInitPayload,
  AgyResultPayload,
  AgyStreamEvent,
  AgyStreamEventSchema,
} from "@aidevteam/contracts";

export const DEFAULT_AGY_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB

export type AgyStreamInvalidReason =
  | "output_too_large"
  | "invalid_event"
  | "invalid_sequence";

export type AgyStreamParseResult =
  | {
      ok: true;
      conversationId: string;
      init: AgyInitPayload;
      steps: number;
      errorSteps: number;
      result: AgyResultPayload | null;
    }
  | {
      ok: false;
      reason: "output_too_large" | "invalid_sequence";
    }
  | {
      ok: false;
      reason: "invalid_event";
      line: number;
    };

export interface ParseAgyStreamOptions {
  maxBytes?: number;
}

/**
 * Parses AGY CLI stream-json (JSON Lines) output fail-closed:
 * - rejects payloads exceeding maxBytes before parsing;
 * - rejects any non-JSON or schema-invalid non-empty line with 1-based line number;
 * - enforces exactly one init at the beginning, at most one result at the end, and matching conversation_id.
 */
export function parseAgyStream(
  text: string,
  options: ParseAgyStreamOptions = {},
): AgyStreamParseResult {
  const maxBytes = options.maxBytes ?? DEFAULT_AGY_MAX_BYTES;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return { ok: false, reason: "output_too_large" };
  }

  const rawLines = text.split("\n");
  const events: AgyStreamEvent[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    const trimmed = rawLine.endsWith("\r") ? rawLine.slice(0, -1).trim() : rawLine.trim();
    if (trimmed === "") continue;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: "invalid_event", line: i + 1 };
    }

    const validated = AgyStreamEventSchema.safeParse(parsedJson);
    if (!validated.success) {
      return { ok: false, reason: "invalid_event", line: i + 1 };
    }

    events.push(validated.data);
  }

  if (events.length === 0) {
    return { ok: false, reason: "invalid_sequence" };
  }

  const first = events[0]!;
  if (first.event !== "init") {
    return { ok: false, reason: "invalid_sequence" };
  }

  const conversationId = first.conversation_id;
  let steps = 0;
  let errorSteps = 0;
  let result: AgyResultPayload | null = null;

  for (let idx = 1; idx < events.length; idx++) {
    const ev = events[idx]!;
    if (ev.event === "init") {
      return { ok: false, reason: "invalid_sequence" };
    }

    if (ev.event === "step_update") {
      if (ev.step_update.conversation_id !== conversationId) {
        return { ok: false, reason: "invalid_sequence" };
      }
      steps++;
      if (ev.step_update.state === "ERROR" || ev.step_update.step_type === "error_message") {
        errorSteps++;
      }
      continue;
    }

    // ev.event === "result": must appear at most once and only as the final event
    if (idx !== events.length - 1 || result !== null) {
      return { ok: false, reason: "invalid_sequence" };
    }
    if (ev.result.conversation_id !== conversationId) {
      return { ok: false, reason: "invalid_sequence" };
    }
    result = ev.result;
  }

  return {
    ok: true,
    conversationId,
    init: first.init,
    steps,
    errorSteps,
    result,
  };
}
