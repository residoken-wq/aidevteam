import {
  AgyResultPayload,
  AgyResultPayloadSchema,
  AgyUsage,
  RunStatus,
  redact,
} from "@aidevteam/contracts";
import { AgyStreamInvalidReason, AgyStreamParseResult } from "./stream";

export const AGY_RESPONSE_PREVIEW_MAX_CHARS = 2000;

export interface ClassifyAgyRunInput {
  exitCode: number | null;
  signal: NodeJS.Signals | string | null;
  timedOut: boolean;
  stream: AgyStreamParseResult;
}

export type AgyFailureReason =
  | "timed_out"
  | "killed_by_signal"
  | "nonzero_exit"
  | "stream_invalid"
  | "missing_result"
  | "result_not_success";

export type AgyRunClassification =
  | { status: Extract<RunStatus, "SUCCEEDED">; reason: "success" }
  | {
      status: Extract<RunStatus, "FAILED">;
      reason: AgyFailureReason;
      streamReason?: AgyStreamInvalidReason;
      streamLine?: number;
    };

/**
 * Classifies an AGY run outcome with strict fail-closed priority:
 * timed_out -> killed_by_signal -> nonzero_exit -> stream_invalid -> missing_result -> result_not_success -> SUCCEEDED.
 */
export function classifyAgyRun(input: ClassifyAgyRunInput): AgyRunClassification {
  if (input.timedOut) {
    return { status: "FAILED", reason: "timed_out" };
  }

  if (input.signal !== null && input.signal !== undefined && input.signal !== "") {
    return { status: "FAILED", reason: "killed_by_signal" };
  }

  if (input.exitCode !== 0) {
    return { status: "FAILED", reason: "nonzero_exit" };
  }

  if (!input.stream.ok) {
    if (input.stream.reason === "invalid_event") {
      return {
        status: "FAILED",
        reason: "stream_invalid",
        streamReason: input.stream.reason,
        streamLine: input.stream.line,
      };
    }
    return {
      status: "FAILED",
      reason: "stream_invalid",
      streamReason: input.stream.reason,
    };
  }

  if (input.stream.result === null) {
    return { status: "FAILED", reason: "missing_result" };
  }

  if (input.stream.result.status !== "SUCCESS") {
    return { status: "FAILED", reason: "result_not_success" };
  }

  return { status: "SUCCEEDED", reason: "success" };
}

export interface AgyResultSummary {
  status: string;
  durationSeconds: number;
  numTurns: number;
  usage: AgyUsage;
  responsePreview: string;
}

/**
 * Validates and summarizes a parsed AGY result payload.
 * Redacts sensitive patterns BEFORE truncating responsePreview to <= 2000 characters.
 */
export function summarizeAgyResult(result: AgyResultPayload): AgyResultSummary {
  const parsed = AgyResultPayloadSchema.parse(result);
  const redacted = redact(parsed.response);
  const responsePreview =
    redacted.length > AGY_RESPONSE_PREVIEW_MAX_CHARS
      ? redacted.slice(0, AGY_RESPONSE_PREVIEW_MAX_CHARS)
      : redacted;

  return {
    status: parsed.status,
    durationSeconds: parsed.duration_seconds,
    numTurns: parsed.num_turns,
    usage: parsed.usage,
    responsePreview,
  };
}
