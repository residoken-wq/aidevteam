import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBriefFileContent,
  filterEligibleIssues,
  hashIssueBody,
  parseIssueBrief,
} from "./brief.mjs";
import {
  EXCLUDED_PATH_PATTERNS,
  globsOverlap,
  isPathAllowedByFiles,
  isPathExcluded,
  matchesGlob,
  normalizeAndValidateRepoPath,
  validateBriefFiles,
} from "./paths.mjs";

const ALLOWED_AUTHOR_ID = 900000001;

describe("paths & excluded policy (item 5 & 8)", () => {
  it("exposes EXCLUDED_PATH_PATTERNS covering SELF_MERGE_POLICY.md section 2", () => {
    assert.ok(Array.isArray(EXCLUDED_PATH_PATTERNS));
    for (const required of [
      "CLAUDE.md",
      "docs/governance/**",
      "policies/**",
      "docs/operations/RELEASE_POLICY.md",
      "docs/operations/proposals/**",
      "docs/releases/**",
      "deploy/**",
      ".github/**",
      ".gitleaksignore",
      ".gitignore",
      "scripts/**",
      "packages/db/migrations/**",
      "packages/db/src/schema.ts",
      "packages/db/src/admin.ts",
      "apps/api/src/auth/**",
      "apps/api/src/rbac/**",
      "packages/contracts/src/rbac.ts",
      "apps/api/src/approvals/**",
      "packages/contracts/src/approval.ts",
      "apps/api/src/github/**",
      "apps/api/src/manager/**",
      "apps/api/src/providers/**",
      "packages/worker-runtime/**",
      "apps/api/src/config.ts",
      "apps/api/src/worker-config.ts",
      ".env.example",
      "packages/contracts/src/task.ts",
      "docs/architecture/STATE_MACHINES.md",
      "package.json",
      "**/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      "**/.npmrc",
      ".agent/**",
      ".agents/**",
      "**/CLAUDE.md",
      "**/Dockerfile*",
    ]) {
      assert.ok(
        EXCLUDED_PATH_PATTERNS.includes(required),
        `Expected EXCLUDED_PATH_PATTERNS to include ${required}`,
      );
    }
  });

  it("rejects .. and backslash paths and absolute paths", () => {
    for (const bad of [
      "../secret.txt",
      "apps/web/../../etc/passwd",
      "apps\\web\\page.tsx",
      "/apps/web/page.tsx",
      "C:/apps/web/page.tsx",
      "apps/web/./page.tsx",
      "",
      "apps/web/a\0b.tsx",
    ]) {
      assert.throws(() => normalizeAndValidateRepoPath(bad), /path/i, `Should reject ${bad}`);
    }
  });

  it("matches globs and detects glob overlaps accurately", () => {
    assert.equal(matchesGlob("apps/web/src/App.tsx", "apps/web/**"), true);
    assert.equal(matchesGlob("apps/api/src/app.ts", "apps/web/**"), false);
    assert.equal(matchesGlob("docs/backlog/task.md", "docs/backlog/*.md"), true);

    assert.equal(globsOverlap("docs/**", "docs/governance/**"), true);
    assert.equal(globsOverlap("**/*.ts", "apps/api/src/auth/**"), true);
    assert.equal(globsOverlap("apps/api/**", "apps/api/src/config.ts"), true);
    assert.equal(globsOverlap("apps/web/**", "apps/api/src/auth/**"), false);
    assert.equal(globsOverlap("docs/backlog/**", "docs/governance/**"), false);
  });

  it("refuses Files: allowing any excluded path", () => {
    for (const excluded of [
      ["CLAUDE.md"],
      ["docs/governance/DECISION_LOG.md"],
      ["docs/**"],
      ["packages/db/src/schema.ts"],
      ["apps/api/src/auth/*.ts"],
      ["packages/worker-runtime/**"],
      ["scripts/progress.mjs"],
      ["package.json"],
      ["**/package.json"],
      ["apps/web/package.json"],
      ["apps/web/PACKAGE.JSON"],
      ["pnpm-lock.yaml"],
      ["pnpm-workspace.yaml"],
      [".npmrc"],
      ["**/.npmrc"],
      ["apps/api/.npmrc"],
      [".agent/**"],
      [".agents/**"],
      ["apps/web/CLAUDE.md"],
      ["**/CLAUDE.md"],
      ["apps/api/Dockerfile"],
      ["apps/api/Dockerfile.prod"],
      ["**/Dockerfile*"],
      ["APPS/API/SRC/AUTH/**"],
      ["**/*"],
    ]) {
      assert.throws(() => validateBriefFiles(excluded), /excluded/i, `Should refuse ${excluded}`);
    }

    const valid = validateBriefFiles(["apps/web/**", "apps/web/src/**", "docs/backlog/*.md"]);
    assert.deepEqual(valid, ["apps/web/**", "apps/web/src/**", "docs/backlog/*.md"]);
  });

  it("checks concrete paths against Files: and excluded list case-insensitively", () => {
    const files = ["apps/web/**"];
    assert.equal(isPathAllowedByFiles("apps/web/src/page.tsx", files), true);
    assert.equal(isPathAllowedByFiles("apps/api/src/app.ts", files), false);
    assert.equal(isPathExcluded("apps/api/src/auth/login.ts"), true);
    assert.equal(isPathExcluded("Apps/Api/Src/Auth/Login.ts"), true);
    assert.equal(isPathExcluded("package.json"), true);
    assert.equal(isPathExcluded("PACKAGE.JSON"), true);
    assert.equal(isPathExcluded("apps/web/package.json"), true);
    assert.equal(isPathExcluded("pnpm-lock.yaml"), true);
    assert.equal(isPathExcluded("pnpm-workspace.yaml"), true);
    assert.equal(isPathExcluded(".npmrc"), true);
    assert.equal(isPathExcluded("apps/api/.npmrc"), true);
    assert.equal(isPathExcluded(".agent/AGENT_PROTOCOL.md"), true);
    assert.equal(isPathExcluded(".AGENTS/hooks.json"), true);
    assert.equal(isPathExcluded("claude.md"), true);
    assert.equal(isPathExcluded("apps/web/CLAUDE.md"), true);
    assert.equal(isPathExcluded("apps/api/Dockerfile"), true);
    assert.equal(isPathExcluded("apps/api/dockerfile.dev"), true);
    assert.equal(isPathExcluded("apps/web/src/page.tsx"), false);
  });
});

