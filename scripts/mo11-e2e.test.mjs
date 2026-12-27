import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkCookieFileMode,
  overallStatus,
  parseMo11Args,
  parseRunSummary,
  reconcileCost,
  runMo11E2e,
} from "./mo11-e2e.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCRATCH = path.join(ROOT, ".tmp-test-mo11");

// Fake values only. Built from pieces so secret scanners do not flag the test file itself.
const FAKE_COOKIE = ["fakeSessionValue", "0123456789abcdef"].join("_");
const FAKE_GH_TOKEN = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"].join("_");
const FAKE_ANTHROPIC = ["sk", "ant", "api03-FAKEFAKEFAKEFAKEFAKE"].join("-");
const FAKE_EMAIL = ["hoc.vien.test01", "example.com"].join("@");
const RUN_ID = "11111111-2222-4333-8444-555555555555";
const RETRY_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const HEAD_SHA = "a".repeat(40);
const REPO = "pace-test/mo11-sandbox";

const tempDirs = [];
function scratch() {
  fs.mkdirSync(SCRATCH, { recursive: true });
  const dir = fs.mkdtempSync(path.join(SCRATCH, "case-"));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
});
after(() => {
  if (fs.existsSync(SCRATCH) && fs.readdirSync(SCRATCH).length === 0) fs.rmdirSync(SCRATCH);
});

const CONTRACT = {
  objective: "Sửa README của repo thử",
  acceptanceCriteria: [{ id: "AC-1", text: "README có dòng mới" }],
  allowedPaths: ["README.md"],
  forbiddenPaths: [],
  testCommands: [["node", "--version"]],
  outOfScope: [],
};

/**
 * Fake Control Center. `opts.runSequence(n, state)` returns the run status for the n-th GET /runs/:id.
 */
