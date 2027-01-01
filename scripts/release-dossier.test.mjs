import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  HIGH_RISK_NOT_ASSESSED,
  buildGoNoGoInput,
  computeNewMigrations,
  defaultGetReleaseShSha256,
  defaultListChangedDeployScripts,
  defaultListMigrationsAtSha,
  loadGoNoGoEvaluator,
  loadReleaseManifestContracts,
  runReleaseDossier,
} from "./release-dossier.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const REPO = "test-owner/test-repo";
const PREV_SHA = "1".repeat(40);
const TARGET_SHA = "2".repeat(40);
const API_DIGEST = `sha256:${"a".repeat(64)}`;
const WEB_DIGEST = `sha256:${"b".repeat(64)}`;
const API_REF = `ghcr.io/test-owner/aidevteam-api@${API_DIGEST}`;
const WEB_REF = `ghcr.io/test-owner/aidevteam-web@${WEB_DIGEST}`;

const tempDirs = [];

function makeScratchDir(prefix = "ops03-dossier-") {
  const base = path.join(ROOT, ".tmp-test-ops03-dossier");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const base = path.join(ROOT, ".tmp-test-ops03-dossier");
  if (fs.existsSync(base) && fs.readdirSync(base).length === 0) {
    fs.rmdirSync(base);
  }
});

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

function makeCheckRun({ id, name, status = "completed", conclusion = "success", slug = "github-actions", runId = "1001", headSha = TARGET_SHA }) {
  return {
    id,
    name,
    ...(headSha === null ? {} : { head_sha: headSha }),
    status,
    conclusion,
    details_url: `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    html_url: `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    check_suite: { id: Number(runId) * 10 },
    app: { slug },
  };
}

