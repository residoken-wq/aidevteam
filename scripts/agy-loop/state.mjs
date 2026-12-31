import fs from "node:fs";
import path from "node:path";
import { validateTaskId } from "./brief.mjs";
import { redactDeep } from "./redact.mjs";

export const TASK_STATES = Object.freeze([
  "CLAIMED",
  "RUNNING",
  "VERIFYING",
  "PR_OPEN",
  "FIXING",
  "GREEN",
  "DONE",
  "BLOCKED",
]);

export const TERMINAL_STATES = new Set(["DONE", "BLOCKED"]);

function tasksDir(stateDir) {
  return path.join(stateDir, "tasks");
}

export function getTaskStatePath(stateDir, taskId) {
  validateTaskId(taskId);
  return path.join(tasksDir(stateDir), `${taskId}.json`);
}

export function getTaskArtifactDir(stateDir, taskId) {
  validateTaskId(taskId);
  return path.join(tasksDir(stateDir), taskId);
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function readTaskState(stateDir, taskId) {
  const filePath = getTaskStatePath(stateDir, taskId);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function writeTaskStateAtomic(stateDir, stateObj, extraSecrets = []) {
  if (!stateObj || !TASK_STATES.includes(stateObj.state)) {
    throw new Error(`Invalid task state: ${String(stateObj?.state)}`);
  }
  const filePath = getTaskStatePath(stateDir, stateObj.taskId);
  const sanitized = redactDeep(
    {
      ...stateObj,
      updatedAt: new Date().toISOString(),
    },
    extraSecrets,
  );
  writeJsonAtomic(filePath, sanitized);
  return sanitized;
}

function readAllTaskStates(stateDir) {
  const dir = tasksDir(stateDir);
  if (!fs.existsSync(dir)) return [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const tasks = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const raw = JSON.parse(fs.readFileSync(path.join(dir, entry.name), "utf8"));
    if (raw) {
      tasks.push(raw);
    }
  }
  tasks.sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""));
  return tasks;
}

export function findGreenTaskStates(stateDir) {
  return readAllTaskStates(stateDir).filter((t) => t.state === "GREEN");
}

export function findActiveWorkTaskState(stateDir) {
  return (
    readAllTaskStates(stateDir).find(
      (t) => !TERMINAL_STATES.has(t.state) && t.state !== "GREEN",
    ) ?? null
  );
}

export function findActiveTaskState(stateDir) {
  return readAllTaskStates(stateDir).find((t) => !TERMINAL_STATES.has(t.state)) ?? null;
}

export function readRateLimit(stateDir) {
  const filePath = path.join(stateDir, "rate-limit.json");
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (typeof parsed?.retryAtMs === "number" && Number.isFinite(parsed.retryAtMs)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeRateLimitAtomic(stateDir, retryAtMs) {
  const filePath = path.join(stateDir, "rate-limit.json");
  writeJsonAtomic(filePath, {
    retryAtMs,
    retryAtIso: new Date(retryAtMs).toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

export function clearRateLimit(stateDir) {
  const filePath = path.join(stateDir, "rate-limit.json");
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}
