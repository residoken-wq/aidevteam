import { execFile, spawn } from "node:child_process";
import { isValidAgySettingsPath } from "./config.mjs";
import { redactText } from "./redact.mjs";

const MAX_PROMPT_LENGTH = 20_000;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const TIMEOUT_RE = /^[1-9][0-9]{0,3}[smh]$/;
const SHA_40_RE = /^[0-9a-f]{40}$/i;
export const DEFAULT_AGY_MAX_BYTES = 5 * 1024 * 1024;

// Mirrors packages/worker-runtime/src/agy/env.ts (CLAUDE.md §6.2-1, §9).
export const AGY_ENV_ALLOWLIST = Object.freeze([
  "PATH",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "LANG",
  "LC_ALL",
  "TZ",
]);

const AUTH_ERROR_RE =
  /(unauthenticated|unauthorized|not logged in|login required|invalid[_ ]api[_ ]key|authentication[_ ]failed|\b401\b)/i;
const QUOTA_ERROR_RE =
  /(quota[_ ]exceeded|insufficient[_ ]quota|resource_exhausted|rate[_ ]limit|too many requests|exhausted your capacity|\b429\b)/i;

/**
 * Builds the validated argv array for agy CLI matching packages/worker-runtime/src/agy/argv.ts.
 */
export function buildAgyArgv({ prompt, model, settingsPath, timeout }) {
  if (
    typeof prompt !== "string" ||
    prompt.length < 1 ||
    prompt.length > MAX_PROMPT_LENGTH ||
    prompt.includes("\0") ||
    prompt.startsWith("-")
  ) {
    throw new Error("Invalid agy prompt");
  }
  if (typeof model !== "string" || !MODEL_RE.test(model)) {
    throw new Error("Invalid agy model");
  }
  if (!isValidAgySettingsPath(settingsPath)) {
    throw new Error("Invalid agy settings path");
  }
  if (typeof timeout !== "string" || !TIMEOUT_RE.test(timeout)) {
    throw new Error("Invalid agy timeout");
  }

  return [
    "-p",
    prompt,
    "--model",
    model,
    "--settings",
    settingsPath,
    "--output-format",
    "stream-json",
    "--print-timeout",
    timeout,
  ];
}

export function buildAgyEnv(source) {
  const out = {};
  for (const key of AGY_ENV_ALLOWLIST) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const val = source[key];
    if (typeof val !== "string" || val.includes("\0")) continue;
    out[key] = val;
  }
  return out;
}

/**
 * Classifies a failed agy run. Only stderr and the final stdout event count: the stream-json transcript quotes
 * source code and test output, where words such as "401" or "unauthorized" are normal. Quota wins over auth because
 * waiting is recoverable, blocking is not.
 */
export function classifyAgyFailure({ exitCode, stdout, stderr }) {
  if (exitCode === 0) return { authError: false, quotaError: false };
  const lastEvent = String(stdout ?? "").trimEnd().split(/\r?\n/).pop() ?? "";
  const text = `${String(stderr ?? "")}\n${lastEvent}`;
  const quotaError = QUOTA_ERROR_RE.test(text);
  return { quotaError, authError: !quotaError && AUTH_ERROR_RE.test(text) };
}

export function killProcessTree(pid, { platform = process.platform, execFileImpl = execFile } = {}) {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return;
  if (platform === "win32") {
    execFileImpl("taskkill", ["/T", "/F", "/PID", String(pid)], {
      shell: false,
      windowsHide: true,
    }, () => {});
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Process already exited.
    }
  }
}

/**
 * Runs agy with argv array, shell: false, allowlisted env, timeout process-tree kill, and output size cap.
 */