function createFakeServer(opts = {}) {
  const state = {
    requests: [],
    runGets: 0,
    contractGets: 0,
    taskStatus: "BACKLOG",
    run: null,
    retries: [],
    terminal: false,
    prs: [],
    cookieSeen: [],
    origins: [],
  };
  const activeOrg = opts.activeOrg ?? "default";
  const perms = opts.perms ?? ["agent:read", "dispatch:execute", "project:read", "provider_account:read", "run:read", "task:read", "task:write", "worker:read"];
  const repos = opts.repos ?? [{ id: 1, fullName: REPO, private: true, archived: false, removed: false }];
  const cost = opts.cost ?? 250000n;
  const budgetsExtra = opts.budgetsExtra ?? 0n;
  const defaultAgent = {
    slug: "coder-a",
    name: "Coder A",
    title: null,
    model: null,
    providerAccountSlug: "anthropic-main",
    reportsToSlug: null,
    enabled: true,
    description: null,
    capabilities: [],
    maxActiveTasks: 3,
    activeTaskCount: 0,
    createdAt: "x",
    updatedAt: "x",
    archivedAt: null,
  };
  const defaultWorker = {
    slug: "runner-a",
    name: "Runner A",
    type: opts.workerType ?? "remote_coding",
    workspacePath: "/w",
    projectSlug: null,
    enabled: true,
    description: null,
    createdAt: "x",
    updatedAt: "x",
    archivedAt: null,
  };
  const defaultProviderAccount = {
    slug: "anthropic-main",
    name: "Anthropic Main",
    provider: "anthropic",
    usageMode: "api",
    secretRefStatus: "configured",
    keyHint: "abcd",
    description: null,
    licenseStatus: "approved",
    createdAt: "x",
    updatedAt: "x",
    archivedAt: null,
  };

  function runDto() {
    return {
      id: RUN_ID,
      projectSlug: "pilot",
      taskNumber: 7,
      workerSlug: "runner-a",
      status: state.run.status,
      attempt: 1,
      queuedAt: "2026-12-24T01:00:00.000Z",
      startedAt: state.run.status === "QUEUED" ? null : "2026-12-24T01:00:05.000Z",
      finishedAt: state.run.finishedAt,
      outputSummary: state.run.summary,
      log: state.run.log,
      errorCode: state.run.errorCode,
      retryOf: null,
      retryCount: 0,
      deadLetteredAt: null,
      deadLetterReason: null,
    };
  }

  function setStatus(status, extra = {}) {
    state.run.status = status;
    if (["SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"].includes(status) && !state.run.finishedAt) {
      state.run.finishedAt = "2026-12-24T01:05:00.000Z";
      state.terminal = true;
    }
    Object.assign(state.run, extra);
  }

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const route = `${req.method} ${url.pathname}`;
      state.requests.push(route);
      state.cookieSeen.push(req.headers.cookie ?? "");
      if (req.method !== "GET") state.origins.push(req.headers.origin ?? "");
      const send = (status, json, headers = {}) => {
        res.writeHead(status, { "Content-Type": "application/json", ...headers });
        res.end(json === undefined ? "" : JSON.stringify(json));
      };
      if (opts.override) {
        const o = opts.override(route, state);
        if (o) return send(o.status, o.json, o.headers);
      }
      if (route === "GET /auth/me") {
        return send(200, {
          githubUserId: 1001,
          githubLogin: "tester",
          activeOrg: { slug: activeOrg, timezone: "Asia/Ho_Chi_Minh", roles: ["org_admin"], permissions: perms },
        });
      }
      if (route === "GET /workers") {
        return send(200, { items: opts.workers ?? [defaultWorker], limit: 100, offset: 0 });
      }
      if (route === "GET /workers/runner-a") {
        return send(200, opts.workerDto ?? defaultWorker);
      }
      if (route === "GET /projects/pilot") {
        if (opts.projectMissing) return send(404, { statusCode: 404, message: "not_found" });
        return send(200, { slug: "pilot", name: "Pilot", description: null, createdAt: "x", updatedAt: "x", archivedAt: opts.projectArchivedAt ?? null });
      }
      if (route === "GET /projects/pilot/github") return send(200, { repos, pulls: [] });
      if (route === "GET /provider-accounts") {
        return send(200, { items: opts.providerAccounts ?? [defaultProviderAccount], limit: 100, offset: 0 });
      }
      if (route === "GET /agent-models") {
        const models = opts.allowedModels ?? ["claude-sonnet-4-20250514"];
        return send(200, {
          provider: "anthropic",
          models,
          defaultModel: models[0] ?? "claude-sonnet-4-20250514",
          byProvider: opts.modelsByProvider ?? [{ provider: "anthropic", models, defaultModel: models[0] ?? "claude-sonnet-4-20250514" }],
        });
      }
      if (route === "GET /agents") {
        return send(200, { items: opts.agents ?? [defaultAgent], limit: 100, offset: 0 });
      }
      if (route.startsWith("GET /agents/") && route !== "GET /agents/monitor") {
        const slug = route.slice("GET /agents/".length);
        const list = opts.agents ?? [defaultAgent];
        const found = list.find((a) => a.slug === slug);
        return found ? send(200, found) : send(404, { statusCode: 404, message: "not_found" });
      }
      if (route === "GET /agents/monitor") {
        return send(200, {
          generated_at: "x",
          stale_ms: 90000,
          live_instance_count: opts.liveInstanceCount ?? 1,
          workers: opts.monitorWorkers ?? [
            {
              slug: "runner-a",
              name: "Runner A",
              status: "idle",
              disabled: false,
              running_confirmed: 0,
              running_unconfirmed: 0,
              queued: 0,
              oldest_queued_at: null,
              last_run_finished_at: null,
            },
          ],
          agents: [],
        });
      }
      if (route === "POST /projects/pilot/tasks") return send(201, { number: 7, projectSlug: "pilot", status: "BACKLOG", title: "t" });
      if (route === "PUT /projects/pilot/tasks/7/contract") return send(200, { contract: JSON.parse(body) });
      if (route === "GET /projects/pilot/tasks/7") return send(200, { number: 7, status: state.taskStatus, agentSlug: opts.taskAgentSlug ?? null });
      if (route === "POST /projects/pilot/tasks/7/transitions") {
        state.taskStatus = "TODO";
        return send(200, { number: 7, status: "TODO" });
      }
      if (route === "GET /projects/pilot/tasks/7/contract") {
        state.contractGets++;
        return send(200, { contract: CONTRACT, approval: { matchesCurrentContract: state.contractGets >= (opts.approveAfter ?? 2) } });
      }
      if (route === "POST /projects/pilot/tasks/7/dispatch") {
        if (opts.dispatchError) return send(opts.dispatchError.status, { statusCode: opts.dispatchError.status, message: opts.dispatchError.message });
        state.run = { status: "QUEUED", finishedAt: null, summary: null, log: null, errorCode: null };
        return send(201, runDto());
      }
      if (route === `GET /runs/${RUN_ID}`) {
        state.runGets++;
        if (opts.runSequence) opts.runSequence(state.runGets, state, setStatus);
        return send(200, runDto());
      }
      if (route === `POST /runs/${RUN_ID}/cancel`) {
        setStatus("CANCELLED");
        return send(200, runDto());
      }
      if (route === `POST /runs/${RETRY_ID}/cancel`) {
        state.retries = state.retries.map((r) => ({ ...r, status: "CANCELLED" }));
        return send(200, { id: RETRY_ID, status: "CANCELLED" });
      }
      if (route === "GET /projects/pilot/tasks/7/runs") return send(200, { items: [runDto(), ...state.retries], limit: 200, offset: 0 });
      if (route === "GET /projects/pilot/tasks/7/pull-requests") return send(200, { items: state.prs });
      if (route === "GET /usage") {
        const total = 1_000_000n + (state.terminal ? cost : 0n);
        return send(200, {
          month: "2026-12",
          totals: { estimated_cost_usd_micros: total.toString(), reserved_open_usd_micros: "0" },
          by_purpose: [
            {
              purpose: "coding_patch",
              estimated_cost_usd_micros: (state.terminal ? cost : 0n).toString(),
              requests: { total: state.terminal ? 1 : 0, reserved: 0, completed: state.terminal ? 1 : 0, failed: 0 },
            },
          ],
        });
      }
      if (route === "GET /budgets") {
        const used = 1_000_000n + (state.terminal ? cost + budgetsExtra : 0n);
        const orgBudgets = opts.orgBudgets ?? [
          {
            provider: "anthropic",
            limitUsdMicros: "10000000",
            usedUsdMicros: used.toString(),
            reservedUsdMicros: "0",
            totalUsdMicros: used.toString(),
            remainingUsdMicros: "9000000",
            percentUsed: 10,
            alertLevel: "ok",
            source: "org_budget",
            updatedAt: "x",
          },
        ];
        return send(200, { orgSlug: "default", month: "2026-12", orgBudgets, accountBudgets: [] });
      }
      return send(404, { statusCode: 404, message: "not_found" });
    });
  });
  return { server, state, setStatus };
}