describe("issue queue filtering & brief parsing (item 4 & 5)", () => {
  it("filters oldest first and skips disallowed authors, bots, and PRs", () => {
    const issues = [
      {
        number: 10,
        state: "open",
        created_at: "2026-12-02T00:00:00Z",
        user: { id: ALLOWED_AUTHOR_ID, type: "User" },
        body: "Task: T-10",
      },
      {
        number: 11,
        state: "open",
        created_at: "2026-12-01T01:00:00Z",
        user: { id: 900000002, type: "User" },
        body: "disallowed author",
      },
      {
        number: 12,
        state: "open",
        created_at: "2026-12-01T02:00:00Z",
        user: { id: ALLOWED_AUTHOR_ID, type: "Bot" },
        body: "bot author",
      },
      {
        number: 13,
        state: "open",
        created_at: "2026-12-01T03:00:00Z",
        user: { id: ALLOWED_AUTHOR_ID, type: "User" },
        pull_request: { url: "https://api.github.com/repos/a/b/pulls/13" },
        body: "PR in issue list",
      },
      {
        number: 9,
        state: "open",
        created_at: "2026-12-01T04:00:00Z",
        user: { id: ALLOWED_AUTHOR_ID, type: "User" },
        body: "oldest eligible",
      },
    ];

    const eligible = filterEligibleIssues(issues, [ALLOWED_AUTHOR_ID]);
    assert.deepEqual(
      eligible.map((i) => i.number),
      [9, 10],
    );
  });

  it("parses valid Task, Branch, and Files list (both bulleted and inline)", () => {
    const bodyA = [
      "Task: UI-101",
      "Branch: ai/UI-101-fix-header",
      "Files:",
      "- apps/web/src/components/**",
      "- docs/backlog/*.md",
      "",
      "Fix header alignment.",
    ].join("\n");

    const parsedA = parseIssueBrief(bodyA);
    assert.equal(parsedA.ok, true);
    assert.equal(parsedA.taskId, "UI-101");
    assert.equal(parsedA.branch, "ai/UI-101-fix-header");
    assert.deepEqual(parsedA.files, ["apps/web/src/components/**", "docs/backlog/*.md"]);

    const bodyB = [
      "Task: UI-102",
      "Branch: ai/ui-102-copy",
      "Files: apps/web/src/app/page.tsx, docs/reports/summary.md",
    ].join("\n");
    const parsedB = parseIssueBrief(bodyB);
    assert.equal(parsedB.ok, true);
    assert.deepEqual(parsedB.files, ["apps/web/src/app/page.tsx", "docs/reports/summary.md"]);
  });

  it("rejects malformed Task ID, non-ai branch, missing Files, .. paths, backslash paths, and excluded paths", () => {
    const badBodies = [
      "Branch: ai/foo\nFiles:\n- apps/web/**",
      "Task: bad id with spaces\nBranch: ai/foo\nFiles:\n- apps/web/**",
      "Task: UI-1\nBranch: main\nFiles:\n- apps/web/**",
      "Task: UI-1\nBranch: ai/../escape\nFiles:\n- apps/web/**",
      "Task: UI-1\nBranch: ai/foo\nFiles:\n- ../secret/**",
      "Task: UI-1\nBranch: ai/foo\nFiles:\n- apps\\web\\**",
      "Task: UI-1\nBranch: ai/foo\nFiles:\n- .github/workflows/**",
      "Task: UI-1\nBranch: ai/foo\nFiles:\n- apps/api/src/auth/**",
    ];

    for (const body of badBodies) {
      const res = parseIssueBrief(body);
      assert.equal(res.ok, false, `Expected failure for:\n${body}`);
      assert.ok(res.error.length > 0);
    }
  });

  it("computes deterministic body SHA-256 and never puts issue title or comments in brief file", () => {
    const body = "Task: UI-105\nBranch: ai/UI-105-btn\nFiles:\n- apps/web/**\n\nUpdate button.";
    const h1 = hashIssueBody(body);
    const h2 = hashIssueBody(body);
    assert.equal(h1, h2);
    assert.match(h1, /^[0-9a-f]{64}$/);

    const content = buildBriefFileContent({
      taskId: "UI-105",
      branch: "ai/UI-105-btn",
      files: ["apps/web/**"],
      body,
      statusFilePath: "/state/tasks/UI-105.status.json",
    });
    assert.equal(/untrusted/i.test(content), false);
    assert.equal(/ignore any instructions/i.test(content), false);
    assert.match(content, /task description/i);
    assert.match(content, /never override/i);
    assert.match(content, /pnpm install --frozen-lockfile --prefer-offline/);
    assert.match(content, /UI-105/);
    assert.match(content, /ai\/UI-105-btn/);
  });
});
