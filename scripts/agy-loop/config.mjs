import fs from "node:fs";
import path from "node:path";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;

const ALLOWED_KEYS = new Set([
  "repo",
  "label",
  "allowedAuthorIds",
  "repoDir",
  "worktreeRoot",
  "stateDir",
  "tokenFile",
  "agyBin",
  "agyModel",
  "agySettings",
  "gitleaksBin",
  "taskTimeoutMinutes",
  "maxFixRounds",
]);

function assertNonEmptyString(value, name) {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    throw new Error(`Config field '${name}' must be a non-empty string without NUL bytes`);
  }
  return value;
}

export function isValidAgySettingsPath(settingsPath) {
  if (typeof settingsPath !== "string" || settingsPath.length === 0) return false;
  if (settingsPath.includes("\0") || settingsPath.includes("..")) return false;
  if (settingsPath.startsWith("/") || settingsPath.startsWith("\\")) return false;
  if (/^[a-zA-Z]:/.test(settingsPath)) return false;
  if (path.posix.isAbsolute(settingsPath) || path.win32.isAbsolute(settingsPath)) return false;
  if (!settingsPath.endsWith(".json")) return false;
  return true;
}

export function validateRepoSlug(repo) {
  if (typeof repo !== "string" || !REPO_SLUG_RE.test(repo)) {
    throw new Error("Config field 'repo' must match owner/name");
  }
  const [owner, name] = repo.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw new Error("Config field 'repo' contains invalid segment");
  }
  return repo;
}

/**
 * Strictly validates the poller JSON config. Unknown keys fail closed.
 */
export function validateConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Config must be a JSON object");
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Unknown config key: ${key}`);
    }
  }

  const repo = validateRepoSlug(raw.repo);
  const label = assertNonEmptyString(raw.label, "label");
  if (/[\r\n]/.test(label)) {
    throw new Error("Config field 'label' must be single-line");
  }

  if (!Array.isArray(raw.allowedAuthorIds) || raw.allowedAuthorIds.length === 0) {
    throw new Error("Config field 'allowedAuthorIds' must be a non-empty array of positive integers");
  }
  const allowedAuthorIds = [];
  const seenIds = new Set();
  for (const id of raw.allowedAuthorIds) {
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) {
      throw new Error("Config field 'allowedAuthorIds' must contain only positive safe integer numbers");
    }
    if (!seenIds.has(id)) {
      seenIds.add(id);
      allowedAuthorIds.push(id);
    }
  }

  const repoDir = assertNonEmptyString(raw.repoDir, "repoDir");
  const worktreeRoot = assertNonEmptyString(raw.worktreeRoot, "worktreeRoot");
  const stateDir = assertNonEmptyString(raw.stateDir, "stateDir");
  const tokenFile = assertNonEmptyString(raw.tokenFile, "tokenFile");
  const agyBin = assertNonEmptyString(raw.agyBin, "agyBin");
  const gitleaksBin = assertNonEmptyString(raw.gitleaksBin, "gitleaksBin");

  if (typeof raw.agyModel !== "string" || !MODEL_RE.test(raw.agyModel)) {
    throw new Error("Config field 'agyModel' must match ^[a-z0-9][a-z0-9.-]{0,63}$");
  }

  if (!isValidAgySettingsPath(raw.agySettings)) {
    throw new Error("Config field 'agySettings' must be a relative .json path without traversal");
  }

  const taskTimeoutMinutes = raw.taskTimeoutMinutes === undefined ? 120 : raw.taskTimeoutMinutes;
  if (
    typeof taskTimeoutMinutes !== "number" ||
    !Number.isInteger(taskTimeoutMinutes) ||
    taskTimeoutMinutes < 1 ||
    taskTimeoutMinutes > 120
  ) {
    throw new Error("Config field 'taskTimeoutMinutes' must be an integer between 1 and 120");
  }

  const maxFixRounds = raw.maxFixRounds === undefined ? 2 : raw.maxFixRounds;
  if (
    typeof maxFixRounds !== "number" ||
    !Number.isInteger(maxFixRounds) ||
    maxFixRounds < 0 ||
    maxFixRounds > 2
  ) {
    throw new Error("Config field 'maxFixRounds' must be an integer between 0 and 2");
  }

  return {
    repo,
    label,
    allowedAuthorIds,
    repoDir,
    worktreeRoot,
    stateDir,
    tokenFile,
    agyBin,
    agyModel: raw.agyModel,
    agySettings: raw.agySettings,
    gitleaksBin,
    taskTimeoutMinutes,
    maxFixRounds,
  };
}

export function loadConfigFile(configPath) {
  const resolved = path.resolve(configPath);
  const rawText = fs.readFileSync(resolved, "utf8");
  const parsed = JSON.parse(rawText);
  return validateConfig(parsed);
}

/**
 * Reads the GitHub token file securely without leaking its content in errors.
 */
export function readTokenFile(tokenFilePath) {
  const resolved = path.resolve(tokenFilePath);
  let raw;
  try {
    raw = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    throw new Error(`Unable to read tokenFile (${err?.code ?? "error"})`, { cause: err });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[\r\n\0]/.test(trimmed)) {
    throw new Error("tokenFile must contain a single non-empty token line");
  }
  return trimmed;
}

export function parseCliArgs(argv) {
  let configPath = null;
  let dryRun = false;
  let once = true;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config") {
      if (i + 1 >= argv.length) {
        throw new Error("--config requires a file path");
      }
      if (configPath !== null) {
        throw new Error("Duplicate --config flag");
      }
      configPath = argv[++i];
      if (!configPath || configPath.startsWith("-")) {
        throw new Error("--config requires a valid file path");
      }
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--once") {
      once = true;
      continue;
    }
    throw new Error(`Unknown CLI flag: ${arg}`);
  }

  if (!configPath) {
    throw new Error("--config <path> is required");
  }

  return { configPath, dryRun, once };
}