async function withServer(opts, fn) {
  const fake = createFakeServer(opts);
  await new Promise((r) => fake.server.listen(0, "127.0.0.1", r));
  const { port } = fake.server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`, fake);
  } finally {
    await new Promise((r) => fake.server.close(r));
  }
}

function writeInputs(dir, { repo = REPO, cookie = FAKE_COOKIE } = {}) {
  const cookieFile = path.join(dir, "cookie.txt");
  fs.writeFileSync(cookieFile, `${cookie}\n`, { mode: 0o600 });
  const contractFile = path.join(dir, "contract.json");
  fs.writeFileSync(contractFile, JSON.stringify({ repo, task: { title: "MO-11 thử nghiệm", description: "Task giả" }, contract: CONTRACT }));
  return { cookieFile, contractFile };
}

function baseArgv(baseUrl, dir, files, scenario, extra = []) {
  return [
    "--base-url", baseUrl,
    "--session-cookie-file", files.cookieFile,
    "--org", "default",
    "--project", "pilot",
    "--worker", "runner-a",
    "--scenario", scenario,
    "--contract", files.contractFile,
    "--allow-repo", REPO,
    "--out", path.join(dir, "out"),
    "--poll-sec", "1",
    "--timeout-min", "2",
    "--observe-min", "1",
    "--approval-wait-min", "1",
    ...extra,
  ];
}

function harnessOpts(extra = {}) {
  let t = Date.parse("2026-12-24T01:00:00Z");
  const out = { stdout: "", stderr: "" };
  return {
    out,
    opts: {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        await new Promise((r) => setImmediate(r));
      },
      stdout: { write: (s) => (out.stdout += s) },
      stderr: { write: (s) => (out.stderr += s) },
      platform: "win32",
      ...extra,
    },
  };
}

function readEvidence(dir) {
  const evDir = path.join(dir, "out", "evidence");
  const files = fs.readdirSync(evDir);
  const md = fs.readFileSync(path.join(evDir, files.find((f) => f.endsWith(".md"))), "utf8");
  const json = JSON.parse(fs.readFileSync(path.join(evDir, files.find((f) => f.endsWith(".json"))), "utf8"));
  return { md, json, raw: md + JSON.stringify(json) };
}

const happySequence = (n, state, setStatus) => {
  if (n === 1) setStatus("RUNNING");
  if (n === 3) {
    setStatus("SUCCEEDED", {
      summary: `draft PR #42 https://github.com/${REPO}/pull/42 from ai/t7-mo11-abcdef123456 at ${HEAD_SHA}: 1 file(s), 5 patch line(s); 1 test command(s) passed; needs human review`,
      log: `fetched repo with token ${FAKE_GH_TOKEN}\nkey ${FAKE_ANTHROPIC}\ncontact ${FAKE_EMAIL}\ncookie echo ${FAKE_COOKIE}`,
    });
    state.prs = [
      { repoFullName: REPO, number: 42, title: "t", state: "open", merged: false, draft: true, headRef: "ai/t7-mo11-abcdef123456", headSha: HEAD_SHA, baseRef: "main", baseSha: "b".repeat(40), matchedBy: "branch", htmlUrl: `https://github.com/${REPO}/pull/42`, ghUpdatedAt: "x" },
    ];
  }
};

