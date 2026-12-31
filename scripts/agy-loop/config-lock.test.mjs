import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, describe, it } from "node:test";
import { parseCliArgs, readTokenFile, validateConfig } from "./config.mjs";
import { acquireLock, isPidAlive, releaseLock } from "./lock.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-loop-cfg-"));
  tempDirs.push(dir);
  return dir;
}

function makeValidConfig(dir) {
  return {
    repo: "example-owner/example-repo",
    label: "agy-ready",
    allowedAuthorIds: [900000001],
    repoDir: path.join(dir, "repo"),
    worktreeRoot: path.join(dir, "worktrees"),
    stateDir: path.join(dir, "state"),
    tokenFile: path.join(dir, "token.txt"),
    agyBin: "agy",
    agyModel: "gemini-2.5-pro",
    agySettings: "agy/settings.json",
    gitleaksBin: "gitleaks",
    taskTimeoutMinutes: 120,
    maxFixRounds: 2,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("config validation (item 1 & 2)", () => {
  it("accepts valid config and applies defaults for taskTimeoutMinutes=120 and maxFixRounds=2", () => {
    const dir = makeTempDir();
    const cfg = makeValidConfig(dir);
    delete cfg.taskTimeoutMinutes;
    delete cfg.maxFixRounds;

    const validated = validateConfig(cfg);
    assert.equal(validated.taskTimeoutMinutes, 120);
    assert.equal(validated.maxFixRounds, 2);
    assert.deepEqual(validated.allowedAuthorIds, [900000001]);
  });

  it("rejects unknown keys strictly", () => {
    const dir = makeTempDir();
    const cfg = { ...makeValidConfig(dir), dailyTaskCap: 5 };
    assert.throws(() => validateConfig(cfg), /unknown/i);
  });

  it("rejects invalid taskTimeoutMinutes (> 120, <= 0, non-integer)", () => {
    const dir = makeTempDir();
    for (const bad of [0, -1, 121, 1.5, "60"]) {
      assert.throws(
        () => validateConfig({ ...makeValidConfig(dir), taskTimeoutMinutes: bad }),
        /taskTimeoutMinutes/i,
      );
    }
  });

  it("rejects invalid maxFixRounds (> 2, < 0, non-integer)", () => {
    const dir = makeTempDir();
    for (const bad of [-1, 3, 1.5, "2"]) {
      assert.throws(
        () => validateConfig({ ...makeValidConfig(dir), maxFixRounds: bad }),
        /maxFixRounds/i,
      );
    }
  });

  it("rejects non-numeric or empty allowedAuthorIds", () => {
    const dir = makeTempDir();
    for (const bad of [[], ["900000001"], [0], [-5], [1.5], "900000001"]) {
      assert.throws(
        () => validateConfig({ ...makeValidConfig(dir), allowedAuthorIds: bad }),
        /allowedAuthorIds/i,
      );
    }
  });

  it("rejects invalid repo slug, agyModel, or unsafe agySettings", () => {
    const dir = makeTempDir();
    assert.throws(() => validateConfig({ ...makeValidConfig(dir), repo: "../bad" }), /repo/i);
    assert.throws(() => validateConfig({ ...makeValidConfig(dir), agyModel: "BAD MODEL" }), /agyModel/i);
    assert.throws(() => validateConfig({ ...makeValidConfig(dir), agySettings: "../secret.json" }), /agySettings/i);
    assert.throws(() => validateConfig({ ...makeValidConfig(dir), agySettings: "/abs/settings.json" }), /agySettings/i);
    assert.throws(() => validateConfig({ ...makeValidConfig(dir), agySettings: "settings.txt" }), /agySettings/i);
  });

  it("validates config.example.json passes validateConfig", () => {
    const raw = fs.readFileSync(new URL("./config.example.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw);
    const validated = validateConfig(parsed);
    assert.equal(validated.taskTimeoutMinutes, 120);
    assert.equal(validated.maxFixRounds, 2);
    assert.equal(validated.agySettings, ".agent/bin/agy-settings.json");
    assert.equal(validated.agyModel, "gemini-4-hydrogen-medium");
  });

  it("parses CLI flags (--config, --dry-run, --once) and rejects unknown flags", () => {
    const parsed = parseCliArgs(["--config", "c.json", "--dry-run", "--once"]);
    assert.equal(parsed.configPath, "c.json");
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.once, true);

    const def = parseCliArgs(["--config", "c.json"]);
    assert.equal(def.dryRun, false);
    assert.equal(def.once, true);

    assert.throws(() => parseCliArgs([]), /--config/i);
    assert.throws(() => parseCliArgs(["--config", "c.json", "--daemon"]), /unknown/i);
  });

  it("reads and trims token file without exposing token in error messages", () => {
    const dir = makeTempDir();
    const tokenPath = path.join(dir, "token.txt");
    const secret = ["gh", "p_"].join("") + "fakeTokenValueForTest12345";
    fs.writeFileSync(tokenPath, `  ${secret}\r\n`, "utf8");
    assert.equal(readTokenFile(tokenPath), secret);

    const multiLinePath = path.join(dir, "bad.txt");
    fs.writeFileSync(multiLinePath, `${secret}\nsecondline\n`, "utf8");
    try {
      readTokenFile(multiLinePath);
      assert.fail("Expected multiline token file to throw");
    } catch (err) {
      assert.equal(err.message.includes(secret), false);
    }
  });
});

describe("single instance lock (item 3)", () => {
  it("acquires and releases lock with PID and startedAt", () => {
    const dir = makeTempDir();
    const stateDir = path.join(dir, "state");
    const lock = acquireLock(stateDir);
    assert.equal(lock.acquired, true);
    assert.equal(lock.pid, process.pid);
    assert.ok(Date.parse(lock.startedAt) > 0);
    assert.equal(fs.existsSync(lock.lockPath), true);

    releaseLock(lock);
    assert.equal(fs.existsSync(lock.lockPath), false);
  });

  it("refuses lock contention when an alive PID holds the lock", async () => {
    const dir = makeTempDir();
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });

    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    try {
      assert.ok(child.pid > 0);
      assert.equal(isPidAlive(child.pid), true);
      const lockPath = path.join(stateDir, "poller.lock");
      fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), lockId: "other" }),
        "utf8",
      );

      const attempt = acquireLock(stateDir);
      assert.equal(attempt.acquired, false);
      assert.equal(attempt.holderPid, child.pid);
      assert.equal(fs.existsSync(lockPath), true);
    } finally {
      child.kill();
    }
  });

  it("takes over stale lock only when holder PID is dead", () => {
    const dir = makeTempDir();
    const stateDir = path.join(dir, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    const lockPath = path.join(stateDir, "poller.lock");

    // Pick a PID guaranteed not to exist
    const deadPid = 99999999;
    assert.equal(isPidAlive(deadPid), false);
    fs.writeFileSync(
      lockPath,
      JSON.stringify({ pid: deadPid, startedAt: "2026-01-01T00:00:00.000Z", lockId: "dead" }),
      "utf8",
    );

    const attempt = acquireLock(stateDir);
    assert.equal(attempt.acquired, true);
    assert.equal(attempt.tookOverStale, true);
    assert.equal(attempt.pid, process.pid);
    releaseLock(attempt);
  });
});
