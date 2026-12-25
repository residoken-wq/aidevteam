import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  isDenylistedPath,
  isProtectedDiffPath,
  isValidCodingPath,
  matchesAnyPathGlob,
  redact,
  TOOL_APPROVAL_INPUT_SUMMARY_MAX,
  type TaskContract,
} from "@aidevteam/contracts";
import { assertAgentEnv } from "./env";

/**
 * SDK-2b (ADR-013 §2.3, §2.4): query options builder, tool allowlist verification, and tool permission policy.
 */

export const SDK_AGENT_ALLOWED_TOOLS = Object.freeze(["Read", "Edit", "Write", "Glob", "Grep", "Bash"] as const);

export const SDK_AGENT_DISALLOWED_TOOLS = Object.freeze([
  "WebFetch",
  "WebSearch",
  "Agent",
  "Task",
  "ListAgents",
  "SendMessage",
  "Workflow",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
  "ToolSearch",
  "Skill",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
  "NotebookEdit",
  "ReportFindings",
  "PushNotification",
  "PowerShell",
] as const);

export const DEFAULT_SDK_AGENT_MAX_TURNS = 40;

const ALLOWED_TOOL_SET = new Set<string>(SDK_AGENT_ALLOWED_TOOLS);
const FORBIDDEN_SHELL_METACHARS = /[;&|`$<>()\n\r\0\\#]/;

export type SdkPermissionResult =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message: string; interrupt?: boolean };

export type SdkCanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: { signal: AbortSignal; decisionReason?: string },
) => Promise<SdkPermissionResult>;

export const DEFAULT_SDK_AGENT_EXECUTABLE_PATH = "/usr/local/bin/claude";

export interface SdkSpawnOptions {
  command: string;
  args: string[];
  cwd?: string;
  env: {
    [envVar: string]: string | undefined;
  };
  signal: AbortSignal;
}

export interface SdkSpawnedProcess {
  stdin: Writable;
  stdout: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode?: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: "error", listener: (error: Error) => void): void;
}

export type SdkSpawnClaudeCodeProcess = (options: SdkSpawnOptions) => SdkSpawnedProcess;

export interface SdkQueryOptions {
  cwd: string;
  settingSources: [];
  env: Record<string, string>;
  permissionMode: "default";
  tools: string[];
  disallowedTools: string[];
  canUseTool: SdkCanUseTool;
  maxTurns: number;
  maxBudgetUsd?: number;
  persistSession: false;
  model?: string;
  abortController?: AbortController;
  stderr?: (data: string) => void;
  pathToClaudeCodeExecutable: string;
  spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess;
}

export interface BuildQueryOptionsInput {
  worktreePath: string;
  env: Record<string, string | undefined>;
  canUseTool: SdkCanUseTool;
  maxTurns?: number | null;
  maxBudgetUsd?: number | null;
  model?: string | null;
  abortController?: AbortController;
  stderr?: (data: string) => void;
  pathToClaudeCodeExecutable?: string;
  spawnClaudeCodeProcess: SdkSpawnClaudeCodeProcess;
}

export function buildQueryOptions(input: BuildQueryOptionsInput): SdkQueryOptions {
  if (!input.worktreePath || !path.isAbsolute(input.worktreePath)) {
    throw new Error("buildQueryOptions requires an absolute worktreePath");
  }
  if (typeof input.spawnClaudeCodeProcess !== "function") {
    throw new Error("buildQueryOptions requires spawnClaudeCodeProcess (direct host spawn is forbidden)");
  }
  const executablePath = input.pathToClaudeCodeExecutable ?? DEFAULT_SDK_AGENT_EXECUTABLE_PATH;
  if (!executablePath.startsWith("/") || executablePath.includes("\0") || executablePath.split("/").includes("..")) {
    throw new Error("buildQueryOptions requires an absolute POSIX pathToClaudeCodeExecutable");
  }
  const validatedEnv = assertAgentEnv(input.env);
  const rawMaxTurns = input.maxTurns ?? DEFAULT_SDK_AGENT_MAX_TURNS;
  if (!Number.isInteger(rawMaxTurns) || rawMaxTurns < 1 || rawMaxTurns > 500) {
    throw new Error("maxTurns must be an integer between 1 and 500");
  }

  const options: SdkQueryOptions = {
    cwd: input.worktreePath,
    settingSources: [],
    env: validatedEnv,
    permissionMode: "default",
    tools: [...SDK_AGENT_ALLOWED_TOOLS],
    disallowedTools: [...SDK_AGENT_DISALLOWED_TOOLS],
    canUseTool: input.canUseTool,
    maxTurns: rawMaxTurns,
    persistSession: false,
    pathToClaudeCodeExecutable: executablePath,
    spawnClaudeCodeProcess: input.spawnClaudeCodeProcess,
  };

  if (input.maxBudgetUsd !== undefined && input.maxBudgetUsd !== null) {
    if (!Number.isFinite(input.maxBudgetUsd) || input.maxBudgetUsd <= 0) {
      throw new Error("maxBudgetUsd must be a positive finite number");
    }
    options.maxBudgetUsd = input.maxBudgetUsd;
  }
  if (input.model !== undefined && input.model !== null && input.model.trim() !== "") {
    options.model = input.model.trim();
  }
  if (input.abortController) {
    options.abortController = input.abortController;
  }
  if (input.stderr) {
    options.stderr = input.stderr;
  }

  return options;
}

export interface InitToolsCheckResult {
  ok: boolean;
  errorCode: "sdk_tool_policy_violation" | null;
  unexpectedTools: string[];
}

/**
 * ADR-013 §2.3: verifies `system.init.tools` contains only tools from `SDK_AGENT_ALLOWED_TOOLS`.
 */
export function checkInitTools(tools: unknown): InitToolsCheckResult {
  if (!Array.isArray(tools)) {
    return { ok: false, errorCode: "sdk_tool_policy_violation", unexpectedTools: [] };
  }
  const unexpectedTools: string[] = [];
  for (const t of tools) {
    if (typeof t !== "string" || !ALLOWED_TOOL_SET.has(t)) {
      unexpectedTools.push(typeof t === "string" ? t : String(t));
    }
  }
  if (unexpectedTools.length > 0) {
    return { ok: false, errorCode: "sdk_tool_policy_violation", unexpectedTools };
  }
  return { ok: true, errorCode: null, unexpectedTools: [] };
}

export type ResolvedWorktreePath =
  | { ok: true; relativePath: string; resolvedPath: string }
  | { ok: false; reason: string };

function isRelativeInside(root: string, target: string): { inside: boolean; rel: string } {
  const normRoot = process.platform === "win32" ? root.toLowerCase() : root;
  const normTarget = process.platform === "win32" ? target.toLowerCase() : target;
  const rel = path.relative(normRoot, normTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { inside: false, rel };
  }
  // Keep original casing from target relative to root for glob matching.
  const exactRel = path.relative(root, target).replace(/\\/g, "/");
  return { inside: true, rel: exactRel };
}

/**
 * Normalizes a target path and guarantees it stays within `worktreePath`:
 * - rejects null bytes and explicit `..` traversal segments;
 * - rejects lexical escapes outside `worktreePath`;
 * - rejects symlinks (including broken symlinks and symlinked ancestor dirs) whose realpath escapes `worktreePath`.
 */
export function resolveWorktreePath(
  worktreePath: string,
  rawTarget: string,
  options: { allowRoot?: boolean; containerWorkspacePath?: string } = {},
): ResolvedWorktreePath {
  if (typeof rawTarget !== "string" || rawTarget.trim() === "" || rawTarget.includes("\0")) {
    return { ok: false, reason: "invalid_path" };
  }
  if (rawTarget.split(/[/\\]/).includes("..")) {
    return { ok: false, reason: "path_traversal" };
  }

  let effectiveTarget = rawTarget;
  if (options.containerWorkspacePath) {
    const containerRoot = options.containerWorkspacePath.replace(/\/+$/, "");
    if (rawTarget === containerRoot || rawTarget === `${containerRoot}/`) {
      effectiveTarget = ".";
    } else if (rawTarget.startsWith(`${containerRoot}/`)) {
      effectiveTarget = rawTarget.slice(containerRoot.length + 1);
    }
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(worktreePath);
  } catch {
    return { ok: false, reason: "worktree_unavailable" };
  }

  const absRoot = path.resolve(worktreePath);
  const absTarget = path.isAbsolute(effectiveTarget) ? path.resolve(effectiveTarget) : path.resolve(absRoot, effectiveTarget);
  const lexical = isRelativeInside(absRoot, absTarget);
  if (!lexical.inside) {
    // Also check against realRoot in case rawTarget used realRoot directly (e.g. macOS /private/tmp vs /tmp).
    const lexicalReal = isRelativeInside(realRoot, absTarget);
    if (!lexicalReal.inside) {
      return { ok: false, reason: "outside_worktree" };
    }
  }

  const relFromBase = isRelativeInside(absRoot, absTarget).inside
    ? isRelativeInside(absRoot, absTarget).rel
    : isRelativeInside(realRoot, absTarget).rel;

  if (!options.allowRoot && relFromBase === "") {
    return { ok: false, reason: "worktree_root_not_allowed" };
  }

  // Walk down every segment from realRoot to check symlinks/broken symlinks and resolve realpath of existing parts.
  const segments = relFromBase === "" ? [] : relFromBase.split("/").filter(Boolean);
  let cursor = realRoot;

  for (let i = 0; i < segments.length; i++) {
    const nextPath = path.join(cursor, segments[i]!);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(nextPath);
    } catch {
      // Does not exist yet on disk; remaining segments are new paths under `cursor` (which is already verified).
      cursor = path.join(cursor, ...segments.slice(i));
      break;
    }

    if (st.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(nextPath);
      } catch {
        // Broken symlink: fail closed.
        return { ok: false, reason: "symlink_escape" };
      }
      const check = isRelativeInside(realRoot, realTarget);
      if (!check.inside) {
        return { ok: false, reason: "symlink_escape" };
      }
      cursor = realTarget;
    } else {
      cursor = nextPath;
    }
  }

  const finalCheck = isRelativeInside(realRoot, cursor);
  if (!finalCheck.inside) {
    return { ok: false, reason: "symlink_escape" };
  }
  if (!options.allowRoot && finalCheck.rel === "") {
    return { ok: false, reason: "worktree_root_not_allowed" };
  }

  return { ok: true, relativePath: finalCheck.rel, resolvedPath: cursor };
}

/**
 * Splits a shell-free command string into argv tokens. Rejects any shell metacharacter,
 * control character, or unmatched quote so only exact literal commands can match.
 */
function parseStrictCommandArgv(command: string): string[] | null {
  if (typeof command !== "string" || command.includes("\0")) return null;
  const trimmed = command.trim();
  if (!trimmed || FORBIDDEN_SHELL_METACHARS.test(trimmed)) return null;

  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) return null;
  if (inToken) tokens.push(current);
  return tokens.length > 0 ? tokens : null;
}

/**
 * Returns true iff `command` matches one of `contract.testCommands` verbatim without shell operators.
 */
export function isExactTestCommand(command: string, testCommands: readonly (readonly string[])[]): boolean {
  if (testCommands.length === 0) return false;
  const tokens = parseStrictCommandArgv(command);
  if (!tokens) return false;
  return testCommands.some(
    (expected) => expected.length === tokens.length && expected.every((part, idx) => part === tokens[idx]),
  );
}

export type ToolPolicyDecision =
  | { action: "allow" }
  | { action: "deny"; message: string }
  | { action: "ask"; tool: "Bash"; inputSummary: string; reason?: string };

export interface DecideToolUseInput {
  toolName: string;
  input: Record<string, unknown>;
  worktreePath: string;
  contract: Pick<TaskContract, "allowedPaths" | "forbiddenPaths" | "testCommands">;
  decisionReason?: string;
  containerWorkspacePath?: string;
}

function validateGlobPattern(pattern: unknown): boolean {
  if (typeof pattern !== "string" || pattern.trim() === "" || pattern.includes("\0")) return false;
  if (pattern.startsWith("/") || pattern.startsWith("\\") || /^[a-zA-Z]:/.test(pattern)) return false;
  if (pattern.split(/[/\\]/).includes("..")) return false;
  return true;
}

/**
 * ADR-013 §2.4 tool permission policy.
 */
export function decideToolUse(params: DecideToolUseInput): ToolPolicyDecision {
  const { toolName, input, worktreePath, contract, containerWorkspacePath } = params;

  if (toolName === "Read") {
    const filePath = input.file_path;
    if (typeof filePath !== "string") return { action: "deny", message: "Read requires file_path" };
    const resolved = resolveWorktreePath(worktreePath, filePath, { allowRoot: false, containerWorkspacePath });
    if (!resolved.ok) return { action: "deny", message: `Read denied: ${resolved.reason}` };
    return { action: "allow" };
  }

  if (toolName === "Glob") {
    if (!validateGlobPattern(input.pattern)) {
      return { action: "deny", message: "Glob denied: invalid pattern" };
    }
    if (input.path !== undefined) {
      if (typeof input.path !== "string") return { action: "deny", message: "Glob denied: invalid path" };
      const resolved = resolveWorktreePath(worktreePath, input.path, { allowRoot: true, containerWorkspacePath });
      if (!resolved.ok) return { action: "deny", message: `Glob denied: ${resolved.reason}` };
    }
    return { action: "allow" };
  }

  if (toolName === "Grep") {
    if (input.path !== undefined) {
      if (typeof input.path !== "string") return { action: "deny", message: "Grep denied: invalid path" };
      const resolved = resolveWorktreePath(worktreePath, input.path, { allowRoot: true, containerWorkspacePath });
      if (!resolved.ok) return { action: "deny", message: `Grep denied: ${resolved.reason}` };
    }
    return { action: "allow" };
  }

  if (toolName === "Edit" || toolName === "Write") {
    const filePath = input.file_path;
    if (typeof filePath !== "string") return { action: "deny", message: `${toolName} requires file_path` };
    const resolved = resolveWorktreePath(worktreePath, filePath, { allowRoot: false, containerWorkspacePath });
    if (!resolved.ok) return { action: "deny", message: `${toolName} denied: ${resolved.reason}` };

    const rel = resolved.relativePath;
    if (!isValidCodingPath(rel) || isDenylistedPath(rel) || isProtectedDiffPath(rel)) {
      return { action: "deny", message: `${toolName} denied: protected or forbidden path (${rel})` };
    }
    if (contract.allowedPaths.length === 0 || !matchesAnyPathGlob(rel, contract.allowedPaths)) {
      return { action: "deny", message: `${toolName} denied: path outside allowedPaths (${rel})` };
    }
    if (matchesAnyPathGlob(rel, contract.forbiddenPaths)) {
      return { action: "deny", message: `${toolName} denied: path matches forbiddenPaths (${rel})` };
    }
    return { action: "allow" };
  }

  if (toolName === "Bash") {
    const command = input.command;
    if (typeof command !== "string" || command.trim() === "" || command.includes("\0")) {
      return { action: "deny", message: "Bash denied: invalid command" };
    }
    if (isExactTestCommand(command, contract.testCommands)) {
      return { action: "allow" };
    }
    const inputSummary = redact(command).slice(0, TOOL_APPROVAL_INPUT_SUMMARY_MAX);
    const reason =
      typeof params.decisionReason === "string" && params.decisionReason.trim()
        ? redact(params.decisionReason).slice(0, 2000)
        : undefined;
    return { action: "ask", tool: "Bash", inputSummary, ...(reason ? { reason } : {}) };
  }

  return { action: "deny", message: `Tool "${toolName}" is not allowed by sdk_agent policy` };
}
