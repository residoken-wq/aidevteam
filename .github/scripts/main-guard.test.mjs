import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateMainPush, runMainGuard } from "./main-guard.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

const OWNER_ID = 228839459;
const FAKE_OTHER_USER_ID = 900000001;
const SHA_BEFORE = "1".repeat(40);
const SHA_MERGE = "2".repeat(40);
const SHA_HEAD = "3".repeat(40);
const ZERO_SHA = "0".repeat(40);

function makeValidPr(overrides = {}) {
  return {
    number: 88,
    merged_at: "2026-12-05T00:00:00Z",
    merge_commit_sha: SHA_MERGE,
    base: { ref: "main" },
    head: { sha: SHA_HEAD },
    merged_by: { id: OWNER_ID, type: "User" },
    ...overrides,
  };
}

function makeValidChecks() {
  return [
    { id: 1, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success", started_at: "2026-12-05T00:00:00Z" },
    { id: 2, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped", started_at: "2026-12-05T00:00:00Z" },
    { id: 3, name: "build (api)", app: { slug: "github-actions" }, status: "completed", conclusion: "success", started_at: "2026-12-05T00:00:00Z" },
    { id: 4, name: "build (web)", app: { slug: "github-actions" }, status: "completed", conclusion: "success", started_at: "2026-12-05T00:00:00Z" },
  ];
}

function makeBufferStream() {
  let out = "";
  return {
    stream: {
      write(chunk) {
        out += String(chunk);
      },
    },
    read: () => out,
  };
}

function fakeToken() {
  // Built at runtime so secret scanners never flag a literal token.
  return ["gh", "s_"].join("") + "fake_main_guard_".repeat(2);
}

describe("evaluateMainPush", () => {
  it("passes when merged by owner 228839459 with ci success and optional checks success/skipped", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [{ sha: SHA_MERGE, pr: makeValidPr(), checkRuns: makeValidChecks() }],
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.lines, [`OK ${SHA_MERGE.slice(0, 7)} PR #88`]);
  });

  it("flags R1 when forced is true", () => {
    const res = evaluateMainPush({
      forced: true,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [{ sha: SHA_MERGE, pr: makeValidPr(), checkRuns: makeValidChecks() }],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R1"));
    assert.ok(res.lines.every((l) => !l.startsWith("OK ")));
  });

  it("flags R2 when commit has no merged PR to main (direct push)", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [{ sha: SHA_MERGE, pr: null, checkRuns: null }],
    });
    assert.equal(res.ok, false);
    assert.equal(res.violations.length, 1);
    assert.equal(res.violations[0].rule, "R2");
  });

  it("flags R3 when merged_by.type is Bot", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr({ merged_by: { id: OWNER_ID, type: "Bot" } }),
          checkRuns: makeValidChecks(),
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R3"));
  });

  it("flags R3 when merged_by.id is outside allowlist (900000001)", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr({ merged_by: { id: FAKE_OTHER_USER_ID, type: "User" } }),
          checkRuns: makeValidChecks(),
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R3"));
  });

  it("flags R4 (R6) when ci failed even if claude-review succeeded", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [
            { id: 1, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure" },
            { id: 2, name: "claude-review", status: "completed", conclusion: "success" },
          ],
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R4"));
  });

  it("flags R4 when ci check run is missing", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [{ id: 1, name: "claude-review", status: "completed", conclusion: "success" }],
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R4"));
  });

  it("flags R4 when two ci runs exist and the latest one failed", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [
            { id: 10, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success", started_at: "2026-12-05T00:00:00Z" },
            { id: 11, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure", started_at: "2026-12-05T00:10:00Z" },
          ],
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R4"));
  });

  it("flags R5 when e2e is cancelled, and passes when e2e is skipped", () => {
    const cancelledRes = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [
            { id: 1, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success" },
            { id: 2, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "cancelled" },
          ],
        },
      ],
    });
    assert.equal(cancelledRes.ok, false);
    assert.ok(cancelledRes.violations.some((v) => v.rule === "R5"));

    const skippedRes = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [
            { id: 1, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "success" },
            { id: 2, name: "e2e", app: { slug: "github-actions" }, status: "completed", conclusion: "skipped" },
          ],
        },
      ],
    });
    assert.equal(skippedRes.ok, true);
  });

  it("flags R4 when a non-Actions app posts a newer ci success over a failed Actions ci", () => {
    const res = evaluateMainPush({
      forced: false,
      after: SHA_MERGE,
      allowedMergerIds: [OWNER_ID],
      commits: [
        {
          sha: SHA_MERGE,
          pr: makeValidPr(),
          checkRuns: [
            { id: 10, name: "ci", app: { slug: "github-actions" }, status: "completed", conclusion: "failure", started_at: "2026-12-05T00:00:00Z" },
            { id: 11, name: "ci", app: { slug: "conixaicenter" }, status: "completed", conclusion: "success", started_at: "2026-12-05T00:10:00Z" },
          ],
        },
      ],
    });
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.rule === "R4"));
  });

  it("flags R4 when ci exists only from a non-Actions app or without app info", () => {
    for (const app of [{ slug: "conixaicenter" }, undefined]) {
      const res = evaluateMainPush({
        forced: false,
        after: SHA_MERGE,
        allowedMergerIds: [OWNER_ID],
        commits: [
          {
            sha: SHA_MERGE,
            pr: makeValidPr(),
            checkRuns: [{ id: 1, name: "ci", app, status: "completed", conclusion: "success" }],
          },
        ],
      });
      assert.equal(res.ok, false);
      assert.ok(res.violations.some((v) => v.rule === "R4"));
    }
  });
});

