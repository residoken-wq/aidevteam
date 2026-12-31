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

  const config = {
    repo: "example-owner/example-repo",
    label: "agy-ready",
    allowedAuthorIds: [900000001],
    repoDir,
    worktreeRoot,
    stateDir,
    tokenFile,
    agyBin: "agy",
    agyModel: "gemini-2.5-pro",
    agySettings: "agy/settings.json",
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

    assert.equal(comment.includes("<!-- agy-loop:UI-2:blocked -->"), true);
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
      { id: 1, user: { id: 900000099 }, body: "Already reported <!-- agy-loop:UI-30:pr-open -->" },
      { id: 2, user: { id: 900000555 }, body: "Spoof <!-- agy-loop:UI-30:green -->" },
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

    // Simulate crash in FIXING -> resumes fix round, and agy quota error -> BLOCKED
    st = readTaskState(env.stateDir, "UI-50");
    writeTaskStateAtomic(env.stateDir, { ...st, state: "FIXING", fixRound: 1 });
    await runPollerOnce({
      configPath: env.configPath,
      fetchImpl: gh.fetchImpl,
      runAgyImpl: async () => ({
        exitCode: 1,
        timedOut: false,
        outputTooLarge: false,
        authOrQuotaError: true,
      }),
      stdout: { write: () => {} },
      stderr: { write: () => {} },
    });
    st = readTaskState(env.stateDir, "UI-50");
    assert.equal(st.state, "BLOCKED");
    assert.match(st.blockedReason, /quota|auth/i);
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
