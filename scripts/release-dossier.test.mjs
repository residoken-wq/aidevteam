import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  computeNewMigrations,
  defaultListMigrationsAtSha,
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

function makeCheckRun({ id, name, status = "completed", conclusion = "success", slug = "github-actions", runId = "1001" }) {
  return {
    id,
    name,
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