describe("runMainGuard (mocked GitHub API & fail-closed checks)", () => {
  it("exits 0 on valid PR merge and issues only GET requests", async () => {
    const methods = [];
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const token = fakeToken();

    const code = await runMainGuard({
      env: {
        GITHUB_TOKEN: token,
        GITHUB_REPOSITORY: "residoken-wq/aidevteam",
        GITHUB_EVENT_PATH: "/tmp/event.json",
        ALLOWED_MERGER_IDS: String(OWNER_ID),
      },
      readFileImpl: () => JSON.stringify({ forced: false, before: SHA_BEFORE, after: SHA_MERGE }),
      gitRevListImpl: () => [SHA_MERGE],
      fetchImpl: async (url, init) => {
        methods.push(init.method);
        if (url.endsWith(`/commits/${SHA_MERGE}/pulls?per_page=100`)) {
          return {
            ok: true,
            status: 200,
            json: async () => [
              { number: 88, merged_at: "2026-12-05T00:00:00Z", merge_commit_sha: SHA_MERGE, base: { ref: "main" } },
            ],
          };
        }
        if (url.endsWith("/pulls/88")) {
          return { ok: true, status: 200, json: async () => makeValidPr() };
        }
        if (url.endsWith(`/commits/${SHA_HEAD}/check-runs?per_page=100`)) {
          return { ok: true, status: 200, json: async () => ({ check_runs: makeValidChecks() }) };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0);
    assert.deepEqual(methods, ["GET", "GET", "GET"]);
    assert.match(stdout.read(), new RegExp(`OK ${SHA_MERGE.slice(0, 7)} PR #88`));
    assert.equal(stdout.read().includes(token), false);
    assert.equal(stderr.read().includes(token), false);
  });

  it("handles zero before SHA by checking only after commit", async () => {
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    let revListCalled = false;

    const code = await runMainGuard({
      env: {
        GITHUB_TOKEN: fakeToken(),
        GITHUB_REPOSITORY: "residoken-wq/aidevteam",
        GITHUB_EVENT_PATH: "/tmp/event.json",
        ALLOWED_MERGER_IDS: String(OWNER_ID),
      },
      readFileImpl: () => JSON.stringify({ forced: false, before: ZERO_SHA, after: SHA_MERGE }),
      gitRevListImpl: () => {
        revListCalled = true;
        return [];
      },
      fetchImpl: async (url) => {
        if (url.includes("/pulls?")) {
          return { ok: true, status: 200, json: async () => [] };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(revListCalled, false);
    assert.equal(code, 1);
    assert.match(stdout.read(), /VIOLATION .* R2/);
  });

  it("fails closed (exit 1) when fetch throws an API error", async () => {
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const code = await runMainGuard({
      env: {
        GITHUB_TOKEN: fakeToken(),
        GITHUB_REPOSITORY: "residoken-wq/aidevteam",
        GITHUB_EVENT_PATH: "/tmp/event.json",
        ALLOWED_MERGER_IDS: String(OWNER_ID),
      },
      readFileImpl: () => JSON.stringify({ forced: false, before: SHA_BEFORE, after: SHA_MERGE }),
      gitRevListImpl: () => [SHA_MERGE],
      fetchImpl: async () => {
        throw new Error("network unreachable");
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /network unreachable/);
  });

  it("fails closed (exit 1) when ALLOWED_MERGER_IDS is empty or invalid", async () => {
    for (const bad of ["", "   ", "residoken-wq", "228839459,abc", "0", "-5"]) {
      const stdout = makeBufferStream();
      const stderr = makeBufferStream();
      const code = await runMainGuard({
        env: {
          GITHUB_TOKEN: fakeToken(),
          GITHUB_REPOSITORY: "residoken-wq/aidevteam",
          GITHUB_EVENT_PATH: "/tmp/event.json",
          ALLOWED_MERGER_IDS: bad,
        },
        readFileImpl: () => JSON.stringify({ forced: false, before: SHA_BEFORE, after: SHA_MERGE }),
        gitRevListImpl: () => [SHA_MERGE],
        fetchImpl: async () => {
          throw new Error("should not fetch");
        },
        stdout: stdout.stream,
        stderr: stderr.stream,
      });
      assert.equal(code, 1, `Expected exit 1 for ALLOWED_MERGER_IDS=${JSON.stringify(bad)}`);
    }
  });
});

describe("main-guard.yml static checks", () => {
  it("configures read-only permissions, SHA-pinned actions, and no extra secrets", () => {
    const yml = fs.readFileSync(path.join(ROOT, ".github/workflows/main-guard.yml"), "utf8");
    assert.match(yml, /branches:\s*\[main\]/);
    assert.match(yml, /contents:\s*read/);
    assert.match(yml, /pull-requests:\s*read/);
    assert.match(yml, /checks:\s*read/);
    assert.match(yml, /actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
    assert.match(yml, /actions\/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020/);
    assert.match(yml, /ALLOWED_MERGER_IDS:\s*"228839459"/);
    const secretRefs = [...yml.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]);
    assert.deepEqual(secretRefs, ["GITHUB_TOKEN"]);
  });
});
