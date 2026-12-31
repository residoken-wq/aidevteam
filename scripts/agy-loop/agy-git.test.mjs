import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { AGY_ENV_ALLOWLIST, buildAgyArgv, buildAgyEnv, classifyAgyFailure, runAgy, validateStatusJson } from "./agy-runner.mjs";
import {
  buildGitleaksArgv,
  createWorktree,
  defaultExecGitleaks,
  gitPushBranch,
  removeWorktree,
  verifyBeforePush,
} from "./git-ops.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-loop-git-"));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function setupTempRepo(baseDir) {
  const remoteDir = path.join(baseDir, "remote.git");
  const repoDir = path.join(baseDir, "repo");
  const worktreeRoot = path.join(baseDir, "worktrees");
  fs.mkdirSync(remoteDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(worktreeRoot, { recursive: true });

  git(remoteDir, ["init", "--bare", "--initial-branch=main"]);
  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["config", "user.email", "test01@example.com"]);
  git(repoDir, ["config", "user.name", "Test User 01"]);

  fs.mkdirSync(path.join(repoDir, "apps", "web"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "apps", "other"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "apps", "web", "index.txt"), "hello\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "apps", "other", "keep.txt"), "keep\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "chore: initial commit"]);
  git(repoDir, ["remote", "add", "origin", remoteDir]);
  git(repoDir, ["push", "-u", "origin", "main"]);

  return { remoteDir, repoDir, worktreeRoot };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("agy-runner (item 7 & 13)", () => {
  it("builds argv matching packages/worker-runtime/src/agy/argv.ts without invented flags", () => {
    const argv = buildAgyArgv({
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeout: "120m",
    });
    assert.deepEqual(argv, [
      "-p",
      "Read brief.md",
      "--model",
      "gemini-2.5-pro",
      "--settings",
      "agy/settings.json",
      "--output-format",
      "stream-json",
      "--print-timeout",
      "120m",
    ]);
  });

  it("filters environment strictly by AGY_ENV_ALLOWLIST and excludes tokens/secrets", () => {
    const token = ["gh", "p_"].join("") + "secretEnvLeakTest123456";
    const env = buildAgyEnv({
      PATH: "/usr/bin",
      HOME: "/home/test",
      GITHUB_TOKEN: token,
      GH_TOKEN: token,
      ANTHROPIC_API_KEY: "secret-should-not-pass",
      CUSTOM_SECRET: "nope",
    });
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.HOME, "/home/test");
    assert.equal("GITHUB_TOKEN" in env, false);
    assert.equal("GH_TOKEN" in env, false);
    assert.equal("ANTHROPIC_API_KEY" in env, false);
    assert.equal("CUSTOM_SECRET" in env, false);
    for (const k of Object.keys(env)) {
      assert.ok(AGY_ENV_ALLOWLIST.includes(k));
    }
  });

  it("runs fake agy via node with shell:false, env allowlist, and validates status JSON", async () => {
    const dir = makeTempDir();
    const fakeAgy = path.join(dir, "fake-agy.mjs");
    const statusPath = path.join(dir, "status.json");
    const headSha = "a".repeat(40);
    const leakedEnvToken = ["gh", "p_"].join("") + "shouldNeverLeakToAgy";

    fs.writeFileSync(
      fakeAgy,
      [
        'import fs from "node:fs";',
        `const hasToken = "GITHUB_TOKEN" in process.env;`,
        `if (hasToken) { process.stderr.write("LEAKED_TOKEN"); process.exit(2); }`,
        `fs.writeFileSync(${JSON.stringify(statusPath)}, JSON.stringify({`,
        `  task: "UI-1",`,
        `  state: "done",`,
        `  branch: "ai/UI-1-fix",`,
        `  commit: ${JSON.stringify(headSha)},`,
        `  summary: "ok"`,
        `}));`,
        'process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "ok", duration_seconds: 1, num_turns: 1, usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 2 } } }) + "\\n");',
      ].join("\n"),
      "utf8",
    );

    let capturedSpawn = null;
    const res = await runAgy({
      agyBin: fakeAgy,
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeoutMinutes: 1,
      cwd: dir,
      sourceEnv: { ...process.env, GITHUB_TOKEN: leakedEnvToken },
      spawnImpl: (bin, argv, opts) => {
        capturedSpawn = { bin, argv, opts };
        return spawn(process.execPath, [bin, ...argv], opts);
      },
    });

    assert.equal(capturedSpawn.opts.shell, false);
    assert.equal("GITHUB_TOKEN" in capturedSpawn.opts.env, false);
    assert.equal(res.exitCode, 0);
    assert.equal(res.timedOut, false);

    const status = validateStatusJson({
      rawText: fs.readFileSync(statusPath, "utf8"),
      expectedTaskId: "UI-1",
      expectedBranch: "ai/UI-1-fix",
      expectedHeadSha: headSha,
    });
    assert.equal(status.valid, true);
  });

  it("rejects forged status JSON (wrong commit, wrong task, wrong branch) and captures agent blocked/failed summary and questions without commit", () => {
    const headSha = "a".repeat(40);
    const otherSha = "b".repeat(40);

    const cases = [
      "not json",
      JSON.stringify({ task: "OTHER-1", state: "done", branch: "ai/UI-1-fix", commit: headSha }),
      JSON.stringify({ task: "UI-1", state: "done", branch: "main", commit: headSha }),
      JSON.stringify({ task: "UI-1", state: "done", branch: "ai/UI-1-fix", commit: otherSha }),
      JSON.stringify({ task: "UI-1", state: "done", branch: "ai/UI-1-fix", commit: "not-a-sha" }),
      JSON.stringify({ task: "UI-1", state: "done", commit: headSha }),
    ];

    for (const rawText of cases) {
      const res = validateStatusJson({
        rawText,
        expectedTaskId: "UI-1",
        expectedBranch: "ai/UI-1-fix",
        expectedHeadSha: headSha,
      });
      assert.equal(res.valid, false, `Expected forged status rejection for ${rawText}`);
      assert.equal(Boolean(res.agentReported), false);
    }

    for (const reportedState of ["blocked", "failed"]) {
      const res = validateStatusJson({
        rawText: JSON.stringify({
          task: "UI-1",
          state: reportedState,
          branch: "ai/UI-1-fix",
          summary: "Need owner clarification",
          questions: [{ id: "Q1", question: "Which endpoint?" }],
        }),
        expectedTaskId: "UI-1",
        expectedBranch: "ai/UI-1-fix",
        expectedHeadSha: headSha,
      });
      assert.equal(res.valid, false);
      assert.equal(res.agentReported, true);
      assert.equal(res.status.state, reportedState);
      assert.equal(res.status.summary, "Need owner clarification");
      assert.deepEqual(res.status.questions, [{ id: "Q1", question: "Which endpoint?" }]);
    }
  });

  it("kills the process tree on timeout and enforces output size cap", async () => {
    const dir = makeTempDir();
    const slowAgy = path.join(dir, "slow-agy.mjs");
    fs.writeFileSync(
      slowAgy,
      'setInterval(() => { process.stdout.write("tick\\n"); }, 20);',
      "utf8",
    );

    const timeoutRes = await runAgy({
      agyBin: slowAgy,
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeoutMinutes: 1,
      timeoutMsOverride: 150,
      cwd: dir,
      sourceEnv: process.env,
      spawnImpl: (bin, argv, opts) => spawn(process.execPath, [bin, ...argv], opts),
    });
    assert.equal(timeoutRes.timedOut, true);

    const noisyAgy = path.join(dir, "noisy-agy.mjs");
    fs.writeFileSync(
      noisyAgy,
      'process.stdout.write("x".repeat(5000)); setTimeout(() => {}, 2000);',
      "utf8",
    );
    const capRes = await runAgy({
      agyBin: noisyAgy,
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeoutMinutes: 1,
      timeoutMsOverride: 5000,
      maxOutputBytes: 1024,
      cwd: dir,
      sourceEnv: process.env,
      spawnImpl: (bin, argv, opts) => spawn(process.execPath, [bin, ...argv], opts),
    });
    assert.equal(capRes.outputTooLarge, true);
  });

  it("separates agy authentication errors from quota/rate-limit errors without switching accounts", async () => {
    const dir = makeTempDir();
    const authFailAgy = path.join(dir, "auth-fail.mjs");
    fs.writeFileSync(
      authFailAgy,
      'process.stderr.write("Error 401: not logged in"); process.exit(1);',
      "utf8",
    );
    const authRes = await runAgy({
      agyBin: authFailAgy,
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeoutMinutes: 1,
      cwd: dir,
      sourceEnv: process.env,
      spawnImpl: (bin, argv, opts) => spawn(process.execPath, [bin, ...argv], opts),
    });
    assert.equal(authRes.authError, true);
    assert.equal(authRes.quotaError, false);

    const quotaFailAgy = path.join(dir, "quota-fail.mjs");
    fs.writeFileSync(
      quotaFailAgy,
      'process.stderr.write("Error 429: RESOURCE_EXHAUSTED quota exceeded"); process.exit(1);',
      "utf8",
    );
    const quotaRes = await runAgy({
      agyBin: quotaFailAgy,
      prompt: "Read brief.md",
      model: "gemini-2.5-pro",
      settingsPath: "agy/settings.json",
      timeoutMinutes: 1,
      cwd: dir,
      sourceEnv: process.env,
      spawnImpl: (bin, argv, opts) => spawn(process.execPath, [bin, ...argv], opts),
    });
    assert.equal(quotaRes.quotaError, true);
    assert.equal(quotaRes.authError, false);
  });
});