describe("mo11-e2e scenarios against a fake Control Center", () => {
  before(() => fs.mkdirSync(SCRATCH, { recursive: true }));

  it("happy: records run, SHA, draft PR, tests, cost PASS and redacts secrets", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: happySequence }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts);
      assert.equal(code, 0, out.stderr);
      const { md, json, raw } = readEvidence(dir);
      assert.equal(json.overall, "PASS");
      assert.equal(json.run.id, RUN_ID);
      assert.equal(json.result.headSha, HEAD_SHA);
      assert.equal(json.result.prUrl, `https://github.com/${REPO}/pull/42`);
      assert.equal(json.cost.status, "PASS");
      assert.equal(json.cost.usageDeltaMicros, "250000");
      assert.equal(json.cost.runCostAttributable, true);
      assert.match(md, /^# Bằng chứng MO-11/);
      assert.match(md, /## 3\. Đối soát chi phí/);
      assert.equal(json.notObserved.find((c) => c.id === "H7").status, "UNVERIFIED"); // T13 ruleset item
      assert.match(md, /Mục harness không quan sát được/);
      for (const secret of [FAKE_GH_TOKEN, FAKE_ANTHROPIC, FAKE_EMAIL, FAKE_COOKIE]) {
        assert.equal(raw.includes(secret), false, `evidence leaked ${secret.slice(0, 6)}…`);
        assert.equal(out.stdout.includes(secret) || out.stderr.includes(secret), false);
      }
      assert.match(raw, /\[REDACTED\]/);
      // Contract approval is waited for, never performed.
      assert.equal(fake.state.requests.some((r) => r.includes("contract/approve")), false);
      assert.equal(json.operatorSteps.length, 1);
      assert.match(out.stderr, /BƯỚC OPERATOR/);
      // Cookie only in the header, Origin on state-changing calls.
      assert.ok(fake.state.cookieSeen.every((c) => c === `__Host-cc_session=${FAKE_COOKIE}`));
      assert.ok(fake.state.origins.every((o) => o === baseUrl));
      assert.equal(fake.state.requests.some((r) => /merge|approve|deploy/.test(r)), false);
    });
  });

  it("cancel: cancels a RUNNING run, it stays CANCELLED and no PR appears", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: (n, s, set) => n === 1 && set("RUNNING") }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "cancel"), opts);
      const { json } = readEvidence(dir);
      assert.equal(json.run.status, "CANCELLED");
      for (const id of ["C1", "C2", "C3", "C4"]) assert.equal(json.checks.find((c) => c.id === id).status, "PASS", id);
      assert.equal(json.notObserved.find((c) => c.id === "C5").status, "UNVERIFIED");
      assert.equal(json.overall, "PASS");
      assert.equal(code, 0, out.stderr);
      assert.ok(fake.state.requests.includes(`POST /runs/${RUN_ID}/cancel`));
    });
  });

  it("cancel: a PR appearing after cancel is a FAIL", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      {
        runSequence: (n, s, set) => {
          if (n === 1) set("RUNNING");
          if (s.run.status === "CANCELLED") s.prs = [{ repoFullName: REPO, number: 9 }];
        },
      },
      async (baseUrl) => {
        const { opts } = harnessOpts();
        const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "cancel"), opts);
        assert.equal(code, 1);
        assert.equal(readEvidence(dir).json.checks.find((c) => c.id === "C4").status, "FAIL");
      },
    );
  });

  it("crash-observe: prints operator step, observes INTERRUPTED lease_expired and cancels retries", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      {
        runSequence: (n, s, set) => {
          if (n === 1) set("RUNNING");
          if (n === 4) {
            set("INTERRUPTED", { errorCode: "lease_expired" });
            s.retries = [{ id: RETRY_ID, status: "QUEUED", retryOf: RUN_ID }];
          }
        },
      },
      async (baseUrl, fake) => {
        const { opts, out } = harnessOpts();
        const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "crash-observe", ["--cancel-retries", "--runner-unit", "aidevteam-remote-worker@pilot"]), opts);
        const { json, md } = readEvidence(dir);
        assert.equal(json.checks.find((c) => c.id === "K2").status, "PASS");
        assert.equal(json.retries.length, 1);
        assert.equal(json.retries[0].cancelled, true);
        assert.ok(fake.state.requests.includes(`POST /runs/${RETRY_ID}/cancel`));
        assert.match(out.stderr, /SIGKILL aidevteam-remote-worker@pilot/);
        assert.match(md, /## 4\. Bước operator/);
        assert.equal(code, 0, JSON.stringify(json.checks));
      },
    );
  });

  it("crash-observe: SUCCEEDED instead of INTERRUPTED is a FAIL", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: (n, s, set) => (n === 1 ? set("RUNNING") : n === 3 && set("SUCCEEDED")) }, async (baseUrl) => {
      const { opts } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "crash-observe"), opts), 1);
      assert.equal(readEvidence(dir).json.checks.find((c) => c.id === "K2").status, "FAIL");
    });
  });

  it("late-callback-observe: run stays INTERRUPTED after SIGCONT; flip is a FAIL", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: (n, s, set) => (n === 1 ? set("RUNNING") : n === 3 && set("INTERRUPTED", { errorCode: "lease_expired" })) }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "late-callback-observe"), opts);
      const { json } = readEvidence(dir);
      assert.equal(json.checks.find((c) => c.id === "L3").status, "PASS");
      assert.equal(json.notObserved.find((c) => c.id === "L4").status, "UNVERIFIED");
      assert.equal(json.notObserved.find((c) => c.id === "OP").status, "UNVERIFIED");
      assert.equal(code, 0);
      assert.match(out.stderr, /SIGSTOP/);
      assert.match(out.stderr, /SIGCONT/);
    });

    const dir2 = scratch();
    const files2 = writeInputs(dir2);
    await withServer(
      {
        runSequence: (n, s, set) => {
          if (n === 1) set("RUNNING");
          if (n === 3) set("INTERRUPTED", { errorCode: "lease_expired" });
          if (n === 6) s.run.status = "SUCCEEDED"; // late callback wrongly applied
        },
      },
      async (baseUrl) => {
        const { opts } = harnessOpts();
        assert.equal(await runMo11E2e(baseArgv(baseUrl, dir2, files2, "late-callback-observe"), opts), 1);
        assert.equal(readEvidence(dir2).json.checks.find((c) => c.id === "L3").status, "FAIL");
      },
    );
  });

  it("timeout: a run that never finishes is recorded as FAIL", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: (n, s, set) => n === 1 && set("RUNNING") }, async (baseUrl) => {
      const { opts } = harnessOpts();
      const code = await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts);
      assert.equal(code, 1);
      const { json } = readEvidence(dir);
      assert.equal(json.checks.find((c) => c.id === "H1").status, "FAIL");
      assert.equal(json.cost.status, "PASS"); // nothing spent, both deltas 0
    });
  });

  it("contract approval timeout refuses without dispatching", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ approveAfter: 1_000_000 }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 2);
      assert.match(out.stderr, /not approved in time/);
      assert.equal(fake.state.requests.some((r) => r.endsWith("/dispatch")), false);
    });
  });

  it("API error on dispatch: exits 1, nothing written, error code shown", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ dispatchError: { status: 409, message: "remote_worker_disabled" } }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 1);
      assert.match(out.stderr, /api_409_remote_worker_disabled/);
      assert.equal(fs.existsSync(path.join(dir, "out")), false);
    });
  });

  it("API error while observing: evidence FAIL with error code, secrets in error message redacted", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      {
        override: (route, s) =>
          route === `GET /runs/${RUN_ID}` && s.run ? { status: 500, json: { statusCode: 500, message: `boom ${FAKE_GH_TOKEN}` } } : null,
      },
      async (baseUrl) => {
        const { opts } = harnessOpts();
        assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 1);
        const { json, raw } = readEvidence(dir);
        assert.equal(json.checks.find((c) => c.id === "E1").status, "FAIL");
        assert.match(json.checks.find((c) => c.id === "E1").detail, /^api_500_/);
        assert.equal(raw.includes(FAKE_GH_TOKEN), false);
      },
    );
  });

  it("redirects are refused (cookie never follows a redirect)", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ override: (route) => (route === "GET /auth/me" ? { status: 302, json: undefined, headers: { Location: "https://elsewhere.example/" } } : null) }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 1);
      assert.match(out.stderr, /redirect_refused/);
    });
  });

  it("cost mismatch between /usage and /budgets is a FAIL", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ runSequence: happySequence, budgetsExtra: 1n }, async (baseUrl) => {
      const { opts } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 1);
      const { json, md } = readEvidence(dir);
      assert.equal(json.cost.status, "FAIL");
      assert.equal(json.cost.reason, "usage_and_budgets_disagree");
      assert.equal(json.overall, "FAIL");
      assert.match(md, /usage_and_budgets_disagree/);
    });
  });

  it("without provider_account:read the cost check is UNVERIFIED", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      { runSequence: happySequence, perms: ["dispatch:execute", "project:read", "run:read", "task:read", "task:write", "worker:read"] },
      async (baseUrl) => {
        const { opts } = harnessOpts();
        assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 3);
        assert.equal(readEvidence(dir).json.cost.status, "UNVERIFIED");
      },
    );
  });
});

