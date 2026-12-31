import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  prepareAndVerifyWorktreeGuard,
  verifyWorktreeGuardAfterRun,
} from "./guard.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-loop-guard-"));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setupRepoWithGuard(baseDir, { ignoreGuard = true } = {}) {
  const repoDir = path.join(baseDir, "repo");
  const wtDir = path.join(baseDir, "wt");
  fs.mkdirSync(repoDir, { recursive: true });

  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["config", "user.email", "test01@example.com"]);
  git(repoDir, ["config", "user.name", "Test User 01"]);
  fs.writeFileSync(path.join(repoDir, "README.md"), "init\n", "utf8");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-m", "chore: init"]);

  if (ignoreGuard) {
    fs.appendFileSync(path.join(repoDir, ".git", "info", "exclude"), "\n.agent/\n.agents/\n", "utf8");
  }

  fs.mkdirSync(path.join(repoDir, ".agents"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, ".agent", "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, ".agents", "hooks.json"),
    JSON.stringify({
      "aidevteam-guard": {
        PreToolUse: [
          {
            matcher: ".*",
            hooks: [{ type: "command", command: "node .agent/bin/agy-guard.js", timeout: 10 }],
          },
        ],
      },
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, ".agent", "AGENT_PROTOCOL.md"), "# Protocol\n", "utf8");
  fs.writeFileSync(path.join(repoDir, ".agent", "bin", "agy-settings.json"), '{"toolPermission":"always-proceed"}\n', "utf8");
  fs.writeFileSync(path.join(repoDir, ".agent", "bin", "agy-guard.js"), "// guard\n", "utf8");

  git(repoDir, ["worktree", "add", "-b", "ai/GUARD-1", wtDir, "main"]);
  return { repoDir, wtDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("worktree guard copy & integrity verification (item 1)", () => {
  it("copies guard files into worktree, checks gitignore, records SHA-256 of 4 sources & 3 copies, and passes post-run check", () => {
    const dir = makeTempDir();
    const { repoDir, wtDir } = setupRepoWithGuard(dir);

    const before = prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir: wtDir });
    assert.equal(before.ok, true, before.reason);
    assert.equal(Object.keys(before.sourceHashes).length, 4);
    assert.equal(Object.keys(before.copyHashes).length, 3);
    assert.equal(fs.existsSync(path.join(wtDir, ".agents", "hooks.json")), true);
    assert.equal(fs.existsSync(path.join(wtDir, ".agent", "AGENT_PROTOCOL.md")), true);
    assert.equal(fs.existsSync(path.join(wtDir, ".agent", "bin", "agy-settings.json")), true);

    const after = verifyWorktreeGuardAfterRun(before);
    assert.equal(after.ok, true, after.reason);
  });

  it("fails closed when any of the 4 required guard files is missing in repoDir", () => {
    for (const missingRel of [
      ".agents/hooks.json",
      ".agent/AGENT_PROTOCOL.md",
      ".agent/bin/agy-settings.json",
      ".agent/bin/agy-guard.js",
    ]) {
      const dir = makeTempDir();
      const { repoDir, wtDir } = setupRepoWithGuard(dir);
      fs.unlinkSync(path.join(repoDir, missingRel));
      const res = prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir: wtDir });
      assert.equal(res.ok, false, `Should fail when ${missingRel} is missing`);
    }
  });

  it("fails closed when hooks.json has no PreToolUse command naming agy-guard.js", () => {
    const dir = makeTempDir();
    const { repoDir, wtDir } = setupRepoWithGuard(dir);
    fs.writeFileSync(
      path.join(repoDir, ".agents", "hooks.json"),
      JSON.stringify({ "aidevteam-guard": { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: "node other.js" }] }] } }),
      "utf8",
    );
    const res = prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir: wtDir });
    assert.equal(res.ok, false);
    assert.match(res.reason, /PreToolUse|agy-guard\.js/i);
  });

  it("fails closed when git check-ignore reports a copied path is not ignored", () => {
    const dir = makeTempDir();
    const { repoDir, wtDir } = setupRepoWithGuard(dir, { ignoreGuard: false });
    const res = prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir: wtDir });
    assert.equal(res.ok, false);
    assert.match(res.reason, /ignored/i);
  });

  it("detects post-run tampering of any copy or source SHA-256", () => {
    const dir = makeTempDir();
    const { repoDir, wtDir } = setupRepoWithGuard(dir);
    const before = prepareAndVerifyWorktreeGuard({ repoDir, worktreeDir: wtDir });
    assert.equal(before.ok, true);

    fs.writeFileSync(path.join(wtDir, ".agent", "AGENT_PROTOCOL.md"), "# Tampered\n", "utf8");
    const afterCopyTamper = verifyWorktreeGuardAfterRun(before);
    assert.equal(afterCopyTamper.ok, false);
    assert.match(afterCopyTamper.reason, /changed|integrity|sha/i);

    fs.writeFileSync(path.join(wtDir, ".agent", "AGENT_PROTOCOL.md"), "# Protocol\n", "utf8");
    fs.writeFileSync(path.join(repoDir, ".agent", "bin", "agy-guard.js"), "// tampered\n", "utf8");
    const afterSourceTamper = verifyWorktreeGuardAfterRun(before);
    assert.equal(afterSourceTamper.ok, false);
    assert.match(afterSourceTamper.reason, /changed|integrity|sha/i);
  });
});
