import path from "node:path";
import { AgyContractError } from "./gate";

export interface AgyArgvOptions {
  prompt: string;
  model: string;
  settingsPath: string;
  timeout: string;
}

const MAX_PROMPT_LENGTH = 20_000;
const MODEL_REGEX = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const TIMEOUT_REGEX = /^[1-9][0-9]{0,3}[smh]$/;

function isValidSettingsPath(settingsPath: string): boolean {
  if (typeof settingsPath !== "string" || settingsPath.length === 0) return false;
  if (settingsPath.includes("\0")) return false;
  if (settingsPath.includes("..")) return false;
  if (settingsPath.startsWith("/") || settingsPath.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(settingsPath)) return false;
  if (path.posix.isAbsolute(settingsPath) || path.win32.isAbsolute(settingsPath)) return false;
  if (!settingsPath.endsWith(".json")) return false;
  return true;
}

/**
 * Builds the validated argv array for agy CLI in observed flag order:
 * -p <prompt> --model <model> --settings <path> --output-format stream-json --print-timeout <N[smh]>
 * Unverified flags (--disable-slash-commands, --conversation) are intentionally omitted.
 */
export function buildAgyArgv(opts: AgyArgvOptions): string[] {
  if (
    typeof opts.prompt !== "string" ||
    opts.prompt.length < 1 ||
    opts.prompt.length > MAX_PROMPT_LENGTH ||
    opts.prompt.includes("\0") ||
    opts.prompt.startsWith("-")
  ) {
    throw new AgyContractError(
      "invalid_prompt",
      "prompt must be 1..20000 chars, contain no NUL bytes, and not start with '-'",
    );
  }

  if (typeof opts.model !== "string" || !MODEL_REGEX.test(opts.model)) {
    throw new AgyContractError(
      "invalid_model",
      "model must match ^[a-z0-9][a-z0-9.-]{0,63}$",
    );
  }

  if (!isValidSettingsPath(opts.settingsPath)) {
    throw new AgyContractError(
      "invalid_settings_path",
      "settingsPath must be a relative .json path without traversal or NUL bytes",
    );
  }

  if (typeof opts.timeout !== "string" || !TIMEOUT_REGEX.test(opts.timeout)) {
    throw new AgyContractError(
      "invalid_timeout",
      "timeout must match ^[1-9][0-9]{0,3}[smh]$",
    );
  }

  return [
    "-p",
    opts.prompt,
    "--model",
    opts.model,
    "--settings",
    opts.settingsPath,
    "--output-format",
    "stream-json",
    "--print-timeout",
    opts.timeout,
  ];
}