describe("mo11-e2e refusals", () => {
  it("refuses a cookie file readable by group/other on POSIX", async () => {
    assert.throws(() => checkCookieFileMode(0o100644, "linux"), /chmod 600/);
    assert.throws(() => checkCookieFileMode(0o100640, "darwin"), /chmod 600/);
    assert.doesNotThrow(() => checkCookieFileMode(0o100600, "linux"));
    assert.doesNotThrow(() => checkCookieFileMode(0o100644, "win32"));

    const dir = scratch();
    const files = writeInputs(dir);
    fs.chmodSync(files.cookieFile, 0o644);
    const mode = fs.statSync(files.cookieFile).mode;
    const { opts, out } = harnessOpts({ platform: "linux" });
    const code = await runMo11E2e(baseArgv("http://127.0.0.1:9", dir, files, "happy"), opts);
    if ((mode & 0o077) !== 0) {
      assert.equal(code, 2);
      assert.match(out.stderr, /chmod 600/);
    }
    assert.equal(out.stderr.includes(FAKE_COOKIE), false);
  });

  it("never echoes a malformed cookie file", async () => {
    const dir = scratch();
    const files = writeInputs(dir, { cookie: "bad cookie with spaces and ; semicolons" });
    const { opts, out } = harnessOpts();
    assert.equal(await runMo11E2e(baseArgv("http://127.0.0.1:9", dir, files, "happy"), opts), 2);
    assert.equal(out.stderr.includes("semicolons"), false);
  });

  it("refuses when --allow-repo does not match the contract repo", async () => {
    const dir = scratch();
    const files = writeInputs(dir, { repo: "pace-test/other-sandbox" });
    const { opts, out } = harnessOpts();
    assert.equal(await runMo11E2e(baseArgv("http://127.0.0.1:9", dir, files, "happy"), opts), 2);
    assert.match(out.stderr, /does not match the repo in --contract/);
  });

  it("refuses a repo that does not look like a test repo", async () => {
    const dir = scratch();
    const files = writeInputs(dir, { repo: "pace-prod/hula-api" });
    const argv = baseArgv("http://127.0.0.1:9", dir, files, "happy").map((a) => (a === REPO ? "pace-prod/hula-api" : a));
    const { opts, out } = harnessOpts();
    assert.equal(await runMo11E2e(argv, opts), 2);
    assert.match(out.stderr, /does not look like a test repository/);
  });

  it("refuses when the project's linked repo differs from --allow-repo (nothing created)", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ repos: [{ id: 2, fullName: "pace-prod/hula-api", private: true, archived: false, removed: false }] }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 2);
      assert.match(out.stderr, /does not match --allow-repo/);
      assert.equal(fake.state.requests.some((r) => r.startsWith("POST")), false);
    });
  });

  it("refuses when the session's active org differs, or the worker is not remote_coding", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ activeOrg: "other" }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 2);
      assert.match(out.stderr, /active org/);
    });
    await withServer({ workerType: "mock" }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      assert.equal(await runMo11E2e(baseArgv(baseUrl, dir, files, "happy"), opts), 2);
      assert.match(out.stderr, /not a remote_coding worker/);
    });
  });
});

