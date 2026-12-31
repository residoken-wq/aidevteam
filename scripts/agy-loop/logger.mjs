import fs from "node:fs";
import path from "node:path";
import { redactText } from "./redact.mjs";

export const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;

/**
 * Appends redacted, timestamped log lines to stateDir/poller.log with single-file rotation at maxLogBytes.
 * Never writes any file or directory when dryRun is true.
 */
export function createPollerLogger({
  stateDir,
  dryRun = false,
  maxLogBytes = DEFAULT_MAX_LOG_BYTES,
  nowMs = () => Date.now(),
  extraSecrets = [],
} = {}) {
  let secrets = Array.isArray(extraSecrets) ? [...extraSecrets] : [];
  const logPath = path.join(stateDir, "poller.log");
  const rotatedPath = path.join(stateDir, "poller.log.1");

  return {
    setExtraSecrets(nextSecrets) {
      secrets = Array.isArray(nextSecrets) ? [...nextSecrets] : [];
    },
    log(message) {
      if (dryRun) return;
      fs.mkdirSync(stateDir, { recursive: true });
      try {
        const stat = fs.statSync(logPath);
        if (stat.size >= maxLogBytes) {
          fs.rmSync(rotatedPath, { force: true });
          fs.renameSync(logPath, rotatedPath);
        }
      } catch (err) {
        if (err && err.code !== "ENOENT") {
          throw err;
        }
      }
      const ts = new Date(nowMs()).toISOString();
      const safe = redactText(String(message ?? ""), secrets);
      const lines = safe.split(/\r?\n/).filter((line) => line.length > 0);
      if (lines.length === 0) return;
      const formatted = lines.map((line) => `[${ts}] ${line}\n`).join("");
      fs.appendFileSync(logPath, formatted, "utf8");
    },
  };
}
