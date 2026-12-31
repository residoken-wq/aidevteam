import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { evaluateCiChecks, prepareCiFailureLogFile } from "./ci.mjs";
import { runPollerOnce } from "./poller.mjs";
import { formatReportComment } from "./report.mjs";
import { readTaskState, writeTaskStateAtomic } from "./state.mjs";

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-loop-poll-"));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fakeToken() {
  return ["gh", "p_"].join("") + "pollerIntegrationFakeToken99";
}

function setupEnvironment(baseDir) {
  const remoteDir = path.join(baseDir, "remote.git");
  const repoDir = path.join(baseDir, "repo");
  const worktreeRoot = path.join(baseDir, "worktrees");
  const stateDir = path.join(baseDir, "state");
  const tokenFile = path.join(baseDir, "token.txt");
  const configPath = path.join(baseDir, "config.json");
  const token = fakeToken();

  fs.mkdirSync(remoteDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(worktreeRoot, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(tokenFile, `${token}\n`, "utf8");

  git(remoteDir, ["init", "--bare", "--initial-branch=main"]);
  git(repoDir, ["init", "--initial-branch=main"]);
  git(repoDir, ["config", "user.email", "test01@example.com"]);
  git(repoDir, ["config", "user.name", "Test User 01"]);
  fs.mkdirSync(path.join(repoDir, "apps", "web"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "apps", "web", "app.txt"), "v1\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "chore: init"]);
  git(repoDir, ["remote", "add", "origin", remoteDir]);
  git(repoDir, ["push", "-u", "origin", "main"]);

  fs.appendFileSync(path.join(repoDir, ".git", "info", "exclude"), "\n.agent/\n.agents/\n", "utf8");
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
  fs.writeFileSync(
    path.join(repoDir, ".agent", "bin", "agy-settings.json"),
    '{"toolPermission":"always-proceed"}\n',
    "utf8",
  );
  fs.writeFileSync(path.join(repoDir, ".agent", "bin", "agy-guard.js"), "// guard\n", "utf8");

  const config = {
    repo: "example-owner/example-repo",
    label: "agy-ready",
    allowedAuthorIds: [900000001],
    repoDir,
    worktreeRoot,
    stateDir,
    tokenFile,
    agyBin: "agy",
    agyModel: "gemini-4-hydrogen-medium",
    agySettings: ".agent/bin/agy-settings.json",
    gitleaksBin: "gitleaks",
    taskTimeoutMinutes: 120,
    maxFixRounds: 2,
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");

  return { remoteDir, repoDir, worktreeRoot, stateDir, tokenFile, configPath, config, token };
}

function createFakeGitHubServer({
  selfUserId = 900000099,
  issues = [],
  commentsByIssue = {},
  pulls = [],
  checkRunsBySha = {},
  jobLogs = {},
} = {}) {
  const postedComments = [];
  const createdPrs = [];
  const requests = [];

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    requests.push({ method, url });
    const parsed = new URL(url);
    const p = parsed.pathname;

    if (method === "GET" && p === "/user") {
      return jsonRes(200, { id: selfUserId, login: "agy-bot-user", type: "User" });
    }
    if (method === "GET" && p === "/repos/example-owner/example-repo/issues") {
      return jsonRes(200, issues);
    }
    const commentsMatch = p.match(/^\/repos\/example-owner\/example-repo\/issues\/(\d+)\/comments$/);
    if (commentsMatch) {
      const issueNum = Number(commentsMatch[1]);
      if (method === "GET") {
        return jsonRes(200, commentsByIssue[issueNum] || []);
      }
      if (method === "POST") {
        const payload = JSON.parse(init.body);
        const created = { id: 1000 + postedComments.length, user: { id: selfUserId }, body: payload.body };
        postedComments.push({ issueNumber: issueNum, body: payload.body });
        commentsByIssue[issueNum] = [...(commentsByIssue[issueNum] || []), created];
        return jsonRes(201, created);
      }
    }
    if (method === "GET" && p === "/repos/example-owner/example-repo/pulls") {
      const head = parsed.searchParams.get("head") || "";
      const branch = head.includes(":") ? head.split(":")[1] : head;
      const open = pulls.filter((pr) => pr.state === "open" && (!branch || pr.head?.ref === branch));
      return jsonRes(200, open);
    }
    if (method === "POST" && p === "/repos/example-owner/example-repo/pulls") {
      const payload = JSON.parse(init.body);
      const prNum = 50 + pulls.length + 1;
      const created = {
        number: prNum,
        html_url: `https://github.com/example-owner/example-repo/pull/${prNum}`,
        state: "open",
        merged: false,
        merged_at: null,
        head: { ref: payload.head, sha: "0".repeat(40) },
        body: payload.body,
        title: payload.title,
      };
      pulls.push(created);
      createdPrs.push(created);
      return jsonRes(201, created);
    }
    const pullMatch = p.match(/^\/repos\/example-owner\/example-repo\/pulls\/(\d+)$/);
    if (method === "GET" && pullMatch) {
      const num = Number(pullMatch[1]);
      const found = pulls.find((pr) => pr.number === num);
      return found ? jsonRes(200, found) : jsonRes(404, { message: "Not found" });
    }
    const checkMatch = p.match(/^\/repos\/example-owner\/example-repo\/commits\/([0-9a-f]{40})\/check-runs$/);
    if (method === "GET" && checkMatch) {
      const sha = checkMatch[1];
      return jsonRes(200, { check_runs: checkRunsBySha[sha] || [] });
    }
    const logMatch = p.match(/^\/repos\/example-owner\/example-repo\/actions\/jobs\/(\d+)\/logs$/);
    if (method === "GET" && logMatch) {
      const jobId = Number(logMatch[1]);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => jobLogs[jobId] || "",
      };
    }

    throw new Error(`Unhandled mock GitHub request: ${method} ${url}`);
  };

  return { fetchImpl, postedComments, createdPrs, requests, issues, commentsByIssue, pulls, checkRunsBySha };
}

function jsonRes(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("CI checks, log sanitization, and report formatting (item 10 & 11)", () => {
  it("evaluates ci=success + e2e=skipped as green, pending when incomplete, red when failed", () => {
    assert.equal(
      evaluateCiChecks([
        { id: 1, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success" },
        { id: 2, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
      ]).status,
      "green",
    );

    assert.equal(
      evaluateCiChecks([
        { id: 1, name: "ci", app: { slug: "github-actions" }, status: "in_progress", conclusion: null },
        { id: 2, name: "e2e", app: { slug: "github-actions" }, status: "queued", conclusion: null },
      ]).status,
      "pending",
    );

    const red = evaluateCiChecks([
      { id: 11, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
      { id: 12, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
    ]);
    assert.equal(red.status, "red");
    assert.deepEqual(red.failedJobIds, [11]);
  });

  it("strips ANSI, redacts tokens, cuts to last 200 lines, and marks UNTRUSTED DATA", () => {
    const dir = makeTempDir();
    const token = fakeToken();
    const lines = Array.from({ length: 250 }, (_, i) =>
      `\x1b[31mline-${i + 1}\x1b[0m ${i === 249 ? `secret=${token} user@example.com` : ""}`,
    ).join("\n");

    const logPath = prepareCiFailureLogFile({
      stateDir: dir,
      taskId: "UI-1",
      round: 1,
      rawLog: lines,
      extraSecrets: [token],
    });

    const content = fs.readFileSync(logPath, "utf8");
    assert.match(content, /UNTRUSTED DATA/);
    assert.equal(content.includes("\x1b["), false);
    assert.equal(content.includes(token), false);
    assert.equal(content.includes("user@example.com"), false);
    assert.equal(content.includes("line-50\n"), false);
    assert.equal(content.includes("line-51"), true);
    assert.equal(content.includes("line-250"), true);
  });

  it("escapes @ in report comments and includes Owner action for BLOCKED", () => {
    const comment = formatReportComment({
      taskId: "UI-2",
      step: "blocked",
      state: "BLOCKED",
      ac: [{ id: "AC-1", result: "FAIL", evidence: "Ping @residoken-wq" }],
      checks: [{ cmd: "pnpm lint", exit_code: 1 }],
      durations: [{ step: "run", durationMs: 1200 }],
      fixRound: 2,
      maxFixRounds: 2,
      prUrl: "https://github.com/example-owner/example-repo/pull/51",
      questions: [{ id: "Q1", question: "Ask @someone?" }],
      ownerAction: "Check CI failure on PR #51 and fix manually.",
    });

    assert.equal(comment.includes("<!-- agy-loop:UI-2:a1:blocked -->"), true);
    assert.equal(comment.includes("@"), false);
    assert.match(comment, /&#64;residoken-wq/);
    assert.match(comment, /Owner/i);
  });
});

describe("poller end-to-end orchestration (items 2, 4, 6, 10, 12, 13)", () => {
  it("exits 0 without work when STOP file exists in stateDir", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    fs.writeFileSync(path.join(env.stateDir, "STOP"), "stop\n", "utf8");

    const gh = createFakeGitHubServer();
    let stdout = "";
    const exitCode = await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: (s) => { stdout += s; } },
      stderr: { write: () => {} },
    });

    assert.equal(exitCode, 0);
    assert.equal(gh.requests.length, 0);
    assert.match(stdout, /STOP/i);
  });

  it("--dry-run performs zero writes and never starts agy", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 7,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          title: "SECRET TITLE DO NOT PUT IN PROMPT",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-7\nBranch: ai/UI-7-dry\nFiles:\n- apps/web/**\n\nDo work.",
        },
      ],
    });

    let agyCalled = false;
    const exitCode = await runPollerOnce({
      configPath: env.configPath,
      dryRun: true,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => {
        agyCalled = true;
        throw new Error("must not start agy");
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    assert.equal(exitCode, 0);
    assert.equal(agyCalled, false);
    assert.equal(gh.postedComments.length, 0);
    assert.equal(gh.createdPrs.length, 0);
    assert.ok(gh.requests.every((r) => r.method === "GET"));
    assert.equal(fs.existsSync(path.join(env.stateDir, "tasks", "UI-7.json")), false);
  });

  it("posts exactly one malformed-brief comment until issue body changes", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 8,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Malformed body without Task or Files",
        },
      ],
    });

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(gh.postedComments.length, 1);

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(gh.postedComments.length, 1, "Must not duplicate malformed comment for unchanged body");
  });

  it("runs full lifecycle: claim -> agy -> verify -> push -> PR -> 2 red CI fix rounds -> 3rd red CI BLOCKED; and token never appears in state/comments", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 20,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          title: "UNTRUSTED ISSUE TITLE @someone",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-20\nBranch: ai/UI-20-flow\nFiles:\n- apps/web/**\n\nChange app.txt.",
        },
      ],
    });

    const seenPrompts = [];
    let commitSeq = 0;

    const fakeRunAgy = async ({ cwd, prompt, statusPath }) => {
      seenPrompts.push(prompt);
      commitSeq++;
      fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), `v${commitSeq + 1}\n`, "utf8");
      git(cwd, ["config", "user.email", "test01@example.com"]);
      git(cwd, ["config", "user.name", "Test User 01"]);
      git(cwd, ["add", "apps/web/app.txt"]);
      git(cwd, ["commit", "-m", `feat(web): round ${commitSeq} [UI-20]`]);
      const headSha = git(cwd, ["rev-parse", "HEAD"]);
      fs.mkdirSync(path.dirname(statusPath), { recursive: true });
      fs.writeFileSync(
        statusPath,
        JSON.stringify({
          task: "UI-20",
          state: "done",
          branch: "ai/UI-20-flow",
          commit: headSha,
          summary: "updated app.txt",
          ac: [{ id: "AC-1", result: "PASS", evidence: "ok" }],
          checks: [{ cmd: "pnpm lint", exit_code: 0 }],
        }),
        "utf8",
      );
      return { exitCode: 0, timedOut: false, outputTooLarge: false, authOrQuotaError: false };
    };

    const gitleaksOk = () => ({ status: 0, stdout: "", stderr: "" });

    // Run 1: CLAIMED -> RUNNING -> VERIFYING -> PR_OPEN
    const code1 = await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: fakeRunAgy,
      execGitleaksImpl: gitleaksOk,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(code1, 0);
    assert.equal(gh.createdPrs.length, 1);
    assert.equal(seenPrompts[0].includes("UNTRUSTED ISSUE TITLE"), false);
    assert.equal(gh.createdPrs[0].body.toLowerCase().includes("closes #20"), false);
    assert.match(gh.createdPrs[0].body, /AI/i);

    let st = readTaskState(env.stateDir, "UI-20");
    assert.equal(st.state, "PR_OPEN");
    assert.equal(st.fixRound, 0);
    const pr = gh.pulls[0];
    pr.head.sha = st.headSha;

    // 1st red CI -> FIXING (round 1) -> PR_OPEN
    gh.checkRunsBySha[st.headSha] = [
      { id: 101, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
      { id: 102, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: fakeRunAgy,
      execGitleaksImpl: gitleaksOk,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-20");
    assert.equal(st.state, "PR_OPEN");
    assert.equal(st.fixRound, 1);
    pr.head.sha = st.headSha;

    // 2nd red CI -> FIXING (round 2) -> PR_OPEN
    gh.checkRunsBySha[st.headSha] = [
      { id: 103, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
      { id: 104, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: fakeRunAgy,
      execGitleaksImpl: gitleaksOk,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-20");
    assert.equal(st.state, "PR_OPEN");
    assert.equal(st.fixRound, 2);
    pr.head.sha = st.headSha;

    // 3rd red CI -> BLOCKED (exceeds maxFixRounds=2)
    gh.checkRunsBySha[st.headSha] = [
      { id: 105, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
      { id: 106, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: fakeRunAgy,
      execGitleaksImpl: gitleaksOk,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-20");
    assert.equal(st.state, "BLOCKED");
    assert.equal(gh.createdPrs.length, 1, "No duplicate PRs created");

    // Token must not appear anywhere in state or posted comments
    const rawState = fs.readFileSync(path.join(env.stateDir, "tasks", "UI-20.json"), "utf8");
    assert.equal(rawState.includes(env.token), false);
    for (const c of gh.postedComments) {
      assert.equal(c.body.includes(env.token), false);
    }
  });

  it("resumes from every state without duplicate comments, pushes, or PRs, and detects body hash change", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({
      selfUserId: 900000099,
      issues: [
        {
          number: 30,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-30\nBranch: ai/UI-30-resume\nFiles:\n- apps/web/**\n\nWork.",
        },
      ],
    });

    // Simulate pre-existing open PR + existing marker written by selfUserId for VERIFYING crash recovery
    const wt = path.join(env.worktreeRoot, "UI-30");
    git(env.repoDir, ["worktree", "add", "-b", "ai/UI-30-resume", wt, "origin/main"]);
    git(wt, ["config", "user.email", "test01@example.com"]);
    git(wt, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wt, "apps", "web", "app.txt"), "resumed\n", "utf8");
    git(wt, ["add", "apps/web/app.txt"]);
    git(wt, ["commit", "-m", "feat(web): resume [UI-30]"]);
    const headSha = git(wt, ["rev-parse", "HEAD"]);
    git(wt, ["push", "origin", "refs/heads/ai/UI-30-resume:refs/heads/ai/UI-30-resume"]);

    gh.pulls.push({
      number: 77,
      html_url: "https://github.com/example-owner/example-repo/pull/77",
      state: "open",
      merged: false,
      head: { ref: "ai/UI-30-resume", sha: headSha },
    });
    // Spoofed marker from another user must be ignored, while selfUserId marker prevents duplicate
    gh.commentsByIssue[30] = [
      { id: 1, user: { id: 900000099 }, body: "Already reported <!-- agy-loop:UI-30:a1:pr-open -->" },
      { id: 2, user: { id: 900000555 }, body: "Spoof <!-- agy-loop:UI-30:a1:green -->" },
    ];

    const { hashIssueBody } = await import("./brief.mjs");
    writeTaskStateAtomic(env.stateDir, {
      taskId: "UI-30",
      issueNumber: 30,
      branch: "ai/UI-30-resume",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody(gh.issues[0].body),
      state: "VERIFYING",
      fixRound: 0,
      prNumber: null,
      prUrl: null,
      headSha,
      worktreeDir: wt,
      durations: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    assert.equal(gh.createdPrs.length, 0, "Should reuse existing open PR");
    assert.equal(gh.postedComments.length, 0, "Should not duplicate pr-open comment");
    let st = readTaskState(env.stateDir, "UI-30");
    assert.equal(st.state, "PR_OPEN");
    assert.equal(st.prNumber, 77);

    // Next run: CI green -> GREEN (posts green comment despite spoofed marker from 900000555)
    gh.checkRunsBySha[headSha] = [
      { id: 201, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success" },
      { id: 202, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "success" },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-30");
    assert.equal(st.state, "GREEN");
    assert.equal(gh.postedComments.length, 1);

    // Next run: PR merged -> DONE
    gh.pulls[0].state = "closed";
    gh.pulls[0].merged = true;
    gh.pulls[0].merged_at = "2026-12-02T00:00:00Z";
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-30");
    assert.equal(st.state, "DONE");
    assert.equal(gh.postedComments.length, 2);

    // Test PR closed without merge -> BLOCKED & body hash change -> BLOCKED
    writeTaskStateAtomic(env.stateDir, {
      ...st,
      taskId: "UI-31",
      issueNumber: 30,
      state: "PR_OPEN",
      bodySha256: "0".repeat(64),
    });
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    const st31 = readTaskState(env.stateDir, "UI-31");
    assert.equal(st31.state, "BLOCKED");
    assert.match(st31.blockedReason, /body/i);
  });

  it("blocks when PR is closed without merge", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const { hashIssueBody } = await import("./brief.mjs");
    const body = "Task: UI-40\nBranch: ai/UI-40-closed\nFiles:\n- apps/web/**";

    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 40,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body,
        },
      ],
      pulls: [
        {
          number: 80,
          html_url: "https://github.com/example-owner/example-repo/pull/80",
          state: "closed",
          merged: false,
          merged_at: null,
          head: { ref: "ai/UI-40-closed", sha: "1".repeat(40) },
        },
      ],
    });

    writeTaskStateAtomic(env.stateDir, {
      taskId: "UI-40",
      issueNumber: 40,
      branch: "ai/UI-40-closed",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody(body),
      state: "GREEN",
      fixRound: 0,
      prNumber: 80,
      prUrl: "https://github.com/example-owner/example-repo/pull/80",
      headSha: "1".repeat(40),
      worktreeDir: null,
      durations: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    const st = readTaskState(env.stateDir, "UI-40");
    assert.equal(st.state, "BLOCKED");
    assert.match(st.blockedReason, /closed/i);
  });

  it("resumes from CLAIMED, RUNNING, and FIXING without duplicates and blocks on agy auth/quota error", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const { hashIssueBody } = await import("./brief.mjs");
    const body = "Task: UI-50\nBranch: ai/UI-50-states\nFiles:\n- apps/web/**";

    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 50,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body,
        },
      ],
    });

    // Resume from CLAIMED -> RUNNING -> VERIFYING -> PR_OPEN
    writeTaskStateAtomic(env.stateDir, {
      taskId: "UI-50",
      issueNumber: 50,
      branch: "ai/UI-50-states",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody(body),
      state: "CLAIMED",
      fixRound: 0,
      prNumber: null,
      prUrl: null,
      headSha: null,
      worktreeDir: null,
      durations: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let seq = 0;
    const fakeAgy = async ({ cwd, statusPath }) => {
      seq++;
      fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), `s${seq}\n`, "utf8");
      git(cwd, ["config", "user.email", "test01@example.com"]);
      git(cwd, ["config", "user.name", "Test User 01"]);
      git(cwd, ["add", "apps/web/app.txt"]);
      git(cwd, ["commit", "-m", `feat(web): s${seq} [UI-50]`]);
      const headSha = git(cwd, ["rev-parse", "HEAD"]);
      fs.mkdirSync(path.dirname(statusPath), { recursive: true });
      fs.writeFileSync(
        statusPath,
        JSON.stringify({ task: "UI-50", state: "done", branch: "ai/UI-50-states", commit: headSha }),
        "utf8",
      );
      return { exitCode: 0, timedOut: false, outputTooLarge: false, authOrQuotaError: false };
    };

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: fakeAgy,
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    let st = readTaskState(env.stateDir, "UI-50");
    assert.equal(st.state, "PR_OPEN");
    assert.equal(gh.createdPrs.length, 1);

    // Simulate crash in RUNNING with valid status already written -> resumes directly to VERIFYING -> PR_OPEN without re-running agy
    let agyRuns = 0;
    writeTaskStateAtomic(env.stateDir, { ...st, state: "RUNNING" });
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => {
        agyRuns++;
        throw new Error("should not re-run agy when RUNNING already produced valid status");
      },
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(agyRuns, 0);
    assert.equal(gh.createdPrs.length, 1);

    // Simulate crash in FIXING -> resumes fix round, and agy auth error -> BLOCKED
    st = readTaskState(env.stateDir, "UI-50");
    writeTaskStateAtomic(env.stateDir, { ...st, state: "FIXING", fixRound: 1 });
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => ({
        exitCode: 1,
        timedOut: false,
        outputTooLarge: false,
        authError: true,
        quotaError: false,
      }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-50");
    assert.equal(st.state, "BLOCKED");
    assert.match(st.blockedReason, /auth/i);
  });

  it("stops with exit 1 on 401/403 and respects rate-limit cooldown across runs", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);

    let authCalls = 0;
    const errStream = { buf: "", write(s) { this.buf += s; } };
    const code401 = await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: async () => {
        authCalls++;
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          text: async () => `Bad token ${env.token}`,
        };
      },
      stdout: { write: () => {} },
      stderr: errStream,
    });
    assert.equal(code401, 1);
    assert.equal(authCalls, 1);
    assert.equal(errStream.buf.includes(env.token), false);

    let rlCalls = 0;
    let now = 1_700_000_000_000;
    const code429 = await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: async () => {
        rlCalls++;
        return {
          ok: false,
          status: 429,
          headers: new Headers({ "retry-after": "300" }),
          text: async () => "rate limited",
        };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(code429, 0);
    assert.equal(rlCalls, 1);

    // Subsequent run within 300s must exit 0 without calling GitHub API
    now += 60_000;
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: async () => {
        rlCalls++;
        throw new Error("should not call GitHub while rate limit active");
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(rlCalls, 1);
  });
});

describe("r2 review fixes (items 1, 2, 4, 5, 6, 7, 8, 9, 12)", () => {
  it("blocks without starting agy when guard files are missing, and blocks without push if guard is tampered during run (item 1)", async () => {
    const dir1 = makeTempDir();
    const env1 = setupEnvironment(dir1);
    fs.unlinkSync(path.join(env1.repoDir, ".agent", "bin", "agy-guard.js"));
    const gh1 = createFakeGitHubServer({
      issues: [
        {
          number: 61,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-61\nBranch: ai/UI-61-guard\nFiles:\n- apps/web/**",
        },
      ],
    });
    let agyStarted = false;
    await runPollerOnce({
      configPath: env1.configPath,
      fetchImpl: gh1.fetchImpl,
      runAgyImpl: async () => {
        agyStarted = true;
        return { exitCode: 0 };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(agyStarted, false);
    assert.equal(readTaskState(env1.stateDir, "UI-61").state, "BLOCKED");

    const dir2 = makeTempDir();
    const env2 = setupEnvironment(dir2);
    const gh2 = createFakeGitHubServer({
      issues: [
        {
          number: 62,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-62\nBranch: ai/UI-62-tamper\nFiles:\n- apps/web/**",
        },
      ],
    });
    await runPollerOnce({
      configPath: env2.configPath,
      fetchImpl: gh2.fetchImpl,
      runAgyImpl: async ({ cwd, statusPath }) => {
        // Tamper copied protocol inside worktree during agy execution
        fs.writeFileSync(path.join(cwd, ".agent", "AGENT_PROTOCOL.md"), "# Tampered\n", "utf8");
        fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), "v2\n", "utf8");
        git(cwd, ["config", "user.email", "test01@example.com"]);
        git(cwd, ["config", "user.name", "Test User 01"]);
        git(cwd, ["add", "apps/web/app.txt"]);
        git(cwd, ["commit", "-m", "feat: tamper [UI-62]"]);
        const headSha = git(cwd, ["rev-parse", "HEAD"]);
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        fs.writeFileSync(
          statusPath,
          JSON.stringify({ task: "UI-62", state: "done", branch: "ai/UI-62-tamper", commit: headSha }),
          "utf8",
        );
        return { exitCode: 0 };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(readTaskState(env2.stateDir, "UI-62").state, "BLOCKED");
    assert.equal(gh2.createdPrs.length, 0);
  });

  it("blocks with 'issue closed or label removed' in CLAIMED, RUNNING, and FIXING without starting agy (item 2)", async () => {
    const { hashIssueBody } = await import("./brief.mjs");
    for (const startState of ["CLAIMED", "RUNNING", "FIXING"]) {
      const dir = makeTempDir();
      const env = setupEnvironment(dir);
      const gh = createFakeGitHubServer({ issues: [] });
      writeTaskStateAtomic(env.stateDir, {
        taskId: "UI-70",
        issueNumber: 70,
        branch: "ai/UI-70-closed",
        files: ["apps/web/**"],
        bodySha256: hashIssueBody("Task: UI-70\nBranch: ai/UI-70-closed\nFiles:\n- apps/web/**"),
        state: startState,
        fixRound: startState === "FIXING" ? 1 : 0,
        attempt: 1,
        prNumber: null,
        prUrl: null,
        headSha: null,
        worktreeDir: null,
        durations: [],
        createdAt: new Date().toISOString(),
      });
      let agyCalled = false;
      await runPollerOnce({
        configPath: env.configPath,
        fetchImpl: gh.fetchImpl,
        runAgyImpl: async () => {
          agyCalled = true;
          return { exitCode: 0 };
        },
        stdout: { write: () => {} },
        stderr: { write: () => {} },
      });
      assert.equal(agyCalled, false, `agy must not start in ${startState} when issue missing`);
      const st = readTaskState(env.stateDir, "UI-70");
      assert.equal(st.state, "BLOCKED");
      assert.equal(st.blockedReason, "issue closed or label removed");
    }
  });

  it("does not stall queue on GREEN tasks: checks every GREEN task first, then runs next issue (item 4)", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const { hashIssueBody } = await import("./brief.mjs");
    const bodyA = "Task: UI-80\nBranch: ai/UI-80-green\nFiles:\n- apps/web/**";
    const bodyB = "Task: UI-81\nBranch: ai/UI-81-next\nFiles:\n- apps/web/**";

    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 80,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: bodyA,
        },
        {
          number: 81,
          state: "open",
          created_at: "2026-12-01T01:00:00Z",
          user: { id: 900000001, type: "User" },
          body: bodyB,
        },
      ],
      pulls: [
        {
          number: 180,
          html_url: "https://github.com/example-owner/example-repo/pull/180",
          state: "open",
          merged: false,
          merged_at: null,
          head: { ref: "ai/UI-80-green", sha: "a".repeat(40) },
        },
      ],
    });

    writeTaskStateAtomic(env.stateDir, {
      taskId: "UI-80",
      issueNumber: 80,
      branch: "ai/UI-80-green",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody(bodyA),
      state: "GREEN",
      attempt: 1,
      fixRound: 0,
      prNumber: 180,
      prUrl: "https://github.com/example-owner/example-repo/pull/180",
      headSha: "a".repeat(40),
      worktreeDir: null,
      durations: [],
      createdAt: "2026-12-01T00:05:00Z",
    });

    const agyTasks = [];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ cwd, statusPath }) => {
        agyTasks.push(cwd);
        fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), "next\n", "utf8");
        git(cwd, ["config", "user.email", "test01@example.com"]);
        git(cwd, ["config", "user.name", "Test User 01"]);
        git(cwd, ["add", "apps/web/app.txt"]);
        git(cwd, ["commit", "-m", "feat: next [UI-81]"]);
        const headSha = git(cwd, ["rev-parse", "HEAD"]);
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        fs.writeFileSync(
          statusPath,
          JSON.stringify({ task: "UI-81", state: "done", branch: "ai/UI-81-next", commit: headSha }),
          "utf8",
        );
        return { exitCode: 0 };
      },
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    assert.equal(agyTasks.length, 1);
    assert.equal(readTaskState(env.stateDir, "UI-80").state, "GREEN");
    assert.equal(readTaskState(env.stateDir, "UI-81").state, "PR_OPEN");

    // When PR #180 merges, next run transitions UI-80 to DONE while UI-81 stays PR_OPEN
    gh.pulls[0].state = "closed";
    gh.pulls[0].merged = true;
    gh.pulls[0].merged_at = "2026-12-02T00:00:00Z";
    gh.checkRunsBySha[readTaskState(env.stateDir, "UI-81").headSha] = [
      { id: 1, name: "ci", app: { slug: "github-actions" }, status: "in_progress", conclusion: null },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(readTaskState(env.stateDir, "UI-80").state, "DONE");
    assert.equal(readTaskState(env.stateDir, "UI-81").state, "PR_OPEN");
  });

  it("handles agy quota errors with notBefore = now + 60m, fresh initial worktree, same commit on fix round without using fixRound, and BLOCKED after 12 waits (item 5)", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    let now = 1_700_000_000_000;
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 90,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-90\nBranch: ai/UI-90-quota\nFiles:\n- apps/web/**",
        },
      ],
    });

    let calls = 0;
    // 1st run hits quota -> sets notBefore = now + 60m, stays CLAIMED
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ cwd }) => {
        calls++;
        // Dirty worktree to confirm next run gets a fresh worktree
        fs.writeFileSync(path.join(cwd, "apps", "web", "stale.txt"), "stale", "utf8");
        return { exitCode: 1, authError: false, quotaError: true };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(calls, 1);
    let st = readTaskState(env.stateDir, "UI-90");
    assert.equal(st.state, "CLAIMED");
    assert.equal(st.quotaWaits, 1);
    assert.equal(st.notBefore, now + 60 * 60 * 1000);

    // Run before notBefore -> skipped without calling agy
    now += 30 * 60 * 1000;
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => {
        calls++;
        return { exitCode: 0 };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(calls, 1);

    // Run after notBefore -> fresh worktree (no stale.txt), succeeds -> PR_OPEN
    now += 31 * 60 * 1000;
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ cwd, statusPath }) => {
        calls++;
        assert.equal(fs.existsSync(path.join(cwd, "apps", "web", "stale.txt")), false);
        fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), "v2\n", "utf8");
        git(cwd, ["config", "user.email", "test01@example.com"]);
        git(cwd, ["config", "user.name", "Test User 01"]);
        git(cwd, ["add", "apps/web/app.txt"]);
        git(cwd, ["commit", "-m", "feat: initial [UI-90]"]);
        const headSha = git(cwd, ["rev-parse", "HEAD"]);
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        fs.writeFileSync(
          statusPath,
          JSON.stringify({ task: "UI-90", state: "done", branch: "ai/UI-90-quota", commit: headSha }),
          "utf8",
        );
        return { exitCode: 0 };
      },
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(calls, 2);
    st = readTaskState(env.stateDir, "UI-90");
    assert.equal(st.state, "PR_OPEN");
    const initialSha = st.headSha;
    gh.pulls[0].head.sha = initialSha;

    // Red CI -> FIXING round 1 hits quota -> stays FIXING with fixRound=1 and same commit
    gh.checkRunsBySha[initialSha] = [
      { id: 301, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
      { id: 302, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
    ];
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ cwd }) => {
        assert.equal(git(cwd, ["rev-parse", "HEAD"]), initialSha);
        return { exitCode: 1, authError: false, quotaError: true };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-90");
    assert.equal(st.state, "FIXING");
    assert.equal(st.fixRound, 1, "Quota wait must not consume a fix round");
    assert.equal(st.notBefore, now + 60 * 60 * 1000);

    // Simulate 11 more quota waits (total 12), then 13th failure -> BLOCKED
    writeTaskStateAtomic(env.stateDir, { ...st, quotaWaits: 12, notBefore: now });
    await runPollerOnce({
      configPath: env.configPath,
      nowMs: () => now,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => ({ exitCode: 1, authError: false, quotaError: true }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-90");
    assert.equal(st.state, "BLOCKED");
    assert.match(st.blockedReason, /12/);
  });

  it("includes agent summary and questions in BLOCKED comment when agent reports blocked/failed without commit (item 6)", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 95,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-95\nBranch: ai/UI-95-q\nFiles:\n- apps/web/**",
        },
      ],
    });

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ statusPath }) => {
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        fs.writeFileSync(
          statusPath,
          JSON.stringify({
            task: "UI-95",
            state: "blocked",
            branch: "ai/UI-95-q",
            summary: "Missing API contract for badge color",
            questions: [{ id: "Q1", question: "Should critical badges use red or amber?" }],
          }),
          "utf8",
        );
        return { exitCode: 0 };
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    const st = readTaskState(env.stateDir, "UI-95");
    assert.equal(st.state, "BLOCKED");
    const blockedComment = gh.postedComments.find((c) => c.body.includes(":blocked-status-"));
    assert.ok(blockedComment);
    assert.match(blockedComment.body, /Missing API contract for badge color/);
    assert.match(blockedComment.body, /Should critical badges use red or amber\?/);
  });

  it("counts consecutive push failures and blocks after 3, or at once on non-fast-forward (item 7)", async () => {
    const { hashIssueBody } = await import("./brief.mjs");
    const body = "Task: UI-96\nBranch: ai/UI-96-push\nFiles:\n- apps/web/**";

    // Case A: 3 consecutive generic push failures -> BLOCKED on 3rd
    const dirA = makeTempDir();
    const envA = setupEnvironment(dirA);
    const ghA = createFakeGitHubServer({
      issues: [
        {
          number: 96,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body,
        },
      ],
    });
    const wtA = path.join(envA.worktreeRoot, "UI-96");
    git(envA.repoDir, ["worktree", "add", "-b", "ai/UI-96-push", wtA, "origin/main"]);
    git(wtA, ["config", "user.email", "test01@example.com"]);
    git(wtA, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wtA, "apps", "web", "app.txt"), "v2\n", "utf8");
    git(wtA, ["add", "apps/web/app.txt"]);
    git(wtA, ["commit", "-m", "feat: push fail test [UI-96]"]);
    // Point origin to a missing bare path so push fails with generic error
    git(wtA, ["remote", "set-url", "origin", path.join(dirA, "missing-remote.git")]);

    writeTaskStateAtomic(envA.stateDir, {
      taskId: "UI-96",
      issueNumber: 96,
      branch: "ai/UI-96-push",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody(body),
      state: "VERIFYING",
      attempt: 1,
      fixRound: 0,
      worktreeDir: wtA,
      durations: [],
      createdAt: new Date().toISOString(),
    });

    for (let i = 1; i <= 2; i++) {
      const code = await runPollerOnce({
        configPath: envA.configPath,
        fetchImpl: ghA.fetchImpl,
        execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
        stdout: { write: () => {} },
        stderr: { write: () => {} },
      });
      assert.equal(code, 1);
      const st = readTaskState(envA.stateDir, "UI-96");
      assert.equal(st.state, "VERIFYING");
      assert.equal(st.consecutivePushFailures, i);
    }
    const code3 = await runPollerOnce({
      configPath: envA.configPath,
      fetchImpl: ghA.fetchImpl,
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(code3, 0);
    assert.equal(readTaskState(envA.stateDir, "UI-96").state, "BLOCKED");

    // Case B: non-fast-forward rejection -> BLOCKED immediately
    const dirB = makeTempDir();
    const envB = setupEnvironment(dirB);
    const ghB = createFakeGitHubServer({
      issues: [
        {
          number: 97,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: "Task: UI-97\nBranch: ai/UI-97-nff\nFiles:\n- apps/web/**",
        },
      ],
    });
    // Advance remote branch ahead of local worktree branch
    const wtOther = path.join(dirB, "wt-other");
    git(envB.repoDir, ["worktree", "add", "-b", "ai/UI-97-nff", wtOther, "origin/main"]);
    git(wtOther, ["config", "user.email", "test01@example.com"]);
    git(wtOther, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wtOther, "apps", "web", "app.txt"), "remote-ahead\n", "utf8");
    git(wtOther, ["add", "apps/web/app.txt"]);
    git(wtOther, ["commit", "-m", "feat: remote ahead"]);
    git(wtOther, ["push", "origin", "refs/heads/ai/UI-97-nff:refs/heads/ai/UI-97-nff"]);
    git(envB.repoDir, ["worktree", "remove", "--force", wtOther]);
    git(envB.repoDir, ["branch", "-D", "ai/UI-97-nff"]);

    const wtB = path.join(envB.worktreeRoot, "UI-97");
    git(envB.repoDir, ["worktree", "add", "-b", "ai/UI-97-nff", wtB, "origin/main"]);
    git(wtB, ["config", "user.email", "test01@example.com"]);
    git(wtB, ["config", "user.name", "Test User 01"]);
    fs.writeFileSync(path.join(wtB, "apps", "web", "app.txt"), "diverged\n", "utf8");
    git(wtB, ["add", "apps/web/app.txt"]);
    git(wtB, ["commit", "-m", "feat: diverged [UI-97]"]);

    writeTaskStateAtomic(envB.stateDir, {
      taskId: "UI-97",
      issueNumber: 97,
      branch: "ai/UI-97-nff",
      files: ["apps/web/**"],
      bodySha256: hashIssueBody("Task: UI-97\nBranch: ai/UI-97-nff\nFiles:\n- apps/web/**"),
      state: "VERIFYING",
      attempt: 1,
      fixRound: 0,
      worktreeDir: wtB,
      durations: [],
      createdAt: new Date().toISOString(),
    });
    await runPollerOnce({
      configPath: envB.configPath,
      fetchImpl: ghB.fetchImpl,
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    const stB = readTaskState(envB.stateDir, "UI-97");
    assert.equal(stB.state, "BLOCKED");
    assert.match(stB.blockedReason, /non-fast-forward/i);
  });

  it("posts claim comment once, stores new hash on body-changed block, and restarts BLOCKED without PR at attempt+1 on further body edit (items 8 & 9)", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const body1 = "Task: UI-98\nBranch: ai/UI-98-retry\nFiles:\n- apps/web/**\n\nv1";
    const gh = createFakeGitHubServer({
      issues: [
        {
          number: 98,
          state: "open",
          created_at: "2026-12-01T00:00:00Z",
          user: { id: 900000001, type: "User" },
          body: body1,
        },
      ],
    });

    // Attempt 1 fails with auth error -> posts claim comment (a1:claimed) + blocked comment (a1:blocked-...)
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => ({ exitCode: 1, authError: true, quotaError: false }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });

    let st = readTaskState(env.stateDir, "UI-98");
    assert.equal(st.state, "BLOCKED");
    assert.equal(st.attempt, 1);
    const claimA1 = gh.postedComments.filter((c) => c.body.includes("<!-- agy-loop:UI-98:a1:claimed -->"));
    assert.equal(claimA1.length, 1);
    assert.match(claimA1[0].body, /UI-98/);
    assert.match(claimA1[0].body, /ai\/UI-98-retry/);
    assert.match(claimA1[0].body, /attempt.*1/i);

    // Next run with unchanged body -> stays BLOCKED, no duplicate comments
    const countBefore = gh.postedComments.length;
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(gh.postedComments.length, countBefore);
    assert.equal(readTaskState(env.stateDir, "UI-98").state, "BLOCKED");

    // Edit body -> re-claims at attempt 2, posts a2:claimed, succeeds -> PR_OPEN
    gh.issues[0].body = "Task: UI-98\nBranch: ai/UI-98-retry\nFiles:\n- apps/web/**\n\nv2";
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async ({ cwd, statusPath }) => {
        fs.writeFileSync(path.join(cwd, "apps", "web", "app.txt"), "v2\n", "utf8");
        git(cwd, ["config", "user.email", "test01@example.com"]);
        git(cwd, ["config", "user.name", "Test User 01"]);
        git(cwd, ["add", "apps/web/app.txt"]);
        git(cwd, ["commit", "-m", "feat: attempt 2 [UI-98]"]);
        const headSha = git(cwd, ["rev-parse", "HEAD"]);
        fs.mkdirSync(path.dirname(statusPath), { recursive: true });
        fs.writeFileSync(
          statusPath,
          JSON.stringify({ task: "UI-98", state: "done", branch: "ai/UI-98-retry", commit: headSha }),
          "utf8",
        );
        return { exitCode: 0 };
      },
      execGitleaksImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-98");
    assert.equal(st.attempt, 2);
    assert.equal(st.state, "PR_OPEN");
    assert.equal(
      gh.postedComments.filter((c) => c.body.includes("<!-- agy-loop:UI-98:a2:claimed -->")).length,
      1,
    );
    assert.equal(
      gh.postedComments.filter((c) => c.body.includes("<!-- agy-loop:UI-98:a2:pr-open -->")).length,
      1,
    );

    // Edit body while PR_OPEN -> blocked-body-changed stores the NEW hash so next run does not auto-restart
    const body3 = "Task: UI-98\nBranch: ai/UI-98-retry\nFiles:\n- apps/web/**\n\nv3";
    const { hashIssueBody } = await import("./brief.mjs");
    gh.issues[0].body = body3;
    // Also test a task with no PR that gets blocked for body-changed
    writeTaskStateAtomic(env.stateDir, {
      ...st,
      taskId: "UI-99",
      issueNumber: 98,
      state: "CLAIMED",
      prNumber: null,
      prUrl: null,
      bodySha256: hashIssueBody(gh.issues[0].body.replace("v3", "v2")),
    });
    // Mark UI-98 DONE so UI-99 is active
    writeTaskStateAtomic(env.stateDir, { ...st, state: "DONE" });

    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    const st99 = readTaskState(env.stateDir, "UI-99");
    assert.equal(st99.state, "BLOCKED");
    assert.equal(st99.bodySha256, hashIssueBody(body3));

    // Subsequent run without further edit -> UI-99 stays BLOCKED
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => {
        throw new Error("must not restart until a further edit");
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(readTaskState(env.stateDir, "UI-99").state, "BLOCKED");
  });

  it("writes redacted timestamped local log to stateDir/poller.log, rotates once at limit, and writes no file in --dry-run (item 12)", async () => {
    const dir = makeTempDir();
    const env = setupEnvironment(dir);
    const gh = createFakeGitHubServer({ issues: [] });

    // Dry run must write zero files in stateDir (including poller.log)
    await runPollerOnce({
      configPath: env.configPath,
      dryRun: true,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(fs.existsSync(path.join(env.stateDir, "poller.log")), false);

    // Normal run writes redacted timestamped log and rotates at threshold
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: async () => {
        throw new Error(`Boom with ${env.token}`);
      },
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    const logPath = path.join(env.stateDir, "poller.log");
    assert.equal(fs.existsSync(logPath), true);
    const logText = fs.readFileSync(logPath, "utf8");
    assert.match(logText, /^\[\d{4}-\d{2}-\d{2}T/);
    assert.equal(logText.includes(env.token), false);

    // Trigger rotation by passing small maxLogBytes override
    fs.writeFileSync(logPath, "x".repeat(200), "utf8");
    await runPollerOnce({
      configPath: env.configPath,
      maxLogBytes: 100,
      fetchImpl: gh.fetchImpl,
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    assert.equal(fs.existsSync(path.join(env.stateDir, "poller.log.1")), true);
    assert.equal(fs.existsSync(logPath), true);
    assert.ok(fs.statSync(logPath).size < 200);
  });
});