describe("mo11-e2e pure helpers", () => {
  const ok = [
    "--base-url", "https://cc.example.com", "--session-cookie-file", "c", "--org", "default", "--project", "pilot",
    "--worker", "runner-a", "--scenario", "happy", "--contract", "x.json", "--allow-repo", REPO, "--out", "o",
  ];

  it("parses arguments strictly", () => {
    const a = parseMo11Args(ok);
    assert.equal(a.origin, "https://cc.example.com");
    assert.equal(a.timeoutMin, 30);
    assert.throws(() => parseMo11Args(ok.slice(2)), /--base-url is required/);
    assert.throws(() => parseMo11Args([...ok, "--bogus"]), /Unknown argument/);
    assert.throws(() => parseMo11Args([...ok, "--org", "x"]), /given twice/);
    assert.throws(() => parseMo11Args(ok.map((v) => (v === "happy" ? "explode" : v))), /--scenario/);
    assert.throws(() => parseMo11Args(ok.map((v) => (v === "https://cc.example.com" ? "http://cc.example.com" : v))), /https/);
    assert.throws(() => parseMo11Args(ok.map((v) => (v === "https://cc.example.com" ? "https://u:p@cc.example.com" : v))), /credentials/);
    assert.throws(() => parseMo11Args([...ok, "--timeout-min", "0"]), /between/);
    assert.throws(() => parseMo11Args([...ok, "--cancel-retries"]), /only applies/);
    assert.throws(() => parseMo11Args([...ok, "--runner-unit", "x; rm -rf /"]), /invalid characters/);
  });

  it("parses the coding runner summary", () => {
    const s = parseRunSummary(`draft PR #3 https://github.com/${REPO}/pull/3 from ai/t1-x-0123456789ab at ${HEAD_SHA}: 1 file(s), 2 patch line(s); 2 test command(s) not run (no sandbox); needs human review`);
    assert.equal(s.prNumber, 3);
    assert.equal(s.testsNotRun, true);
    assert.equal(parseRunSummary(`patch committed on ai/x at ${HEAD_SHA}: 1 file(s); not pushed`), null);
    assert.equal(parseRunSummary(null), null);
  });

  it("reconciles cost and fails closed on month change", () => {
    const snap = (u, b, month = "2026-12") => ({
      usage: { month, totalMicros: u, reservedOpenMicros: 0n, codingPatchMicros: u, codingPatchRequests: 0 },
      budgets: { month, usedMicros: b },
      error: null,
    });
    assert.equal(reconcileCost(snap(1n, 1n), snap(5n, 5n)).status, "PASS");
    assert.equal(reconcileCost(snap(1n, 1n), snap(5n, 6n)).status, "FAIL");
    assert.equal(reconcileCost(snap(5n, 5n), snap(1n, 1n)).status, "FAIL");
    assert.equal(reconcileCost(snap(1n, 1n), snap(5n, 5n, "2027-01")).status, "UNVERIFIED");
    assert.equal(reconcileCost({ error: "x" }, snap(1n, 1n)).status, "UNVERIFIED");
  });

  it("computes the overall status", () => {
    assert.equal(overallStatus([{ status: "PASS" }]), "PASS");
    assert.equal(overallStatus([{ status: "PASS" }, { status: "UNVERIFIED" }]), "UNVERIFIED");
    assert.equal(overallStatus([{ status: "UNVERIFIED" }, { status: "FAIL" }]), "FAIL");
  });
});

