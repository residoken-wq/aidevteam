import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function isPidAlive(pid) {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

function readExistingLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Acquires a single-instance lock file in stateDir with PID and start time.
 * Only takes over an existing lock if its recorded PID is confirmed dead.
 */
export function acquireLock(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, "poller.lock");
  const lockId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const payload = JSON.stringify({ pid: process.pid, startedAt, lockId }, null, 2);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockPath, payload, { flag: "wx", encoding: "utf8" });
      return {
        acquired: true,
        tookOverStale: attempt > 0,
        lockPath,
        pid: process.pid,
        startedAt,
        lockId,
      };
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        throw err;
      }
      const existing = readExistingLock(lockPath);
      const holderPid = existing?.pid;
      if (isPidAlive(holderPid)) {
        return {
          acquired: false,
          lockPath,
          holderPid,
          holderStartedAt: existing?.startedAt ?? null,
        };
      }
      if (typeof holderPid === "number" && Number.isSafeInteger(holderPid) && holderPid > 0) {
        try {
          fs.unlinkSync(lockPath);
        } catch (unlinkErr) {
          if (unlinkErr && unlinkErr.code !== "ENOENT") {
            return {
              acquired: false,
              lockPath,
              holderPid,
              holderStartedAt: existing?.startedAt ?? null,
            };
          }
        }
        continue;
      }
      return {
        acquired: false,
        lockPath,
        holderPid: null,
        holderStartedAt: null,
      };
    }
  }

  return {
    acquired: false,
    lockPath,
    holderPid: null,
    holderStartedAt: null,
  };
}

export function releaseLock(lockHandle) {
  if (!lockHandle || !lockHandle.acquired || !lockHandle.lockPath) {
    return;
  }
  const existing = readExistingLock(lockHandle.lockPath);
  if (existing && existing.lockId === lockHandle.lockId) {
    try {
      fs.unlinkSync(lockHandle.lockPath);
    } catch (err) {
      if (err && err.code !== "ENOENT") {
        throw err;
      }
    }
  }
}
