import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyWorktreeDiff } from "../../../src/sdk-agent";

const tempDirs: string[] = [];

function makeRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sdk-diff-")));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "allowed.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "other.ts"), "export const b = 1;\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("-c", "user.name=Test User 01", "-c", "user.email=test01@example.com", "commit", "-q", "-m", "init");
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const contract = {
  allowedPaths: ["src/allowed.ts", "src/new-*.ts"],
  forbiddenPaths: ["src/new-forbidden.ts"],
};

describe("verifyWorktreeDiff (ADR-013 §2.7)", () => {
  it("accepts changes strictly inside allowedPaths", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "src", "allowed.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(dir, "src", "new-file.ts"), "export const c = 3;\n");

    const res = await verifyWorktreeDiff({ workspacePath: dir, contract });
    expect(res).toEqual({
      ok: true,
      paths: ["src/allowed.ts", "src/new-file.ts"],
      diffLines: 3,
    });
  });

  it("rejects files modified out of scope (e.g. via Bash) with patch_out_of_scope", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "src", "allowed.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(dir, "src", "other.ts"), "export const b = 99;\n");

    const res = await verifyWorktreeDiff({ workspacePath: dir, contract });
    expect(res).toMatchObject({ ok: false, errorCode: "patch_out_of_scope" });
  });

  it("rejects protected paths (.github, deploy, .env) and symlinks/binary files with patch_out_of_scope", async () => {
    const dir1 = makeRepo();
    fs.mkdirSync(path.join(dir1, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(dir1, ".github", "workflows", "pwn.yml"), "name: pwn\n");
    expect(await verifyWorktreeDiff({ workspacePath: dir1, contract: { allowedPaths: ["**"], forbiddenPaths: [] } })).toMatchObject({
      ok: false,
      errorCode: "patch_out_of_scope",
    });

    const dir2 = makeRepo();
    fs.writeFileSync(path.join(dir2, "src", "new-bin.ts"), Buffer.from([0x61, 0x00, 0x62]));
    expect(await verifyWorktreeDiff({ workspacePath: dir2, contract })).toMatchObject({
      ok: false,
      errorCode: "patch_out_of_scope",
    });

    const dir3 = makeRepo();
    const outside = makeRepo();
    fs.symlinkSync(outside, path.join(dir3, "src", "new-link"), process.platform === "win32" ? "junction" : "dir");
    expect(await verifyWorktreeDiff({ workspacePath: dir3, contract })).toMatchObject({
      ok: false,
      errorCode: "patch_out_of_scope",
    });
  });

  it("returns empty_patch when no files changed", async () => {
    const dir = makeRepo();
    expect(await verifyWorktreeDiff({ workspacePath: dir, contract })).toMatchObject({
      ok: false,
      errorCode: "empty_patch",
    });
  });
});