describe("mo11-e2e --preflight mode", () => {
  function preflightArgv(baseUrl, files, extra = []) {
    return [
      "--preflight",
      "--base-url", baseUrl,
      "--session-cookie-file", files.cookieFile,
      "--org", "default",
      "--project", "pilot",
      ...extra,
    ];
  }

  it("all checks PASS -> exit 0, prints table, sends only GET requests, never echoes cookie", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({}, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--worker", "runner-a", "--allow-repo", REPO, "--task", "7"]), opts);
      assert.equal(code, 0, out.stderr + out.stdout);
      assert.ok(fake.state.requests.length > 0);
      assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")), `non-GET request: ${fake.state.requests.join(", ")}`);
      assert.match(out.stdout, /P1/);
      assert.match(out.stdout, /P7/);
      assert.match(out.stdout, /PASS/);
      assert.equal(out.stdout.includes(FAKE_COOKIE) || out.stderr.includes(FAKE_COOKIE), false);
    });
  });

  it("missing anthropic key or non-db keyHint -> FAIL (exit 1) and GET-only", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      {
        providerAccounts: [
          {
            slug: "anthropic-main",
            name: "Anthropic Main",
            provider: "anthropic",
            usageMode: "api",
            secretRefStatus: "missing",
            keyHint: null,
            description: null,
            licenseStatus: "approved",
            createdAt: "x",
            updatedAt: "x",
            archivedAt: null,
          },
        ],
      },
      async (baseUrl, fake) => {
        const { opts, out } = harnessOpts();
        const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
        assert.equal(code, 1);
        const parsed = JSON.parse(out.stdout);
        assert.equal(parsed.overall, "FAIL");
        assert.equal(parsed.checks.find((c) => c.id === "P4").status, "FAIL");
        assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
      },
    );

    await withServer(
      {
        providerAccounts: [
          {
            slug: "anthropic-env",
            name: "Anthropic Env",
            provider: "anthropic",
            usageMode: "api",
            secretRefStatus: "configured",
            keyHint: null,
            description: null,
            licenseStatus: "approved",
            createdAt: "x",
            updatedAt: "x",
            archivedAt: null,
          },
        ],
      },
      async (baseUrl, fake) => {
        const { opts, out } = harnessOpts();
        const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
        assert.equal(code, 1);
        const parsed = JSON.parse(out.stdout);
        assert.equal(parsed.checks.find((c) => c.id === "P4").status, "FAIL");
        assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
      },
    );
  });

  it("missing anthropic monthly budget -> FAIL (exit 1)", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ orgBudgets: [] }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
      assert.equal(code, 1);
      const parsed = JSON.parse(out.stdout);
      assert.equal(parsed.checks.find((c) => c.id === "P5").status, "FAIL");
      assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
    });
  });

  it("invalid agent model -> FAIL (exit 1); valid model -> PASS (exit 0)", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    const badAgent = {
      slug: "coder-a",
      name: "Coder A",
      title: null,
      model: "claude-disallowed-model",
      providerAccountSlug: "anthropic-main",
      reportsToSlug: null,
      enabled: true,
      description: null,
      capabilities: [],
      maxActiveTasks: 3,
      activeTaskCount: 0,
      createdAt: "x",
      updatedAt: "x",
      archivedAt: null,
    };
    await withServer({ taskAgentSlug: "coder-a", agents: [badAgent] }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--task", "7", "--json"]), opts);
      assert.equal(code, 1);
      const parsed = JSON.parse(out.stdout);
      assert.equal(parsed.checks.find((c) => c.id === "P6").status, "FAIL");
      assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
    });

    const goodAgent = { ...badAgent, model: "claude-sonnet-4-20250514" };
    await withServer({ taskAgentSlug: "coder-a", agents: [goodAgent] }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--task", "7", "--json"]), opts);
      assert.equal(code, 0, out.stdout);
      const parsed = JSON.parse(out.stdout);
      assert.equal(parsed.checks.find((c) => c.id === "P6").status, "PASS");
    });
  });

  it("endpoint returning 403 -> UNVERIFIED (exit 3) and GET-only", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer(
      {
        override: (route) => (route === "GET /budgets" ? { status: 403, json: { statusCode: 403, message: "forbidden" } } : null),
      },
      async (baseUrl, fake) => {
        const { opts, out } = harnessOpts();
        const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
        assert.equal(code, 3);
        const parsed = JSON.parse(out.stdout);
        assert.equal(parsed.overall, "UNVERIFIED");
        assert.equal(parsed.checks.find((c) => c.id === "P5").status, "UNVERIFIED");
        assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
      },
    );
  });

  it("no online worker or missing permission or wrong org -> FAIL (exit 1)", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    await withServer({ liveInstanceCount: 0 }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
      assert.equal(code, 1);
      assert.equal(JSON.parse(out.stdout).checks.find((c) => c.id === "P7").status, "FAIL");
    });

    await withServer({ perms: ["project:read"] }, async (baseUrl) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
      assert.equal(code, 1);
      assert.equal(JSON.parse(out.stdout).checks.find((c) => c.id === "P2").status, "FAIL");
    });

    await withServer({ activeOrg: "other" }, async (baseUrl, fake) => {
      const { opts, out } = harnessOpts();
      const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
      assert.equal(code, 1);
      const parsed = JSON.parse(out.stdout);
      assert.equal(parsed.checks.find((c) => c.id === "P1").status, "FAIL");
      assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
    });
  });

  it("preflight scrubs secrets from error details and checks GET /agents when --task is omitted", async () => {
    const dir = scratch();
    const files = writeInputs(dir);
    const badAgent = {
      slug: "coder-a",
      name: "Coder A",
      title: null,
      model: "claude-bad",
      providerAccountSlug: "anthropic-main",
      reportsToSlug: null,
      enabled: true,
      description: null,
      capabilities: [],
      maxActiveTasks: 3,
      activeTaskCount: 0,
      createdAt: "x",
      updatedAt: "x",
      archivedAt: null,
    };
    await withServer(
      {
        agents: [badAgent],
        override: (route) =>
          route === "GET /budgets"
            ? { status: 500, json: { statusCode: 500, message: `secret ${FAKE_GH_TOKEN} cookie ${FAKE_COOKIE}` } }
            : null,
      },
      async (baseUrl, fake) => {
        const { opts, out } = harnessOpts();
        const code = await runMo11E2e(preflightArgv(baseUrl, files, ["--json"]), opts);
        assert.equal(code, 1);
        assert.equal(out.stdout.includes(FAKE_GH_TOKEN), false);
        assert.equal(out.stdout.includes(FAKE_COOKIE), false);
        const parsed = JSON.parse(out.stdout);
        assert.equal(parsed.checks.find((c) => c.id === "P5").status, "FAIL");
        assert.equal(parsed.checks.find((c) => c.id === "P6").status, "FAIL");
        assert.ok(fake.state.requests.every((r) => r.startsWith("GET ")));
      },
    );
  });

  it("preflight CLI argument validation", () => {
    const okPre = ["--preflight", "--base-url", "https://cc.example.com", "--session-cookie-file", "c", "--org", "default", "--project", "pilot"];
    const a = parseMo11Args(okPre);
    assert.equal(a.preflight, true);
    assert.equal(a.scenario, null);
    assert.throws(() => parseMo11Args([...okPre, "--cancel-retries"]), /--cancel-retries/);
    assert.throws(() => parseMo11Args([...okPre, "--contract", "x.json"]), /--allow-repo/);
  });
});