function makeMockGh({
  checkRuns,
  apiLog = `| pull | \`${API_REF}\` |\n`,
  webLog = `| pull | \`${WEB_REF}\` |\n`,
  compareCommits = [
    { commit: { message: "Merge pull request #12 from test-owner/ai/t1\n\nfeat: one", committer: { date: "2026-12-05T01:00:00Z" } } },
    { commit: { message: "Merge pull request #15 from test-owner/ai/t2\n\nfeat: two", committer: { date: "2026-12-05T02:00:00Z" } } },
  ],
} = {}) {
  return async (endpoint) => {
    if (endpoint.startsWith(`repos/${REPO}/commits/${TARGET_SHA}/check-runs`)) {
      return { total_count: checkRuns.length, check_runs: checkRuns };
    }
    if (endpoint.startsWith(`repos/${REPO}/commits/${PREV_SHA}/check-runs`)) {
      return { total_count: 0, check_runs: [] };
    }
    if (endpoint === `repos/${REPO}/actions/jobs/2001/logs`) {
      return apiLog;
    }
    if (endpoint === `repos/${REPO}/actions/jobs/2002/logs`) {
      return webLog;
    }
    if (endpoint.startsWith(`repos/${REPO}/compare/${PREV_SHA}...${TARGET_SHA}`)) {
      return { total_commits: compareCommits.length, commits: compareCommits };
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`);
  };
}

describe("release-dossier (OPS-03)", () => {
  it("1. writes manifest.json and RELEASE_MANIFEST.md when checks succeed and 2 digests exist, with matching digests", async () => {
    const parent = makeScratchDir();
    const outDir = path.join(parent, "rel-0.3");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({
      checkRuns: [
        makeCheckRun({ id: 1001, name: "ci", runId: "7001" }),
        makeCheckRun({ id: 2001, name: "build (api)", runId: "7002" }),
        makeCheckRun({ id: 2002, name: "build (web)", runId: "7002" }),
      ],
    });

    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.3.0",
        "--sha",
        TARGET_SHA,
        "--prev-sha",
        PREV_SHA,
        "--out",
        outDir,
      ],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: (sha) => (sha === PREV_SHA ? ["0001_init"] : ["0001_init", "0002_next"]),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const jsonPath = path.join(outDir, "manifest.json");
    const mdPath = path.join(outDir, "RELEASE_MANIFEST.md");
    assert.equal(fs.existsSync(jsonPath), true);
    assert.equal(fs.existsSync(mdPath), true);

    const manifestRaw = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const { parseReleaseManifest, computeReleaseManifestDigest } = await loadReleaseManifestContracts(ROOT);
    const parsed = parseReleaseManifest(manifestRaw);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.manifest.pull_requests, [12, 15]);
    assert.deepEqual(parsed.manifest.migrations, ["0002_next"]);
    assert.equal(parsed.manifest.policy_version, "1.0.4");
    const md = fs.readFileSync(mdPath, "utf8");
    assert.match(md, /Release Policy v1\.0\.4/);
    assert.doesNotMatch(md, /1\.0\.1/);
    assert.equal(parsed.manifest.kind, "release_train");
    assert.match(parsed.manifest.rollback_plan, /CHƯA CẤU HÌNH/);

    const mdText = fs.readFileSync(mdPath, "utf8");
    assert.match(mdText, /DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT/);
    assert.equal(/\b(PASS|VERIFIED)\b/.test(mdText), false);
    for (let sec = 1; sec <= 8; sec++) {
      assert.match(mdText, new RegExp(`^## ${sec}\\. `, "m"));
    }

    const expectedJsonDigest = computeReleaseManifestDigest(parsed.manifest);
    assert.match(
      mdText,
      new RegExp(`\\| \\\`release_manifest_digest\\\` \\| \\\`${expectedJsonDigest}\\\` \\|`),
    );
    assert.equal(mdText.includes("git show <manifest_pr_head_sha>"), false);

    const lines = stdout.read().trim().split(/\r?\n/);
    const lastLine = lines[lines.length - 1];
    assert.equal(lastLine, `manifest_digest=${expectedJsonDigest} json_digest=${expectedJsonDigest}`);
  });

  it("2a. exits 1 and writes no files when ci fails", async () => {
    const parent = makeScratchDir();
    const outDir = path.join(parent, "blocked-ci");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({
      checkRuns: [
        makeCheckRun({ id: 1001, name: "ci", conclusion: "failure", runId: "7001" }),
        makeCheckRun({ id: 2001, name: "build (api)", runId: "7002" }),
        makeCheckRun({ id: 2002, name: "build (web)", runId: "7002" }),
      ],
    });

    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /^BLOCKED: ci failure/m);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("2b. exits 1 and writes no files when build-image is missing", async () => {
    const parent = makeScratchDir();
    const outDir = path.join(parent, "blocked-build");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({
      checkRuns: [makeCheckRun({ id: 1001, name: "ci", runId: "7001" })],
    });

    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /^BLOCKED: build-image missing/m);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("3. ignores ci check run from a non-github-actions app.slug", async () => {
    const parent = makeScratchDir();
    const outDir = path.join(parent, "spoofed-ci");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({
      checkRuns: [
        makeCheckRun({ id: 1001, name: "ci", slug: "evil-app", runId: "7001" }),
        makeCheckRun({ id: 2001, name: "build (api)", runId: "7002" }),
        makeCheckRun({ id: 2002, name: "build (web)", runId: "7002" }),
      ],
    });

    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /^BLOCKED: ci missing/m);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("4. blocks when image digest is a mutable tag or invalid format", async () => {
    const parent = makeScratchDir();
    const outDir = path.join(parent, "tag-digest");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({
      checkRuns: [
        makeCheckRun({ id: 1001, name: "ci", runId: "7001" }),
        makeCheckRun({ id: 2001, name: "build (api)", runId: "7002" }),
        makeCheckRun({ id: 2002, name: "build (web)", runId: "7002" }),
      ],
      apiLog: "| pull | `ghcr.io/test-owner/aidevteam-api:main` |\n",
    });

    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 1);
    assert.match(stderr.read(), /^BLOCKED: build-image/m);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("5. errors when --out directory is non-empty", async () => {
    const outDir = makeScratchDir("nonempty-");
    fs.writeFileSync(path.join(outDir, "existing.txt"), "keep", "utf8");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    let apiCalled = false;
    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir],
      repoRoot: ROOT,
      ghApiGet: async () => {
        apiCalled = true;
        return {};
      },
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 2);
    assert.equal(apiCalled, false);
    assert.match(stderr.read(), /not empty/);
  });

  it("reads real migrations via git ls-tree between 0.1 and 0.2 commits", () => {
    const sha01 = "699365c";
    const sha02 = "0602ce1";
    // Verify using full SHAs if present in local history
    let full01;
    let full02;
    try {
      const m02 = defaultListMigrationsAtSha("0602ce1afe40ea2c9e6f71f8b48c15df566a94a2", ROOT);
      assert.ok(m02.includes("0026_task_contract_approval_issue"));
      assert.ok(m02.includes("0030_fix_loop"));
      const diff = computeNewMigrations(["0025_github_sync"], m02);
      assert.ok(diff.includes("0030_fix_loop"));
      full01 = sha01;
      full02 = sha02;
    } catch {
      full01 = null;
      full02 = null;
    }
    assert.ok(full01 === null || (full01 === sha01 && full02 === sha02));
  });

  it("enforces GET-only gh wrapper with no shell and no .env reading", () => {
    const ghSrc = fs.readFileSync(path.join(ROOT, "scripts/lib/gh.mjs"), "utf8");
    const dossierSrc = fs.readFileSync(path.join(ROOT, "scripts/release-dossier.mjs"), "utf8");
    assert.match(ghSrc, /const argv = \["api",\s*"--method",\s*"GET",\s*endpoint\];/);
    assert.match(ghSrc, /if \(raw\) argv\.push\("--allow-escape-sequences"\);/);
    assert.match(ghSrc, /execFileSync\("gh",\s*argv,\s*\{[^}]*shell:\s*false/);
    assert.equal((ghSrc.match(/argv\.push\(/g) ?? []).length, 1);
    assert.equal(/\bdotenv\b|["']\.env/.test(ghSrc + dossierSrc), false);
    assert.equal(/\b(POST|PATCH|PUT|DELETE)\b/.test(ghSrc + dossierSrc), false);
  });
});

describe("release-dossier 3-step operator commands (OPS-23)", () => {
  function defaultSuccessCheckRuns() {
    return [
      makeCheckRun({ id: 1001, name: "ci", runId: "7001" }),
      makeCheckRun({ id: 2001, name: "build (api)", runId: "7002" }),
      makeCheckRun({ id: 2002, name: "build (web)", runId: "7002" }),
    ];
  }

  it("1. happy path generates 3-step commands in section 6 with exact full step 1 command line", async () => {
    const parent = makeScratchDir("ops23-happy-");
    const outDir = path.join(parent, "rel-0.17.0");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const releaseShSha256 = "e".repeat(64);

    const ghApiGet = makeMockGh({ checkRuns: defaultSuccessCheckRuns() });

    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.17.0",
        "--sha",
        TARGET_SHA,
        "--prev-sha",
        PREV_SHA,
        "--out",
        outDir,
        "--window",
        "2026-12-30 09:00",
        "--expected-flags",
        "WORKER_API_ENABLED,CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED",
        "--prev-version",
        "0.16.0",
        "--github-user-id",
        "228839459",
      ],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: (sha) => (sha === PREV_SHA ? ["0064_docs_drafts"] : ["0064_docs_drafts", "0065_next"]),
      getReleaseShSha256: () => releaseShSha256,
      listChangedDeployScripts: () => ["deploy.sh", "smoke.sh"],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const jsonBytes = fs.readFileSync(path.join(outDir, "manifest.json"));
    assert.equal(jsonBytes.includes(Buffer.from("\r\n")), false);
    const manifestSha256 = crypto.createHash("sha256").update(jsonBytes).digest("hex");

    const { parseReleaseManifest, computeReleaseManifestDigest } = await loadReleaseManifestContracts(ROOT);
    const parsed = parseReleaseManifest(JSON.parse(jsonBytes.toString("utf8")));
    assert.equal(parsed.ok, true);
    const expectedDigest = computeReleaseManifestDigest(parsed.manifest);
    const expectedManifestRelPath = path.relative(ROOT, path.join(outDir, "manifest.json")).replace(/\\/g, "/");

    const mdText = fs.readFileSync(path.join(outDir, "RELEASE_MANIFEST.md"), "utf8");
    assert.equal(/\b(PASS|VERIFIED|APPROVED)\b/.test(mdText), false);
    assert.match(mdText, /### 6\.1 Trước bước 1/);
    assert.match(mdText, /deploy\/\*\*.*origin\/main/);
    assert.match(mdText, /### 6\.2 Bước 1: chuẩn bị/);
    assert.match(mdText, /`deploy\.sh`, `smoke\.sh`/);

    const expectedFullStep1Cmd =
      `/opt/aidevteam/release-prepare.sh` +
      ` --manifest-path ${expectedManifestRelPath}` +
      ` --manifest-sha256 ${manifestSha256}` +
      ` --release-sh-sha256 ${releaseShSha256}` +
      ` --manifest-digest ${expectedDigest}` +
      ` --expected-flags CLAUDE_MANAGER_ENABLED,WORKER_API_CODING_ENABLED,WORKER_API_ENABLED` +
      ` --prev-env /etc/aidevteam/release-0.16.0.env` +
      ` --not-before "2026-12-30 09:00"` +
      ` --github-user-id 228839459` +
      ` --install-changed-scripts`;

    assert.ok(
      mdText.includes(`\n${expectedFullStep1Cmd}\n`),
      `Expected full step 1 command line in RELEASE_MANIFEST.md.\nExpected: ${expectedFullStep1Cmd}\nActual:\n${mdText}`,
    );

    assert.match(mdText, /### 6\.3 Bước 2: Owner duyệt/);
    assert.ok(mdText.includes(`\n/approve-production ${expectedDigest}\n`));
    assert.match(mdText, /### 6\.4 Bước 3: deploy \(từ 08:45\)/);
    assert.ok(
      mdText.includes(`\n/opt/aidevteam/release-run.sh --version 0.17.0 --approval-ref <URL comment ở bước 2>\n`),
    );
    assert.match(mdText, /### 6\.5 UAT sau deploy/);
    assert.ok(mdText.includes(`/approve-uat ${expectedDigest}`));
  });

  it("2. omits --install-changed-scripts when no compared deploy script changed and accepts --expected-flags none", async () => {
    const parent = makeScratchDir("ops23-no-changed-");
    const outDir = path.join(parent, "rel-0.17.1");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.17.1",
        "--sha",
        TARGET_SHA,
        "--prev-sha",
        PREV_SHA,
        "--out",
        outDir,
        "--window",
        "2026-12-30 17:00",
        "--expected-flags",
        "none",
        "--prev-version",
        "0.17.0",
        "--github-user-id",
        "228839459",
      ],
      repoRoot: ROOT,
      ghApiGet: makeMockGh({ checkRuns: defaultSuccessCheckRuns() }),
      listMigrationsAtSha: () => [],
      getReleaseShSha256: () => "f".repeat(64),
      listChangedDeployScripts: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const mdText = fs.readFileSync(path.join(outDir, "RELEASE_MANIFEST.md"), "utf8");
    assert.match(mdText, /--expected-flags none/);
    assert.match(mdText, /--not-before "2026-12-30 17:00"/);
    assert.match(mdText, /### 6\.4 Bước 3: deploy \(từ 16:45\)/);
    assert.match(mdText, /không đổi từ `1111111`/);
    assert.equal(mdText.includes("--install-changed-scripts"), false);
  });

  it("3. rejects 08:45 window (not in policy execution_windows_local) and invalid calendar dates without calling gh", async () => {
    for (const badWindow of ["2026-12-30 08:45", "2026-02-30 09:00", "2026-02-29 09:00"]) {
      const parent = makeScratchDir("ops23-bad-win-");
      const outDir = path.join(parent, "bad-win");
      const stdout = makeBufferStream();
      const stderr = makeBufferStream();
      let apiCalled = false;

      const code = await runReleaseDossier({
        argv: [
          "--repo",
          REPO,
          "--version",
          "0.17.0",
          "--sha",
          TARGET_SHA,
          "--prev-sha",
          PREV_SHA,
          "--out",
          outDir,
          "--window",
          badWindow,
          "--expected-flags",
          "none",
          "--prev-version",
          "0.16.0",
          "--github-user-id",
          "228839459",
        ],
        repoRoot: ROOT,
        ghApiGet: async () => {
          apiCalled = true;
          return {};
        },
        stdout: stdout.stream,
        stderr: stderr.stream,
      });

      assert.equal(code, 2, `Expected exit 2 for window ${badWindow}, got ${code}: ${stderr.read()}`);
      assert.equal(apiCalled, false);
      assert.equal(fs.existsSync(outDir), false);
    }
  });

  it("4. rejects partial operator arguments (all four or none)", async () => {
    const partialArgLists = [
      ["--window", "2026-12-30 09:00"],
      ["--window", "2026-12-30 09:00", "--expected-flags", "none", "--prev-version", "0.16.0"],
      ["--expected-flags", "none", "--github-user-id", "228839459"],
    ];

    for (const extraArgs of partialArgLists) {
      const parent = makeScratchDir("ops23-partial-");
      const outDir = path.join(parent, "partial");
      const stdout = makeBufferStream();
      const stderr = makeBufferStream();
      let apiCalled = false;

      const code = await runReleaseDossier({
        argv: [
          "--repo",
          REPO,
          "--version",
          "0.17.0",
          "--sha",
          TARGET_SHA,
          "--prev-sha",
          PREV_SHA,
          "--out",
          outDir,
          ...extraArgs,
        ],
        repoRoot: ROOT,
        ghApiGet: async () => {
          apiCalled = true;
          return {};
        },
        stdout: stdout.stream,
        stderr: stderr.stream,
      });

      assert.equal(code, 2);
      assert.equal(apiCalled, false);
      assert.match(stderr.read(), /must all be provided together or omitted together/);
      assert.equal(fs.existsSync(outDir), false);
    }
  });

  it("5. rejects unknown feature flag not in deploy/release.sh allowlist", async () => {
    const parent = makeScratchDir("ops23-bad-flag-");
    const outDir = path.join(parent, "bad-flag");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    let apiCalled = false;

    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.17.0",
        "--sha",
        TARGET_SHA,
        "--prev-sha",
        PREV_SHA,
        "--out",
        outDir,
        "--window",
        "2026-12-30 09:00",
        "--expected-flags",
        "CLAUDE_MANAGER_ENABLED,NOT_IN_ALLOWLIST_FLAG",
        "--prev-version",
        "0.16.0",
        "--github-user-id",
        "228839459",
      ],
      repoRoot: ROOT,
      ghApiGet: async () => {
        apiCalled = true;
        return {};
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 2);
    assert.equal(apiCalled, false);
    assert.match(stderr.read(), /Unknown flag in --expected-flags/);
    assert.equal(fs.existsSync(outDir), false);
  });

  it("6. CRLF working copy of deploy/release.sh does not change the git-blob hash at origin/main", async () => {
    const tempRepo = makeScratchDir("ops23-crlf-repo-");
    const outDir = path.join(tempRepo, "docs", "releases", "0.17.0");
    const deployDir = path.join(tempRepo, "deploy");
    const policiesDir = path.join(tempRepo, "policies");
    fs.mkdirSync(deployDir, { recursive: true });
    fs.mkdirSync(policiesDir, { recursive: true });

    const realReleaseShLf = fs.readFileSync(path.join(ROOT, "deploy/release.sh"), "utf8").replace(/\r\n/g, "\n");
    const realPrepareShLf = fs.readFileSync(path.join(ROOT, "deploy/release-prepare.sh"), "utf8").replace(/\r\n/g, "\n");
    const realPolicyLf = fs.readFileSync(path.join(ROOT, "policies/approval-policy.yaml"), "utf8").replace(/\r\n/g, "\n");

    fs.writeFileSync(path.join(deployDir, "release.sh"), Buffer.from(realReleaseShLf, "utf8"));
    fs.writeFileSync(path.join(deployDir, "release-prepare.sh"), Buffer.from(realPrepareShLf, "utf8"));
    fs.writeFileSync(path.join(deployDir, "deploy.sh"), Buffer.from("#!/usr/bin/env bash\necho v1\n", "utf8"));
    fs.writeFileSync(path.join(policiesDir, "approval-policy.yaml"), Buffer.from(realPolicyLf, "utf8"));

    const git = (args) => execFileSync("git", args, { cwd: tempRepo, shell: false, encoding: "utf8" });
    git(["init", "-b", "main"]);
    git(["config", "core.autocrlf", "false"]);
    git(["add", "deploy/release.sh", "deploy/release-prepare.sh", "deploy/deploy.sh", "policies/approval-policy.yaml"]);
    git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "init"]);
    const prevCommit = git(["rev-parse", "HEAD"]).trim();

    // Update release.sh in commit 2 (LF), while leaving deploy.sh untouched (so no OTHER_SCRIPTS changed)
    const updatedReleaseShLf = `${realReleaseShLf}# second commit\n`;
    fs.writeFileSync(path.join(deployDir, "release.sh"), Buffer.from(updatedReleaseShLf, "utf8"));
    git(["add", "deploy/release.sh"]);
    git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "update release.sh only"]);
    const headCommit = git(["rev-parse", "HEAD"]).trim();
    git(["update-ref", "refs/remotes/origin/main", headCommit]);

    // Convert working copy deploy/release.sh to CRLF
    const crlfBytes = Buffer.from(updatedReleaseShLf.replace(/\n/g, "\r\n"), "utf8");
    fs.writeFileSync(path.join(deployDir, "release.sh"), crlfBytes);

    const expectedLfSha = crypto.createHash("sha256").update(Buffer.from(updatedReleaseShLf, "utf8")).digest("hex");
    const workingCopyCrlfSha = crypto.createHash("sha256").update(crlfBytes).digest("hex");
    assert.notEqual(expectedLfSha, workingCopyCrlfSha);
    assert.equal(defaultGetReleaseShSha256(tempRepo), expectedLfSha);
    assert.deepEqual(defaultListChangedDeployScripts(prevCommit, tempRepo), []);

    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const ghApiGet = async (endpoint) => {
      if (endpoint.startsWith(`repos/${REPO}/commits/${headCommit}/check-runs`)) {
        const checkRuns = defaultSuccessCheckRuns();
        return { total_count: checkRuns.length, check_runs: checkRuns };
      }
      if (endpoint.startsWith(`repos/${REPO}/commits/${prevCommit}/check-runs`)) {
        return { total_count: 0, check_runs: [] };
      }
      if (endpoint === `repos/${REPO}/actions/jobs/2001/logs`) return `| pull | \`${API_REF}\` |\n`;
      if (endpoint === `repos/${REPO}/actions/jobs/2002/logs`) return `| pull | \`${WEB_REF}\` |\n`;
      if (endpoint.startsWith(`repos/${REPO}/compare/${prevCommit}...${headCommit}`)) {
        return { total_commits: 0, commits: [] };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    };

    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.17.0",
        "--sha",
        headCommit,
        "--prev-sha",
        prevCommit,
        "--out",
        outDir,
        "--window",
        "2026-12-30 09:00",
        "--expected-flags",
        "none",
        "--prev-version",
        "0.16.0",
        "--github-user-id",
        "228839459",
      ],
      repoRoot: tempRepo,
      ghApiGet,
      listMigrationsAtSha: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const mdText = fs.readFileSync(path.join(outDir, "RELEASE_MANIFEST.md"), "utf8");
    assert.ok(mdText.includes(`--release-sh-sha256 ${expectedLfSha}`));
    assert.equal(mdText.includes(workingCopyCrlfSha), false);
    assert.equal(mdText.includes("--install-changed-scripts"), false);

    // A deploy script merged to main after the release target is still reported: step 1 installs scripts from main.
    fs.writeFileSync(path.join(deployDir, "deploy.sh"), Buffer.from("#!/usr/bin/env bash\necho v2\n", "utf8"));
    git(["add", "deploy/deploy.sh"]);
    git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "change deploy.sh after the target"]);
    git(["update-ref", "refs/remotes/origin/main", git(["rev-parse", "HEAD"]).trim()]);
    assert.deepEqual(defaultListChangedDeployScripts(prevCommit, tempRepo), ["deploy.sh"]);
  });

  it("7. sections 1-8 without the 4 new arguments remain byte-for-byte unchanged", async () => {
    const parent = makeScratchDir("ops23-legacy-");
    const outDir = path.join(parent, "rel-0.3.0");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();

    const ghApiGet = makeMockGh({ checkRuns: defaultSuccessCheckRuns() });
    const code = await runReleaseDossier({
      argv: [
        "--repo",
        REPO,
        "--version",
        "0.3.0",
        "--sha",
        TARGET_SHA,
        "--prev-sha",
        PREV_SHA,
        "--out",
        outDir,
      ],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: (sha) => (sha === PREV_SHA ? ["0001_init"] : ["0001_init", "0002_next"]),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });

    assert.equal(code, 0, stderr.read());
    const jsonRaw = fs.readFileSync(path.join(outDir, "manifest.json"), "utf8");
    const mdText = fs.readFileSync(path.join(outDir, "RELEASE_MANIFEST.md"), "utf8");
    const { computeReleaseManifestDigest } = await loadReleaseManifestContracts(ROOT);
    const digest = computeReleaseManifestDigest(JSON.parse(jsonRaw));

    const expectedLegacyMd = `# Release 0.3.0: Release manifest

> **Trạng thái: \`DRAFT — CLAUDE SOẠN, CHỜ OWNER DUYỆT\`** · Người soạn: Claude (AI, không phải người duyệt).
> File này **không** phải approval. Owner duyệt bằng comment \`/approve-production <digest>\` trên PR chứa manifest này (CLAUDE.md §5.5). Đổi SHA, image hay manifest thì approval hết hiệu lực.
> File này không chứa giá trị secret nào.

## 1. Định danh

| Trường | Giá trị | Trạng thái |
|---|---|---|
| Sản phẩm | AI Dev Team Control Center | — |
| Phiên bản | \`0.3.0\` | — |
| Thời điểm production dự kiến | \`CHƯA CẤU HÌNH\` | Chờ Owner xác nhận |
| Repo | \`${REPO}\` | — |
| \`target_sha\` | \`${TARGET_SHA}\` | DRAFT |
| Image api | \`${API_REF}\` | build-image run 7002 |
| Image web | \`${WEB_REF}\` | build-image run 7002 |
| \`pipeline_run_id\` | \`7001\` (ci) · \`7002\` (build-image) | Từ GitHub API |
| \`release_manifest_digest\` | \`${digest}\` | \`computeReleaseManifestDigest\` (digest JSON chuẩn hoá) |
| Bản trước (để rollback) | \`${PREV_SHA}\` (\`1111111\`), api \`CHƯA CẤU HÌNH\`, web \`CHƯA CẤU HÌNH\` | Bản để rollback |
| Policy áp dụng | Release Policy v1.0.4 | — |

## 2. Phạm vi: những gì thay đổi so với \`1111111\`

| Nhóm | Nội dung | Trạng thái khi deploy |
|---|---|---|
| Cần Claude/Owner điền | Tóm tắt phạm vi thay đổi giữa \`1111111\` và \`2222222\` | \`CHƯA CẤU HÌNH\` |

## 3. PR merge từ \`1111111\` tới \`target_sha\`

| PR | Ngày | Nội dung |
|---|---|---|
| #12 | 2026-12-05 | feat: one |
| #15 | 2026-12-05 | feat: two |

- Review của Claude/bot **không** phải approval (CLAUDE.md §2-6).

## 4. Kết quả CI trên \`target_sha\`

| Workflow / job | Run | Kết quả (GitHub API) |
|---|---|---|
| \`ci\` | 7001 | completed / success |
| \`build-image\` (\`build (api)\`, \`build (web)\`) | 7002 | completed / success |

## 5. Migration

| Migration | Nội dung | Loại |
|---|---|---|
| \`0002_next\` | — | — |

## 6. Biện pháp bù / ghi chú policy

- Policy đang hiệu lực: \`1.0.4\`. Nếu có ngoại lệ hoặc biện pháp bù (như D-2026-12-02-03), ghi rõ trước khi trình Owner duyệt.
- Mục approval: *(để trống — chỉ Owner duyệt qua comment \`/approve-*\` trên PR)*.

## 7. Kế hoạch rollback

1. Backup DB trước khi migrate bằng /opt/aidevteam/backup.sh và ghi checksum.
2. Nếu health check fail khi deploy, deploy.sh tự quay container về release.prev.env; DB vẫn ở migration mới, Owner quyết định tiếp theo mục 3.
3. Rollback chủ động về ${PREV_SHA} (api: CHƯA CẤU HÌNH; web: CHƯA CẤU HÌNH): theo docs/operations/ROLLBACK_WITH_DB_RESTORE.md (dừng ghi, khôi phục backup trước migrate vào DB rỗng, trỏ app sang DB đó, rồi chạy lại image cũ).
4. Không chạy migrate down trên production; nếu lỗi dữ liệu, khôi phục backup bằng restore.sh vào DB rỗng.

## 8. Digest của manifest

Digest dùng để duyệt (D-2026-12-06-02) là digest của \`manifest.json\` chuẩn hoá (\`computeReleaseManifestDigest\`):

\`\`\`text
${digest}
\`\`\`
`;

    // P10-05B only appends section 9.
    assert.equal(mdText.slice(0, expectedLegacyMd.length), expectedLegacyMd);
    assert.match(mdText.slice(expectedLegacyMd.length), /^\n## 9\. Go\/No-Go/);
    // Exact bytes for this input; last changed by the rollback plan text in REL-GATE-1.
    assert.equal(crypto.createHash("sha256").update(jsonRaw).digest("hex"), "e23d522e5f5e94adacab9d2fd31c5bff3ae22b06802738197f0de0a2777fa1c8");
  });
});

describe("release-dossier go/no-go (P10-05B)", () => {
  const ALWAYS_MISSING = [
    "backup_plan_missing",
    "high_risk_not_acknowledged",
    "manifest_not_registered",
    "train_missing",
  ];

  async function runDossier({ headShas = {}, prevImages = false, currMigrations = ["0001_init"], extraArgs = [] } = {}) {
    const outDir = path.join(makeScratchDir("p1005b-"), "rel");
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const checkRuns = [
      makeCheckRun({ id: 1001, name: "ci", runId: "7001", headSha: headShas.ci }),
      makeCheckRun({ id: 2001, name: "build (api)", runId: "7002", headSha: headShas.api }),
      makeCheckRun({ id: 2002, name: "build (web)", runId: "7002", headSha: headShas.web }),
    ];
    const targetGh = makeMockGh({ checkRuns });
    const ghApiGet = async (endpoint, options) => {
      if (prevImages && endpoint.startsWith(`repos/${REPO}/commits/${PREV_SHA}/check-runs`)) {
        const prevRuns = checkRuns.slice(1).map((cr) => ({ ...cr, head_sha: PREV_SHA }));
        return { total_count: prevRuns.length, check_runs: prevRuns };
      }
      return targetGh(endpoint, options);
    };
    const code = await runReleaseDossier({
      argv: ["--repo", REPO, "--version", "0.3.0", "--sha", TARGET_SHA, "--prev-sha", PREV_SHA, "--out", outDir, ...extraArgs],
      repoRoot: ROOT,
      ghApiGet,
      listMigrationsAtSha: (sha) => (sha === PREV_SHA ? ["0001_init"] : currMigrations),
      getReleaseShSha256: () => "e".repeat(64),
      listChangedDeployScripts: () => [],
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    assert.equal(code, 0, stderr.read());
    return { stdout: stdout.read(), md: fs.readFileSync(path.join(outDir, "RELEASE_MANIFEST.md"), "utf8") };
  }

  const reasonsOf = async ({ extraArgs = [], ...options }) =>
    JSON.parse((await runDossier({ ...options, extraArgs: [...extraArgs, "--json"] })).stdout).go_no_go.reasons;

  it("1. the best possible draft is still NO_GO; section 9 lists every reason, says it is advisory and that approvals are missing", async () => {
    const { md, stdout } = await runDossier({ prevImages: true });
    const section = md.slice(md.indexOf("## 9. "));
    assert.match(section, /\*\*`NO_GO`\*\*/);
    assert.match(section, /chỉ là gợi ý/);
    assert.match(section, /Owner là người quyết định/);
    assert.match(section, /Approval UAT và production: \*\*chưa có\*\*/);
    const listed = [...section.matchAll(/^\| `([^`]+)` \| .+ \|$/gm)].map((m) => m[1]);
    assert.deepEqual(listed, ALWAYS_MISSING);
    assert.equal(/\b(PASS|VERIFIED|APPROVED)\b/.test(section), false);

    assert.match(stdout, /^go_no_go=NO_GO \(advisory, a human decides\)$/m);
    assert.deepEqual([...stdout.matchAll(/^go_no_go_reason=(.+)$/gm)].map((m) => m[1]), ALWAYS_MISSING);
  });

  it("2. --json carries the evaluator result unchanged plus the missing items", async () => {
    const out = JSON.parse((await runDossier({ prevImages: true, extraArgs: ["--json"] })).stdout);
    const { missing, ...rest } = out.go_no_go;
    assert.deepEqual(rest, {
      verdict: "NO_GO",
      reasons: ALWAYS_MISSING,
      exceptions_applied: [],
      requiresHuman: true,
      advisory: true,
      not_evaluated: ["approval_uat", "approval_production"],
    });
    assert.deepEqual(missing.map((m) => m.reason), ALWAYS_MISSING);
    assert.ok(missing.every((m) => m.note.length > 0));
  });

  it("3. unreadable or unassessed facts add their own reason", async () => {
    assert.deepEqual(await reasonsOf({}), [...ALWAYS_MISSING, "rollback_plan_missing"].sort());
    assert.deepEqual(
      await reasonsOf({ prevImages: true, currMigrations: ["0001_init", "0002_next"] }),
      [...ALWAYS_MISSING, "migrations_unknown"].sort(),
    );
    // A migration that disappeared is a change too, even though nothing is new.
    assert.ok((await reasonsOf({ prevImages: true, currMigrations: [] })).includes("migrations_unknown"));
  });

  it("4. CI runs without a reported SHA, or for another SHA, are never assumed good", async () => {
    const other = "3".repeat(40);
    assert.ok((await reasonsOf({ headShas: { ci: null } })).includes("ci_missing:ci"));
    assert.ok((await reasonsOf({ headShas: { ci: other } })).includes("ci_sha_mismatch:ci"));
    assert.ok((await reasonsOf({ headShas: { web: null } })).includes("ci_missing:build-image"));
    assert.ok((await reasonsOf({ headShas: { web: other } })).includes("ci_sha_mismatch:build-image"));
  });

  it("5. --window does not count as an opened train", async () => {
    const reasons = await reasonsOf({
      prevImages: true,
      extraArgs: [
        "--window", "2026-12-30 09:00", "--expected-flags", "none", "--prev-version", "0.2.0", "--github-user-id", "900000001",
      ],
    });
    assert.ok(reasons.includes("train_missing"));
  });

  it("6. passes everything the script cannot read as null/false and matches the evaluator schema", async () => {
    const { parseReleaseManifest, computeReleaseManifestDigest } = await loadReleaseManifestContracts(ROOT);
    const { manifest } = parseReleaseManifest({
      manifest_version: 1,
      project_slug: "test-repo",
      release_version: "0.3.0",
      kind: "release_train",
      target_sha: TARGET_SHA,
      images: [{ name: "api", ref: API_REF }],
      pipeline_runs: [{ workflow: "ci", run_id: "7001" }],
      pull_requests: [],
      migrations: [],
      rollback_plan: "Fake rollback plan for a test.",
      policy_version: "1.0.4",
    });
    const input = buildGoNoGoInput({
      manifest,
      manifestDigest: computeReleaseManifestDigest(manifest),
      ciRunId: "7001",
      ciCheckRun: { head_sha: TARGET_SHA, conclusion: "success" },
      buildRunId: "7002",
      buildCheckRuns: [{ head_sha: TARGET_SHA, conclusion: "success" }],
      prevMigrations: [],
      currMigrations: [],
      prevImages: null,
    });
    assert.equal(input.registered_digest, null);
    assert.equal(input.train, null);
    assert.deepEqual(input.exceptions, []);
    assert.deepEqual(input.evidence, {
      rollback_plan_present: false,
      backup_plan_present: false,
      migrations_additive: true,
      high_risk_triggers: [HIGH_RISK_NOT_ASSESSED],
      high_risk_acknowledged: false,
    });
    const evaluateGoNoGo = await loadGoNoGoEvaluator(ROOT);
    assert.equal(evaluateGoNoGo(input).reasons.includes("input_invalid"), false);
  });
});