export async function runAgy({
  agyBin,
  prompt,
  model,
  settingsPath,
  timeoutMinutes = 120,
  cwd,
  sourceEnv = process.env,
  spawnImpl = spawn,
  timeoutMsOverride = null,
  maxOutputBytes = DEFAULT_AGY_MAX_BYTES,
  extraSecrets = [],
}) {
  const timeoutArg = `${timeoutMinutes}m`;
  const argv = buildAgyArgv({ prompt, model, settingsPath, timeout: timeoutArg });
  const env = buildAgyEnv(sourceEnv);
  const timeoutMs = timeoutMsOverride ?? timeoutMinutes * 60 * 1000;
  const startMs = Date.now();

  return await new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let outputTooLarge = false;
    let totalBytes = 0;
    const stdoutChunks = [];
    const stderrChunks = [];

    const child = spawnImpl(agyBin, argv, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        killProcessTree(child.pid);
      }
    }, timeoutMs);

    function appendChunk(target, chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > maxOutputBytes) {
        if (!outputTooLarge) {
          outputTooLarge = true;
          if (child.pid) {
            killProcessTree(child.pid);
          }
        }
        return;
      }
      target.push(buf);
    }

    child.stdout?.on("data", (c) => appendChunk(stdoutChunks, c));
    child.stderr?.on("data", (c) => appendChunk(stderrChunks, c));

    child.on("error", (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(new Error(`Failed to start agy: ${redactText(err.message, extraSecrets)}`));
    });

    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const stdout = redactText(Buffer.concat(stdoutChunks).toString("utf8"), extraSecrets);
      const stderr = redactText(Buffer.concat(stderrChunks).toString("utf8"), extraSecrets);
      const { authError, quotaError } = classifyAgyFailure({ exitCode, stdout, stderr });
      resolve({
        exitCode,
        signal,
        timedOut,
        outputTooLarge,
        authError,
        quotaError,
        authOrQuotaError: authError || quotaError,
        durationMs: Date.now() - startMs,
        stdoutPreview: stdout.slice(-2000),
        stderrPreview: stderr.slice(-2000),
      });
    });
  });
}

/**
 * Validates the agent status JSON file fail-closed against expected task, branch, and HEAD SHA.
 */
export function validateStatusJson({
  rawText,
  expectedTaskId,
  expectedBranch,
  expectedHeadSha,
}) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { valid: false, reason: "Status file is not valid JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, reason: "Status JSON must be an object" };
  }
  if (parsed.task !== expectedTaskId) {
    return { valid: false, reason: `Status task mismatch: ${String(parsed.task)} !== ${expectedTaskId}` };
  }
  if (parsed.branch !== expectedBranch) {
    return { valid: false, reason: `Status branch mismatch: ${String(parsed.branch)} !== ${expectedBranch}` };
  }

  const baseStatus = {
    task: parsed.task,
    state: parsed.state,
    branch: parsed.branch,
    summary: typeof parsed.summary === "string" ? parsed.summary : "",
    ac: Array.isArray(parsed.ac) ? parsed.ac : [],
    checks: Array.isArray(parsed.checks) ? parsed.checks : [],
    questions: Array.isArray(parsed.questions) ? parsed.questions : [],
    notes: typeof parsed.notes === "string" ? parsed.notes : "",
  };

  if (parsed.state === "blocked" || parsed.state === "failed") {
    return {
      valid: false,
      agentReported: true,
      reason: baseStatus.summary
        ? `Agent reported '${parsed.state}': ${baseStatus.summary}`
        : `Agent reported state '${parsed.state}'`,
      status: {
        ...baseStatus,
        commit: typeof parsed.commit === "string" && SHA_40_RE.test(parsed.commit)
          ? parsed.commit.toLowerCase()
          : null,
      },
    };
  }
  if (parsed.state !== "done") {
    return { valid: false, reason: `Status state is '${String(parsed.state)}', expected 'done'` };
  }
  if (typeof parsed.commit !== "string" || !SHA_40_RE.test(parsed.commit)) {
    return { valid: false, reason: "Status commit must be a 40-char hex SHA" };
  }
  if (parsed.commit.toLowerCase() !== expectedHeadSha.toLowerCase()) {
    return { valid: false, reason: `Status commit ${parsed.commit} does not match HEAD ${expectedHeadSha}` };
  }

  return {
    valid: true,
    status: {
      ...baseStatus,
      commit: parsed.commit.toLowerCase(),
    },
  };
}