describe("git-ops verification & safe push on real temporary git repos (item 8 & 9)", () => {
  it("verifies clean branch inside Files:, gitleaks exit 0, and pushes refs/heads/ai/<slug> without token in argv", async () => {
    const dir = makeTempDir();
    const { remoteDir, repoDir, worktreeRoot } = setupTempRepo(dir);
    const branch = "ai/UI-10-valid";
    const wt = createWorktree({ repoDir, worktreeRoot, branch, taskId: "UI-10" });

    git(wt, ["config", "user.email", "test01@example.com"]);
    git(wt, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt, "apps", "web", "new.txt"), "ok\n", "utf8");
    git(wt, ["add", "apps/web/new.txt"]);
    git(wt, ["commit", "-m", "feat(web): add new file [UI-10]"]);

    const check = verifyBeforePush({
      worktreeDir: wt,
      expectedBranch: branch,
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(check.ok, true, check.reason);

    const token = ["gh", "p_"].join("") + "gitPushSecretNeverInArgv123";
    let capturedPush = null;
    gitPushBranch({
      worktreeDir: wt,
      branch,
      token,
      execGitImpl: (args, opts) => {
        capturedPush = { args, opts };
        return execFileSync("git", args, opts);
      },
    });

    assert.deepEqual(capturedPush.args, ["push", "origin", `refs/heads/${branch}:refs/heads/${branch}`]);
    assert.equal(capturedPush.args.join(" ").includes(token), false);
    assert.equal(capturedPush.opts.env.GIT_CONFIG_COUNT, "1");
    assert.equal(git(remoteDir, ["rev-parse", `refs/heads/${branch}`]), git(wt, ["rev-parse", "HEAD"]));

    removeWorktree({ repoDir, worktreeDir: wt });
  });

  it("runs gitleaks with --log-opts=origin/main..HEAD only", () => {
    const dir = makeTempDir();
    const { repoDir, worktreeRoot } = setupTempRepo(dir);
    const branch = "ai/UI-10b-gitleaks";
    const wt = createWorktree({ repoDir, worktreeRoot, branch, taskId: "UI-10B" });

    assert.deepEqual(buildGitleaksArgv(), [
      "git",
      "--no-banner",
      "--redact",
      "--log-opts=origin/main..HEAD",
      ".",
    ]);

    let captured = null;
    const res = verifyBeforePush({
      worktreeDir: wt,
      expectedBranch: branch,
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: (bin, cwd, baseRef) =>
        defaultExecGitleaks(bin, cwd, baseRef, (cmd, args, opts) => {
          captured = { cmd, args, opts };
          return { status: 0, stdout: "", stderr: "" };
        }),
    });
    // No commits ahead of origin/main yet; test defaultExecGitleaks directly as well
    assert.equal(res.ok, false);
    assert.equal(captured, null);

    git(wt, ["config", "user.email", "test01@example.com"]);
    git(wt, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt, "apps", "web", "gl.txt"), "ok\n", "utf8");
    git(wt, ["add", "apps/web/gl.txt"]);
    git(wt, ["commit", "-m", "feat(web): gitleaks range test [UI-10B]"]);

    const res2 = verifyBeforePush({
      worktreeDir: wt,
      expectedBranch: branch,
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: (bin, cwd, baseRef) =>
        defaultExecGitleaks(bin, cwd, baseRef, (cmd, args, opts) => {
          captured = { cmd, args, opts };
          return { status: 0, stdout: "", stderr: "" };
        }),
    });
    assert.equal(res2.ok, true, res2.reason);
    assert.equal(captured.cmd, "gitleaks");
    assert.equal(captured.opts.shell, false);
    assert.equal(captured.args.includes("--log-opts=origin/main..HEAD"), true);
    assert.equal(captured.args.includes("--log-opts=HEAD"), false);
  });

  it("blocks path outside Files:, excluded path, dirty tree, merge commit, rename out of scope, and gitleaks failure", () => {
    const dir = makeTempDir();
    const { repoDir, worktreeRoot } = setupTempRepo(dir);

    // 1. Path outside Files:
    const wt1 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-11-outside", taskId: "UI-11" });
    git(wt1, ["config", "user.email", "test01@example.com"]);
    git(wt1, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt1, "apps", "other", "keep.txt"), "changed\n", "utf8");
    git(wt1, ["add", "apps/other/keep.txt"]);
    git(wt1, ["commit", "-m", "feat: outside"]);
    const res1 = verifyBeforePush({
      worktreeDir: wt1,
      expectedBranch: "ai/UI-11-outside",
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(res1.ok, false);
    assert.match(res1.reason, /outside/i);

    // 2. Rename out of scope (apps/other/keep.txt -> apps/web/moved.txt)
    const wt2 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-12-rename", taskId: "UI-12" });
    git(wt2, ["config", "user.email", "test01@example.com"]);
    git(wt2, ["config", "user.name", "Test User 01"]);
    git(wt2, ["mv", "apps/other/keep.txt", "apps/web/moved.txt"]);
    git(wt2, ["commit", "-m", "refactor: rename from outside"]);
    const res2 = verifyBeforePush({
      worktreeDir: wt2,
      expectedBranch: "ai/UI-12-rename",
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(res2.ok, false);
    assert.match(res2.reason, /outside/i);

    // 3. Excluded path even if somehow in allowedFiles
    const wt3 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-13-excluded", taskId: "UI-13" });
    git(wt3, ["config", "user.email", "test01@example.com"]);
    git(wt3, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt3, "CLAUDE.md"), "oops\n", "utf8");
    git(wt3, ["add", "CLAUDE.md"]);
    git(wt3, ["commit", "-m", "docs: touch claude"]);
    const res3 = verifyBeforePush({
      worktreeDir: wt3,
      expectedBranch: "ai/UI-13-excluded",
      allowedFiles: ["CLAUDE.md"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(res3.ok, false);
    assert.match(res3.reason, /excluded/i);

    // 4. Dirty tree
    const wt4 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-14-dirty", taskId: "UI-14" });
    git(wt4, ["config", "user.email", "test01@example.com"]);
    git(wt4, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt4, "apps", "web", "index.txt"), "ok\n", "utf8");
    git(wt4, ["add", "apps/web/index.txt"]);
    git(wt4, ["commit", "-m", "feat: ok"]);
    fs.writeFileSync(path.join(wt4, "apps", "web", "untracked.txt"), "dirty\n", "utf8");
    const res4 = verifyBeforePush({
      worktreeDir: wt4,
      expectedBranch: "ai/UI-14-dirty",
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(res4.ok, false);
    assert.match(res4.reason, /clean/i);

    // 5. Gitleaks non-zero exit
    const wt5 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-15-leak", taskId: "UI-15" });
    git(wt5, ["config", "user.email", "test01@example.com"]);
    git(wt5, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt5, "apps", "web", "a.txt"), "content\n", "utf8");
    git(wt5, ["add", "apps/web/a.txt"]);
    git(wt5, ["commit", "-m", "feat: leak test"]);
    const res5 = verifyBeforePush({
      worktreeDir: wt5,
      expectedBranch: "ai/UI-15-leak",
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 1, stdout: "", stderr: "leak detected" }),
    });
    assert.equal(res5.ok, false);
    assert.match(res5.reason, /gitleaks/i);

    // 6. Merge commit blocked
    const wt6 = createWorktree({ repoDir, worktreeRoot, branch: "ai/UI-16-merge", taskId: "UI-16" });
    git(wt6, ["config", "user.email", "test01@example.com"]);
    git(wt6, ["config", "user.name", "Test User 01"]);
    git(wt6, ["checkout", "-b", "temp-side"]);
    fs.writeFileSync(path.join(wt6, "apps", "web", "side.txt"), "side\n", "utf8");
    git(wt6, ["add", "apps/web/side.txt"]);
    git(wt6, ["commit", "-m", "feat: side"]);
    git(wt6, ["checkout", "ai/UI-16-merge"]);
    git(wt6, ["merge", "--no-ff", "temp-side", "-m", "merge side"]);
    const res6 = verifyBeforePush({
      worktreeDir: wt6,
      expectedBranch: "ai/UI-16-merge",
      allowedFiles: ["apps/web/**"],
      gitleaksBin: "gitleaks",
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
    });
    assert.equal(res6.ok, false);
    assert.match(res6.reason, /merge/i);
  });
});

describe("classifyAgyFailure", () => {
  const transcript = '{"type":"tool","text":"expect(res.status).toBe(401); // unauthorized, 429"}\n';

  it("ignores auth and quota words quoted in the transcript", () => {
    const res = classifyAgyFailure({ exitCode: 1, stdout: transcript + '{"type":"result","error":"crash"}\n', stderr: "" });
    assert.deepEqual(res, { quotaError: false, authError: false });
  });

  it("classifies stderr and the final event, and prefers quota over auth", () => {
    assert.equal(classifyAgyFailure({ exitCode: 1, stdout: transcript + "{}", stderr: "not logged in" }).authError, true);
    const quota = classifyAgyFailure({ exitCode: 1, stdout: transcript + '{"error":"RESOURCE_EXHAUSTED (401)"}', stderr: "" });
    assert.deepEqual(quota, { quotaError: true, authError: false });
  });

  it("never classifies a successful run", () => {
    assert.deepEqual(classifyAgyFailure({ exitCode: 0, stdout: "429", stderr: "401" }), { authError: false, quotaError: false });
  });
});
