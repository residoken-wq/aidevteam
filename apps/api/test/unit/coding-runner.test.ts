import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalContractSha256, type CodingPatchInput, type CodingPatchProposal, type TaskContract } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncRepoMirror } from "@aidevteam/worker-runtime";
import { pathToFileURL } from "node:url";
import { RepoSyncError } from "../../src/github/repo-sync";
import { ManagerError } from "../../src/manager/errors";
import {
  CodingRunner,
  parseApprovedContract,
  runBranchName,
  type CodingPatchProposer,
  type CodingRunContext,
  type CodingRunnerOptions,
} from "../../src/runs/coding-runner";

const RUN_ID = "3f2a9c1e-0000-4000-8000-000000000001";
const ORG_ID = "11111111-1111-4111-8111-111111111111";

const contract: TaskContract = {
  version: 1,
  objective: "Đổi hằng số a thành 2",
  acceptanceCriteria: [{ id: "AC-1", text: "a bằng 2" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: ["src/b.ts"],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

const PATCH = ["--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-export const a = 1;", "+export const a = 2;", ""].join("\n");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim();
}

class FakeProposer implements CodingPatchProposer {
  calls: CodingPatchInput[] = [];
  constructor(private readonly result: CodingPatchProposal | Error) {}
  async proposePatch(_orgId: string, input: CodingPatchInput): Promise<CodingPatchProposal> {
    this.calls.push(input);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

describe("CodingRunner (D-6, D6-1)", { timeout: 60_000 }, () => {
  let tmp: string;
  let repoRoot: string;
  let worktreeRoot: string;
  let repo: string;
  let baseSha: string;

  const ctx = (over: Partial<CodingRunContext> = {}): CodingRunContext => ({
    orgId: ORG_ID,
    orgSlug: "acme",
    projectSlug: "shop",
    taskNumber: 7,
    title: "Đổi hằng số",
    description: "Mô tả giả",
    contract,
    contractApprovedSha256: canonicalContractSha256(contract),
    ...over,
  });

  const runner = (proposer: CodingPatchProposer, context: CodingRunContext | null = ctx()) =>
    new CodingRunner({} as Pool, proposer, { repoRoot, worktreeRoot, baseRef: "main", loadContext: async () => context });

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "coding-runner-")));
    repoRoot = path.join(tmp, "repos");
    worktreeRoot = path.join(tmp, "worktrees");
    repo = path.join(repoRoot, "acme", "shop");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.mkdirSync(path.join(repo, "deploy"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(repo, "src", "b.ts"), "export const b = 1;\n");
    fs.writeFileSync(path.join(repo, "deploy", "x.sh"), "echo x\n");
    fs.writeFileSync(path.join(repo, "README.md"), "# test\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init");
    baseSha = git(repo, "rev-parse", "HEAD");
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("commits the proposed patch on a per-run ai/* branch and leaves main untouched", async () => {
    const proposer = new FakeProposer({ summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] });
    const out = await runner(proposer).run({ runId: RUN_ID, attempt: 1 });

    const branch = runBranchName(7, "Đổi hằng số", RUN_ID);
    expect(branch).toMatch(/^ai\/t7-.*-000000000001$/);
    expect(runBranchName(7, "x".repeat(300), RUN_ID).length).toBeLessThanOrEqual(103);
    expect(out.status).toBe("SUCCESS");
    const head = git(repo, "rev-parse", `refs/heads/${branch}`);
    expect(out.summary).toContain(branch);
    expect(out.summary).toContain(head);
    expect(out.summary).toContain("not pushed");
    expect(git(repo, "show", `${head}:src/a.ts`)).toBe("export const a = 2;");
    expect(git(repo, "rev-parse", `${head}^`)).toBe(baseSha);
    expect(git(repo, "log", "-1", "--format=%an", head)).toBe("aidevteam-agent");
    expect(git(repo, "rev-parse", "refs/heads/main")).toBe(baseSha);
    // Worktree directory removed; the commit lives on the branch.
    expect(fs.existsSync(path.join(worktreeRoot, RUN_ID))).toBe(false);

    // Only allowed, non-forbidden, non-protected files were sent.
    expect(proposer.calls).toHaveLength(1);
    expect(proposer.calls[0]!.files.map((f) => f.path)).toEqual(["src/a.ts"]);
    expect(proposer.calls[0]!.taskDescription).toContain("AC-1: a bằng 2");
  });

  it("MO-10: reports worktree path and before/after bytes on cleanup even when the run fails", async () => {
    const events: Array<{ runId: string; worktreePath: string; bytesBefore: number; bytesAfter: number; removed: boolean }> = [];
    const failingProposer = new FakeProposer(new ManagerError("budget_exceeded", "budget exceeded"));
    const r = new CodingRunner({} as Pool, failingProposer, {
      repoRoot,
      worktreeRoot,
      baseRef: "main",
      loadContext: async () => ctx(),
      onWorkspaceCleanup: (ev) => events.push(ev),
    });
    const out = await r.run({ runId: RUN_ID, attempt: 1 });
    expect(out).toEqual({ status: "FAILED", summary: "adapter_budget_exceeded" });
    expect(events).toHaveLength(1);
    expect(events[0]!.runId).toBe(RUN_ID);
    expect(events[0]!.worktreePath).toBe(path.join(worktreeRoot, RUN_ID));
    expect(events[0]!.bytesBefore).toBeGreaterThan(0);
    expect(events[0]!.bytesAfter).toBe(0);
    expect(events[0]!.removed).toBe(true);
  });

  it("refuses a task whose contract is not approved (or changed since approval) without calling the adapter", async () => {
    const proposer = new FakeProposer({ summary: "x", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] });
    for (const sha of [null, "0".repeat(64)]) {
      const out = await runner(proposer, ctx({ contractApprovedSha256: sha })).run({ runId: RUN_ID, attempt: 1 });
      expect(out).toEqual({ status: "FAILED", summary: "contract_not_approved" });
    }
    expect(proposer.calls).toHaveLength(0);
  });

  it("fails closed when no file matches allowedPaths", async () => {
    const narrow = { ...contract, allowedPaths: ["docs/**"] };
    const proposer = new FakeProposer({ summary: "x", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] });
    const out = await runner(proposer, ctx({ contract: narrow, contractApprovedSha256: canonicalContractSha256(narrow) })).run({
      runId: RUN_ID,
      attempt: 1,
    });
    expect(out).toEqual({ status: "FAILED", summary: "no_matching_files" });
    expect(proposer.calls).toHaveLength(0);
  });

  it("fails when the repository for the project is missing", async () => {
    const out = await runner(new FakeProposer(new Error("unused")), ctx({ projectSlug: "other" })).run({ runId: RUN_ID, attempt: 1 });
    expect(out).toEqual({ status: "FAILED", summary: "repo_not_found" });
  });

  it("fails when the patch does not apply or touches a file that was not sent", async () => {
    const bad = PATCH.replace("-export const a = 1;", "-export const a = 9;");
    const out1 = await runner(new FakeProposer({ summary: "x", patch: bad, touchedPaths: ["src/a.ts"], notes: [] })).run({
      runId: RUN_ID,
      attempt: 1,
    });
    expect(out1).toEqual({ status: "FAILED", summary: "patch_does_not_apply" });

    const out2 = await runner(new FakeProposer({ summary: "x", patch: PATCH, touchedPaths: ["src/b.ts"], notes: [] })).run({
      runId: "3f2a9c1e-0000-4000-8000-000000000002",
      attempt: 1,
    });
    expect(out2).toEqual({ status: "FAILED", summary: "patch_outside_selection" });
    expect(git(repo, "rev-parse", "refs/heads/main")).toBe(baseSha);
  });

  it("maps adapter errors to a code without provider details", async () => {
    const out = await runner(new FakeProposer(new ManagerError("budget_exceeded", "Claude coding monthly budget exceeded"))).run({
      runId: RUN_ID,
      attempt: 1,
    });
    expect(out).toEqual({ status: "FAILED", summary: "adapter_budget_exceeded" });
    const out2 = await runner(new FakeProposer(new Error("connect ECONNREFUSED 10.0.0.1:443 key=sk-ant-xyz"))).run({
      runId: "3f2a9c1e-0000-4000-8000-000000000003",
      attempt: 1,
    });
    expect(out2).toEqual({ status: "FAILED", summary: "runner_error" });
  });

  it("D6-2: syncs the project repo into a bare mirror first and starts from the ref the sync returns", async () => {
    // The plain repo from beforeEach acts as the GitHub remote; the runner works on a fresh mirror.
    const remote = repo;
    const mirrorRoot = path.join(tmp, "mirrors");
    const targets: unknown[] = [];
    const proposer = new FakeProposer({ summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] });
    const r = new CodingRunner({} as Pool, proposer, {
      repoRoot: mirrorRoot,
      worktreeRoot,
      baseRef: "main",
      loadContext: async () => ctx(),
      syncRepo: async (target) => {
        targets.push(target);
        await syncRepoMirror({
          repoRoot: target.repoRoot,
          repoPath: target.repoPath,
          fullName: "example-org/example-repo",
          token: "ghs_FAKEtokenFORtests0123456789",
          testRemoteUrl: pathToFileURL(remote).href,
        });
        return { baseRef: "refs/remotes/origin/main" };
      },
    });
    const out = await r.run({ runId: RUN_ID, attempt: 1 });
    expect(out.status).toBe("SUCCESS");
    const mirror = path.join(mirrorRoot, "acme", "shop");
    expect(targets).toEqual([{ orgId: ORG_ID, projectSlug: "shop", repoRoot: mirrorRoot, repoPath: mirror, runId: RUN_ID }]);
    const branch = runBranchName(7, "Đổi hằng số", RUN_ID);
    const head = git(mirror, "rev-parse", `refs/heads/${branch}`);
    expect(git(mirror, "rev-parse", `${head}^`)).toBe(baseSha);
    expect(git(mirror, "show", `${head}:src/a.ts`)).toBe("export const a = 2;");
    // The remote itself is never written to.
    expect(() => git(remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`)).toThrow();

    // A sync failure stops the run before Claude is called.
    const failing = new CodingRunner({} as Pool, proposer, {
      repoRoot: mirrorRoot,
      worktreeRoot,
      baseRef: "main",
      loadContext: async () => ctx(),
      syncRepo: async () => {
        throw new RepoSyncError("repo_not_linked");
      },
    });
    expect(await failing.run({ runId: "3f2a9c1e-0000-4000-8000-000000000009", attempt: 1 })).toEqual({
      status: "FAILED",
      summary: "repo_not_linked",
    });
    expect(proposer.calls).toHaveLength(1);
  });

  it("D6-3: publishes the verified branch as a draft PR and reports a publish failure as FAILED", async () => {
    const proposer = new FakeProposer({ summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] });
    const published: Array<Record<string, unknown>> = [];
    const ok = new CodingRunner({} as Pool, proposer, {
      repoRoot,
      worktreeRoot,
      baseRef: "main",
      loadContext: async () => ctx(),
      publish: async (t) => {
        published.push(t);
        return { prNumber: 12, htmlUrl: "https://github.com/example-org/example-repo/pull/12" };
      },
    });
    const out = await ok.run({ runId: RUN_ID, attempt: 1 });
    const branch = runBranchName(7, "Đổi hằng số", RUN_ID);
    const head = git(repo, "rev-parse", `refs/heads/${branch}`);
    expect(out).toEqual({
      status: "SUCCESS",
      summary: `draft PR #12 https://github.com/example-org/example-repo/pull/12 from ${branch} at ${head}: 1 file(s), 6 patch line(s); needs human review`,
    });
    expect(published).toEqual([
      {
        orgId: ORG_ID,
        projectSlug: "shop",
        repoRoot,
        repoPath: repo,
        branch,
        headSha: head,
        taskNumber: 7,
        taskTitle: "Đổi hằng số",
        runId: RUN_ID,
        onPushed: expect.any(Function),
        summary: "set a to 2",
      },
    ]);

    const failing = new CodingRunner({} as Pool, proposer, {
      repoRoot,
      worktreeRoot,
      baseRef: "main",
      loadContext: async () => ctx(),
      publish: async () => {
        throw new RepoSyncError("publish_push_failed");
      },
    });
    expect(await failing.run({ runId: "3f2a9c1e-0000-4000-8000-000000000010", attempt: 1 })).toEqual({
      status: "FAILED",
      summary: "publish_push_failed",
    });
  });

  it("D6-5: runs contract tests on the committed worktree before publishing, and never publishes untested work", async () => {
    const withTests = { ...contract, testCommands: [["pnpm", "test"]] };
    const context = ctx({ contract: withTests, contractApprovedSha256: canonicalContractSha256(withTests) });
    const patch = { summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] };
    const published: string[] = [];
    const publish = async (t: { branch: string }) => {
      published.push(t.branch);
      return { prNumber: 9, htmlUrl: "https://github.com/example-org/example-repo/pull/9" };
    };
    const make = (runTests?: ConstructorParameters<typeof CodingRunner>[2]["runTests"]) =>
      new CodingRunner(null, new FakeProposer(patch), {
        repoRoot,
        worktreeRoot,
        baseRef: "main",
        loadContext: async () => context,
        publish,
        runTests,
      });

    const seen: Array<{ commands: string[][]; content: string }> = [];
    const passed = await make(async (input) => {
      seen.push({ commands: input.commands, content: fs.readFileSync(path.join(input.workspacePath, "src", "a.ts"), "utf8") });
      return { status: "passed", results: [{ index: 0, exitCode: 0, timedOut: false, outputTail: "" }] };
    }).run({ runId: RUN_ID, attempt: 1 });
    expect(passed.status).toBe("SUCCESS");
    expect(passed.summary).toContain("1 test command(s) passed");
    expect(passed.summary).toContain("draft PR #9");
    expect(seen).toEqual([{ commands: [["pnpm", "test"]], content: "export const a = 2;\n" }]);
    expect(published).toHaveLength(1);

    const runId2 = "3f2a9c1e-0000-4000-8000-000000000002";
    const failed = await make(async () => ({
      status: "failed",
      results: [{ index: 0, exitCode: 1, timedOut: false, outputTail: "FAIL a.test.ts expected 2" }],
    })).run({ runId: runId2, attempt: 1 });
    expect(failed.status).toBe("FAILED");
    expect(failed.summary).toBe("tests_failed: command 1 exit 1 — FAIL a.test.ts expected 2");
    expect(published).toHaveLength(1);

    const runId3 = "3f2a9c1e-0000-4000-8000-000000000003";
    const noSandbox = await make().run({ runId: runId3, attempt: 1 });
    expect(noSandbox.status).toBe("SUCCESS");
    expect(noSandbox.summary).toContain("1 test command(s) not run (no sandbox)");
    expect(noSandbox.summary).toContain("not pushed");
    expect(published).toHaveLength(1);

    const runId4 = "3f2a9c1e-0000-4000-8000-000000000004";
    const expectedWs = path.join(worktreeRoot, runId4);
    const aclFailed = await make(async (input) => ({
      status: "acl_failed",
      results: [],
      reason: `setfacl exit 1 — ${input.workspacePath}: Operation not supported`,
    })).run({ runId: runId4, attempt: 1 });
    expect(aclFailed.status).toBe("FAILED");
    expect(aclFailed.summary).toMatch(/^tests_sandbox_acl_failed: setfacl exit 1/);
    expect(aclFailed.summary).not.toContain(expectedWs);
    expect(published).toHaveLength(1);
  });

  describe("RUN-PROGRESS-1: milestones", () => {
    type Tests = Awaited<ReturnType<NonNullable<CodingRunnerOptions["runTests"]>>>;
    const withTests = { ...contract, testCommands: [["pnpm", "test"]] };
    const passed: Tests = { status: "passed", results: [{ index: 0, exitCode: 0, timedOut: false, outputTail: "private output" }] };

    async function runWithMilestones(over: Partial<CodingRunnerOptions> = {}, tests: Tests = passed, signal?: AbortSignal) {
      const sent: unknown[] = [];
      const r = new CodingRunner(null, new FakeProposer({ summary: "private summary", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] }), {
        repoRoot,
        worktreeRoot,
        baseRef: "main",
        loadContext: async () => ctx({ contract: withTests, contractApprovedSha256: canonicalContractSha256(withTests) }),
        runTests: async () => tests,
        publish: async (t) => {
          t.onPushed?.();
          return { prNumber: 1, htmlUrl: "https://github.com/example-org/example-repo/pull/1" };
        },
        milestones: () => (m) => void sent.push(m),
        ...over,
      });
      return { out: await r.run({ runId: RUN_ID, attempt: 1, signal }), sent };
    }

    it("reports the fixed steps in order, with the test exit code as the only detail", async () => {
      const { out, sent } = await runWithMilestones();
      expect(out.status).toBe("SUCCESS");
      expect(sent).toEqual([
        { milestone: "repo_prepared" },
        { milestone: "agent_started" },
        { milestone: "patch_ready" },
        { milestone: "tests_started" },
        { milestone: "tests_finished", exitCode: 0 },
        { milestone: "push_done" },
      ]);
    });

    it.each<[string, Tests, number | null]>([
      ["failed", { status: "failed", results: [{ index: 0, exitCode: 0, timedOut: false, outputTail: "" }, { index: 1, exitCode: 3, timedOut: false, outputTail: "private" }] }, 3],
      ["timeout", { status: "timeout", results: [{ index: 0, exitCode: 137, timedOut: true, outputTail: "" }] }, null],
      ["error", { status: "error", results: [{ index: 0, exitCode: null, timedOut: false, outputTail: "" }] }, null],
      ["out of range", { status: "failed", results: [{ index: 0, exitCode: 3221225477, timedOut: false, outputTail: "" }] }, null],
    ])("tests that end with %s report the last command's exit code or null, and no push", async (_label, tests, exitCode) => {
      const { out, sent } = await runWithMilestones({}, tests);
      expect(out.status).toBe("FAILED");
      expect(sent.at(-1)).toEqual({ milestone: "tests_finished", exitCode });
    });

    it("a reporter that throws, at creation or on a milestone, does not change the run", async () => {
      const boom = () => {
        throw new Error("reporter down");
      };
      const plain = (await runWithMilestones()).out;
      git(repo, "branch", "-D", runBranchName(7, "Đổi hằng số", RUN_ID));
      const onSend = (await runWithMilestones({ milestones: () => boom })).out;
      git(repo, "branch", "-D", runBranchName(7, "Đổi hằng số", RUN_ID));
      const onCreate = (await runWithMilestones({ milestones: boom })).out;
      const strip = (o: { status: string; summary: string }) => ({ ...o, summary: o.summary.replace(/[0-9a-f]{40}/, "<sha>") });
      expect(strip(onSend)).toEqual(strip(plain));
      expect(strip(onCreate)).toEqual(strip(plain));
    });

    it("reports nothing after an abort", async () => {
      const controller = new AbortController();
      const { sent } = await runWithMilestones(
        {
          runTests: async () => {
            controller.abort();
            return passed;
          },
        },
        passed,
        controller.signal,
      );
      expect(sent.at(-1)).toEqual({ milestone: "tests_started" });
    });
  });

  describe("RUN-CANCEL-1: abort", () => {
    const withTests = { ...contract, testCommands: [["pnpm", "test"]] };
    type Stage = "context" | "sync" | "prepare" | "propose" | "tests" | "publish";

    /** Runs with every stage succeeding, so only the abort can stop the run. Aborts inside `abortIn`. */
    async function runAborting(abortIn: Stage | "before" | null) {
      const controller = new AbortController();
      const { signal } = controller;
      const reached: string[] = [];
      const signals: Array<AbortSignal | undefined> = [];
      const enter = (stage: Stage) => {
        reached.push(stage);
        if (stage === abortIn) controller.abort();
      };
      if (abortIn === "before") controller.abort();
      const cleanups: boolean[] = [];
      const r = new CodingRunner(
        null,
        {
          proposePatch: async (_org, _input, _runId, s) => {
            signals.push(s);
            enter("propose");
            return { summary: "set a to 2", patch: PATCH, touchedPaths: ["src/a.ts"], notes: [] };
          },
        },
        {
          repoRoot,
          worktreeRoot,
          baseRef: "main",
          loadContext: async () => {
            enter("context");
            return ctx({ contract: withTests, contractApprovedSha256: canonicalContractSha256(withTests) });
          },
          syncRepo: async (t) => {
            signals.push(t.signal);
            enter("sync");
            return { baseRef: "main" };
          },
          runTests: async (t) => {
            signals.push(t.signal);
            enter("tests");
            return { status: "passed", results: [] };
          },
          publish: async (t) => {
            signals.push(t.signal);
            enter("publish");
            return { prNumber: 1, htmlUrl: "https://github.com/example-org/example-repo/pull/1" };
          },
          onWorkspaceCleanup: (e) => cleanups.push(e.removed),
        },
      );
      const worktree = path.join(worktreeRoot, RUN_ID);
      // `prepare` has no hook: abort as soon as git creates the worktree directory.
      const watcher =
        abortIn === "prepare"
          ? setInterval(() => {
              if (fs.existsSync(worktree)) controller.abort();
            }, 1)
          : null;
      const out = await r.run({ runId: RUN_ID, attempt: 1, signal });
      if (watcher) clearInterval(watcher);
      expect(fs.existsSync(worktree)).toBe(false);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(signals.every((s) => s === signal)).toBe(true);
      return { out, reached, cleanups };
    }

    const branchHead = () => git(repo, "rev-parse", `refs/heads/${runBranchName(7, "Đổi hằng số", RUN_ID)}`);

    it.each<[Stage | "before", string[]]>([
      ["before", []],
      ["context", ["context"]],
      ["sync", ["context", "sync"]],
      ["prepare", ["context", "sync"]],
      ["propose", ["context", "sync", "propose"]],
      ["tests", ["context", "sync", "propose", "tests"]],
    ])("stops after an abort in stage %s without publishing, and still removes the worktree", async (stage, expected) => {
      const { out, reached, cleanups } = await runAborting(stage);
      expect(out).toEqual({ status: "FAILED", summary: "run_interrupted" });
      expect(reached).toEqual(expected);
      expect(cleanups).toEqual(["prepare", "propose", "tests"].includes(stage) ? [true] : []);
      // A patch that arrives after the abort is not applied.
      if (stage === "propose") expect(branchHead()).toBe(baseSha);
    });

    it("reports what a publish that was already in flight did, and is unaffected by a signal that never aborts", async () => {
      const inFlight = await runAborting("publish");
      expect(inFlight.out.status).toBe("SUCCESS");
      expect(inFlight.out.summary).toContain("draft PR #1");
      git(repo, "branch", "-D", runBranchName(7, "Đổi hằng số", RUN_ID));
      const normal = await runAborting(null);
      expect(normal.out.status).toBe("SUCCESS");
      expect(normal.reached).toEqual(["context", "sync", "propose", "tests", "publish"]);
    });
  });

  it("rejects relative roots and unsafe base refs at construction", () => {
    const p = new FakeProposer(new Error("unused"));
    expect(() => new CodingRunner({} as Pool, p, { repoRoot: "repos", worktreeRoot, baseRef: "main" })).toThrow(/absolute/);
    expect(() => new CodingRunner({} as Pool, p, { repoRoot, worktreeRoot, baseRef: "--upload-pack=x" })).toThrow(/baseRef/);
    expect(() => new CodingRunner({} as Pool, p, { repoRoot, worktreeRoot, baseRef: "main..x" })).toThrow(/baseRef/);
  });
});

describe("parseApprovedContract (FIX-04)", () => {
  it("returns parsed contract only when schema is valid and sha256 matches", () => {
    const sha = canonicalContractSha256(contract);
    expect(parseApprovedContract(contract, sha)).toEqual(contract);
    expect(parseApprovedContract(null, sha)).toBeNull();
    expect(parseApprovedContract(contract, null)).toBeNull();
    expect(parseApprovedContract(contract, "0".repeat(64))).toBeNull();
    expect(parseApprovedContract({ ...contract, objective: "modified" }, sha)).toBeNull();
  });
});
