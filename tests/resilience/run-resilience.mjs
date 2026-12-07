#!/usr/bin/env node
/**
 * P10-03 Resilience & Chaos Test Suite (real local processes against an isolated *_test DB).
 *
 * Exercises built artifacts:
 *   - node apps/api/dist/main.js
 *   - node apps/api/dist/worker-main.js
 *   - node packages/db/dist/admin-cli.js
 *
 * Safety invariants:
 *   - Uses a dedicated *_test database (default: resilience_p10_03_test), never production/staging.
 *   - Never stops/restarts Docker/WSL or alters PostgreSQL cluster config.
 *   - Only terminates backend connections whose datname equals the dedicated *_test database.
 *   - Uses fake data only (Test User 01+, @example.com, GitHub IDs >= 900000001).
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

const DEFAULT_PGHOST = process.env.PGHOST || "127.0.0.1";
const DEFAULT_PGPORT = process.env.PGPORT || "55432";
const DEFAULT_PGUSER = process.env.PGUSER || "postgres";
const DEFAULT_DB_NAME = "resilience_p10_03_test";

const SESSION_COOKIE = "__Host-cc_session";
const PUBLIC_BASE_URL = "https://cc.example.com";

const FAKE_OAUTH_CLIENT_ID = ["Iv1", "fake", "p1003"].join(".");
const FAKE_OAUTH_SECRET = ["fake", "oauth", "secret", "p1003", "resilience"].join("-");
const FAKE_WEBHOOK_SECRET = ["fake", "webhook", "secret", "p1003", "resilience"].join("-");

const API_MAIN_JS = path.join(REPO_ROOT, "apps/api/dist/main.js");
const WORKER_MAIN_JS = path.join(REPO_ROOT, "apps/api/dist/worker-main.js");
const DB_CLI_JS = path.join(REPO_ROOT, "packages/db/dist/cli.js");
const ADMIN_CLI_JS = path.join(REPO_ROOT, "packages/db/dist/admin-cli.js");
const DB_INDEX_JS = path.join(REPO_ROOT, "packages/db/dist/index.js");
const WR_INDEX_JS = path.join(REPO_ROOT, "packages/worker-runtime/dist/index.js");
const RUN_QUEUE_JS = path.join(REPO_ROOT, "apps/api/dist/runs/run-queue.service.js");

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function parseDatabaseConfig() {
  const override = process.env.RESILIENCE_DATABASE_URL?.trim();
  if (override) {
    const parsed = new URL(override);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error(`Unsupported protocol: ${parsed.protocol}`);
    }
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      throw new Error(`Refusing non-local host: ${parsed.hostname}`);
    }
    const dbName = parsed.pathname.replace(/^\/+/, "");
    if (!/^[a-z0-9_]+_test$/.test(dbName)) {
      throw new Error(`Database name '${dbName}' must end with _test`);
    }
    const adminUrl = new URL(override);
    adminUrl.pathname = "/postgres";
    return { dbName, dbUrl: override, adminUrl: adminUrl.toString() };
  }
  const dbUrl = `postgres://${DEFAULT_PGUSER}@${DEFAULT_PGHOST}:${DEFAULT_PGPORT}/${DEFAULT_DB_NAME}`;
  const adminUrl = `postgres://${DEFAULT_PGUSER}@${DEFAULT_PGHOST}:${DEFAULT_PGPORT}/postgres`;
  return { dbName: DEFAULT_DB_NAME, dbUrl, adminUrl };
}

function parseOnlyArg(argv) {
  const idx = argv.indexOf("--only");
  if (idx === -1 || !argv[idx + 1]) return null;
  const set = new Set();
  for (const part of argv[idx + 1].split(",")) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 8) set.add(n);
  }
  return set.size > 0 ? set : null;
}

function assertBuiltArtifacts() {
  for (const p of [API_MAIN_JS, WORKER_MAIN_JS, DB_CLI_JS, ADMIN_CLI_JS, DB_INDEX_JS, WR_INDEX_JS, RUN_QUEUE_JS]) {
    if (!existsSync(p)) {
      throw new Error(`Missing built artifact: ${path.relative(REPO_ROOT, p)} (run: pnpm build:packages && pnpm --filter @aidevteam/api build)`);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil(fn, timeoutMs, intervalMs = 100, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms${lastErr ? `: ${lastErr.message}` : ""}`);
}

const activeChildren = new Set();
const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function killProcessHard(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore already exited
  }
}

async function stopChildGracefully(child, timeoutMs = 4000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killProcessHard(child);
      resolve();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function spawnApiProcess({ port, dbUrl, mockWorkerEnabled = false, webhookEnabled = false, runnerTimeoutMs = 30000 }) {
  const logs = [];
  const child = spawn(process.execPath, [API_MAIN_JS], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_URL: dbUrl,
      PUBLIC_BASE_URL,
      GITHUB_OAUTH_CLIENT_ID: FAKE_OAUTH_CLIENT_ID,
      GITHUB_OAUTH_CLIENT_SECRET: FAKE_OAUTH_SECRET,
      MOCK_WORKER_ENABLED: mockWorkerEnabled ? "true" : "false",
      RUNNER_TIMEOUT_MS: String(runnerTimeoutMs),
      GITHUB_WEBHOOK_ENABLED: webhookEnabled ? "true" : "false",
      ...(webhookEnabled ? { GITHUB_WEBHOOK_SECRET: FAKE_WEBHOOK_SECRET } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChildren.add(child);
  child.stdout.on("data", (d) => logs.push(d.toString("utf8")));
  child.stderr.on("data", (d) => logs.push(d.toString("utf8")));
  child.once("exit", () => activeChildren.delete(child));
  return { child, logs, baseUrl: `http://127.0.0.1:${port}` };
}

function spawnWorkerProcess({ dbUrl, workerLabel, concurrency = 1, leaseMs = 1000, heartbeatMs = 300, runnerTimeoutMs = 30000 }) {
  const logs = [];
  const child = spawn(process.execPath, [WORKER_MAIN_JS], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      WORKER_LABEL: workerLabel,
      WORKER_CONCURRENCY: String(concurrency),
      WORKER_LEASE_MS: String(leaseMs),
      WORKER_HEARTBEAT_MS: String(heartbeatMs),
      RUNNER_TIMEOUT_MS: String(runnerTimeoutMs),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeChildren.add(child);
  child.stdout.on("data", (d) => logs.push(d.toString("utf8")));
  child.stderr.on("data", (d) => logs.push(d.toString("utf8")));
  child.once("exit", () => activeChildren.delete(child));
  return { child, logs };
}

async function waitForApiReady(proc, timeoutMs = 45000) {
  await pollUntil(async () => {
    if (proc.child.exitCode !== null) {
      throw new Error(`API exited prematurely (code=${proc.child.exitCode}): ${proc.logs.join("").slice(-800)}`);
    }
    const res = await fetch(`${proc.baseUrl}/health/ready`, { signal: AbortSignal.timeout(2000) });
    if (res.status !== 200) return false;
    const body = await res.json();
    return body.status === "ok";
  }, timeoutMs, 150, `API ready at ${proc.baseUrl}`);
}

async function apiJson(baseUrl, method, urlPath, token, body, extraHeaders = {}, timeoutMs = 15000) {
  const headers = {
    Origin: PUBLIC_BASE_URL,
    ...(token ? { Cookie: `${SESSION_COOKIE}=${token}` } : {}),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...extraHeaders,
  };
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response
  }
  return { status: res.status, headers: res.headers, body: json, rawText: text };
}

function runAdminCliAsync(dbUrl, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [ADMIN_CLI_JS, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    activeChildren.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.once("exit", (code) => {
      activeChildren.delete(child);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

function signGithubWebhook(rawBody, secret) {
  const hmac = createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${hmac}`;
}

async function main() {
  assertBuiltArtifacts();
  const onlySet = parseOnlyArg(process.argv.slice(2));
  const { dbName, dbUrl, adminUrl } = parseDatabaseConfig();

  const dbRequire = createRequire(path.join(REPO_ROOT, "packages/db/package.json"));
  const apiRequire = createRequire(path.join(REPO_ROOT, "apps/api/package.json"));
  const wrRequire = createRequire(path.join(REPO_ROOT, "packages/worker-runtime/package.json"));

  apiRequire("reflect-metadata");
  const { createPool, migrateUp, seed, grantRole, addToAllowlist } = dbRequire(DB_INDEX_JS);
  const { RunQueue } = apiRequire(RUN_QUEUE_JS);
  const { acquireLease, cleanupStale, listStaleLeases } = wrRequire(WR_INDEX_JS);

  const adminPool = createPool(adminUrl, { max: 2 });
  let testPool = null;
  const results = [];

  const terminateTestDbConns = async () => {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid)
         FROM pg_stat_activity
        WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName],
    );
  };

  try {
    // Prepare isolated *_test database
    await terminateTestDbConns();
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await adminPool.query(`CREATE DATABASE ${dbName}`);

    testPool = createPool(dbUrl, { max: 10 });
    await migrateUp(testPool);
    await seed(testPool, { NODE_ENV: "test" });

    // Create fake test users (GitHub IDs 900000001+)
    await addToAllowlist(testPool, 900000001, "resilience-admin");
    await testPool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES (900000001, 'test-user-01') ON CONFLICT DO NOTHING",
    );
    await grantRole(testPool, 900000001, "org-test-a", "org_admin");

    const orgRes = await testPool.query("SELECT id FROM orgs WHERE slug = 'org-test-a'");
    const orgId = orgRes.rows[0].id;
    const projRes = await testPool.query(
      "SELECT id FROM projects WHERE org_id = $1 AND slug = 'example-project'",
      [orgId],
    );
    const projectId = projRes.rows[0].id;

    // Create session token in memory only (never printed/logged)
    const sessionToken = randomBytes(32).toString("base64url");
    await testPool.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT id, $1, now() + interval '2 hours' FROM users WHERE github_user_id = 900000001`,
      [createHash("sha256").update(sessionToken).digest()],
    );

    // Create two mock workers for resilience scenarios
    const w1Res = await testPool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       VALUES ($1, 'res-worker-1', 'Resilience Worker 1', 'mock', '/tmp/res-worker-1', true)
       RETURNING id`,
      [orgId],
    );
    const worker1Id = w1Res.rows[0].id;

    const w2Res = await testPool.query(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       VALUES ($1, 'res-worker-2', 'Resilience Worker 2', 'mock', '/tmp/res-worker-2', true)
       RETURNING id`,
      [orgId],
    );
    const worker2Id = w2Res.rows[0].id;

    let nextTaskNum = 100;
    const createTodoTask = async (title) => {
      const num = ++nextTaskNum;
      const ins = await testPool.query(
        "INSERT INTO tasks (org_id, project_id, number, title, status) VALUES ($1, $2, $3, $4, 'BACKLOG') RETURNING id",
        [orgId, projectId, num, title],
      );
      const taskId = ins.rows[0].id;
      await testPool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [taskId]);
      return { id: taskId, number: num };
    };

    const runQueue = new RunQueue(testPool);
    const shouldRun = (n) => !onlySet || onlySet.has(n);

    const record = async (id, name, fn) => {
      if (!shouldRun(id)) return;
      const t0 = Date.now();
      try {
        const outcome = await fn();
        const elapsedMs = Date.now() - t0;
        const status = outcome.status ?? "PASS";
        results.push({ id, name, status, elapsedMs, evidence: outcome.evidence });
        log(`${status.padEnd(8)} S${id} (${elapsedMs}ms): ${name} — ${outcome.evidence}`);
      } catch (err) {
        const elapsedMs = Date.now() - t0;
        const msg = err instanceof Error ? err.message : String(err);
        results.push({ id, name, status: "FAIL", elapsedMs, evidence: msg });
        log(`FAIL     S${id} (${elapsedMs}ms): ${name} — ${msg}`);
      }
    };

    // -----------------------------------------------------------------------
    // Scenario 1: API crash (SIGKILL) while run is RUNNING -> restart recovers
    // -----------------------------------------------------------------------
    await record(1, "API SIGKILL during RUNNING run -> restart recovers to INTERRUPTED without duplicates", async () => {
      await testPool.query("DELETE FROM agent_runs");
      const task = await createTodoTask("Resilience S1 Task");

      const api1 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
      try {
        await waitForApiReady(api1);
        const disp = await apiJson(api1.baseUrl, "POST", `/projects/example-project/tasks/${task.number}/dispatch`, sessionToken, {
          workerSlug: "res-worker-1",
        });
        assert.equal(disp.status, 201, `expected 201 dispatch, got ${disp.status}: ${disp.rawText}`);
        const run1Id = disp.body.id;

        // Claim unleased run (mirrors in-process RunWorker.claim() leaving lease_expires_at = NULL)
        const claimed = await runQueue.claim();
        assert.ok(claimed && claimed.id === run1Id, "expected run to be claimed into RUNNING");

        const beforeKill = await apiJson(api1.baseUrl, "GET", `/runs/${run1Id}`, sessionToken);
        assert.equal(beforeKill.status, 200);
        assert.equal(beforeKill.body.status, "RUNNING");

        // Hard crash API process with SIGKILL
        killProcessHard(api1.child);
        await new Promise((r) => setTimeout(r, 200));
      } finally {
        killProcessHard(api1.child);
      }

      // Restart API with MOCK_WORKER_ENABLED=true -> onApplicationBootstrap runs recoverUnleasedRuns()
      const api2 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: true });
      try {
        await waitForApiReady(api2);

        const rowsRes = await testPool.query(
          "SELECT id, status, attempt, error_code, retry_of, retry_count FROM agent_runs WHERE task_id = $1 ORDER BY attempt ASC",
          [task.id],
        );
        assert.equal(rowsRes.rows.length, 2, `expected 2 runs (INTERRUPTED + queued retry), got ${rowsRes.rows.length}`);
        const [r1, r2] = rowsRes.rows;
        assert.equal(r1.status, "INTERRUPTED");
        assert.equal(r1.attempt, 1);
        assert.equal(r1.error_code, "interrupted");
        assert.equal(r2.status, "QUEUED");
        assert.equal(r2.attempt, 2);
        assert.equal(r2.retry_of, r1.id);
        assert.equal(r2.retry_count, 1);

        const stuckRes = await testPool.query(
          "SELECT count(*)::int AS cnt FROM agent_runs WHERE task_id = $1 AND status = 'RUNNING'",
          [task.id],
        );
        assert.equal(stuckRes.rows[0].cnt, 0, "no run should remain stuck in RUNNING");

        const apiGet = await apiJson(api2.baseUrl, "GET", `/runs/${r1.id}`, sessionToken);
        assert.equal(apiGet.status, 200);
        assert.equal(apiGet.body.status, "INTERRUPTED");

        return {
          evidence: `SIGKILL pid=${api1.child.pid}; after restart: run1=${r1.status}(interrupted), retry=${r2.status}(attempt=2), stuck_running=0`,
        };
      } finally {
        await stopChildGracefully(api2.child);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 2: Two API instances sharing DB dispatch same task concurrently
    // -----------------------------------------------------------------------
    await record(2, "Two API instances sharing DB dispatch same task concurrently -> exactly 1 run", async () => {
      await testPool.query("DELETE FROM agent_runs");
      const taskA = await createTodoTask("Resilience S2 Task SameWorker");
      const taskB = await createTodoTask("Resilience S2 Task IdempotencyKey");

      const api1 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
      const api2 = spawnApiProcess({ port: 3932, dbUrl, mockWorkerEnabled: false });
      try {
        await Promise.all([waitForApiReady(api1), waitForApiReady(api2)]);

        // 2a: Concurrent dispatch without Idempotency-Key targeting same task & same worker
        const [r1, r2] = await Promise.all([
          apiJson(api1.baseUrl, "POST", `/projects/example-project/tasks/${taskA.number}/dispatch`, sessionToken, {
            workerSlug: "res-worker-1",
          }),
          apiJson(api2.baseUrl, "POST", `/projects/example-project/tasks/${taskA.number}/dispatch`, sessionToken, {
            workerSlug: "res-worker-1",
          }),
        ]);
        const statuses2a = [r1.status, r2.status].sort((a, b) => a - b);
        assert.deepEqual(statuses2a, [201, 409], `expected [201, 409], got ${JSON.stringify(statuses2a)}`);
        const conflictResp = r1.status === 409 ? r1 : r2;
        assert.equal(conflictResp.body.message, "worker_busy");

        const countA = await testPool.query(
          "SELECT count(*)::int AS cnt FROM agent_runs WHERE task_id = $1",
          [taskA.id],
        );
        assert.equal(countA.rows[0].cnt, 1, "expected exactly 1 run for taskA");

        // 2b: Concurrent dispatch with identical Idempotency-Key across both API instances (10 requests)
        const idemKey = ["res", "s2", Date.now().toString(36)].join("-");
        const batch = await Promise.all(
          Array.from({ length: 10 }, (_, idx) => {
            const target = idx % 2 === 0 ? api1.baseUrl : api2.baseUrl;
            return apiJson(
              target,
              "POST",
              `/projects/example-project/tasks/${taskB.number}/dispatch`,
              sessionToken,
              { workerSlug: "res-worker-2" },
              { "Idempotency-Key": idemKey },
            );
          }),
        );
        for (const resp of batch) {
          assert.ok(resp.status === 200 || resp.status === 201, `unexpected status ${resp.status}: ${resp.rawText}`);
        }
        const uniqueIds = new Set(batch.map((b) => b.body.id));
        assert.equal(uniqueIds.size, 1, "all 10 idempotent dispatches across 2 instances must return same run id");

        const countB = await testPool.query(
          "SELECT count(*)::int AS cnt FROM agent_runs WHERE task_id = $1",
          [taskB.id],
        );
        assert.equal(countB.rows[0].cnt, 1, "expected exactly 1 run for taskB");

        const auditB = await testPool.query(
          "SELECT count(*)::int AS cnt FROM audit_events WHERE action = 'run.dispatched' AND target_id = $1",
          [batch[0].body.id],
        );
        assert.equal(auditB.rows[0].cnt, 1, "expected exactly 1 run.dispatched audit");

        return {
          evidence: `no-key same-worker=(201+409 worker_busy, agent_runs=1); idempotency-key 10x across 2 ports=(unique_run_ids=1, agent_runs=1, audit=1)`,
        };
      } finally {
        await Promise.all([stopChildGracefully(api1.child), stopChildGracefully(api2.child)]);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 3: Retry across restart + circuit breaker / dead letter preservation
    // -----------------------------------------------------------------------
    await record(3, "Retry survives API SIGKILL/restart with 30s backoff (runs once); breaker & DLQ preserved", async () => {
      await testPool.query("DELETE FROM agent_runs");
      const task = await createTodoTask("Resilience S3 Retry Task");

      // 3a: Schedule retry via timeout failure while API1 is running, SIGKILL before retry window, restart API2
      const api1 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
      let run1Id;
      let retryRunId;
      let backoffMs;
      try {
        await waitForApiReady(api1);
        const disp = await apiJson(api1.baseUrl, "POST", `/projects/example-project/tasks/${task.number}/dispatch`, sessionToken, {
          workerSlug: "res-worker-1",
        });
        assert.equal(disp.status, 201);
        run1Id = disp.body.id;

        const claim1 = await runQueue.claim();
        assert.equal(claim1.id, run1Id);
        const comp1 = await runQueue.complete(run1Id, claim1.claimToken, {
          status: "FAILED",
          errorCode: "timeout",
          summary: "Simulated timeout before crash",
        });
        assert.equal(comp1.applied, true);

        const retryRowRes = await testPool.query(
          "SELECT id, status, attempt, retry_count, available_at, queued_at FROM agent_runs WHERE retry_of = $1",
          [run1Id],
        );
        assert.equal(retryRowRes.rows.length, 1);
        const retryRow = retryRowRes.rows[0];
        retryRunId = retryRow.id;
        assert.equal(retryRow.status, "QUEUED");
        assert.equal(retryRow.attempt, 2);
        assert.equal(retryRow.retry_count, 1);
        backoffMs = retryRow.available_at.getTime() - retryRow.queued_at.getTime();
        assert.ok(backoffMs >= 25_000 && backoffMs <= 35_000, `expected ~30000ms backoff, got ${backoffMs}ms`);

        // Kill API before available_at
        killProcessHard(api1.child);
        await sleep(200);
      } finally {
        killProcessHard(api1.child);
      }

      // Restart API with MOCK_WORKER_ENABLED=true and verify retry doesn't fire early, then fires once after 30s
      const api2 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: true });
      try {
        await waitForApiReady(api2);

        // Immediately after restart, retry must still be QUEUED (backoff hasn't elapsed)
        const earlyCheck = await apiJson(api2.baseUrl, "GET", `/runs/${retryRunId}`, sessionToken);
        assert.equal(earlyCheck.status, 200);
        assert.equal(earlyCheck.body.status, "QUEUED", "retry must not execute before available_at");

        // Wait for real 30s backoff + RunWorker 1s poll
        await pollUntil(async () => {
          const check = await apiJson(api2.baseUrl, "GET", `/runs/${retryRunId}`, sessionToken);
          return check.status === 200 && check.body.status === "SUCCEEDED";
        }, 42_000, 500, "retry run completion after 30s backoff");

        const totalRetriesForRun1 = await testPool.query(
          "SELECT count(*)::int AS cnt FROM agent_runs WHERE retry_of = $1",
          [run1Id],
        );
        assert.equal(totalRetriesForRun1.rows[0].cnt, 1, "retry must occur exactly once");

        // 3b: Circuit breaker (5 consecutive retryable errors -> circuit_open DLQ) preserved across restart
        await testPool.query("DELETE FROM agent_runs WHERE worker_id = $1", [worker2Id]);
        const taskBreaker = await createTodoTask("Resilience S3 Breaker Task");
        const breakerRunIds = [];
        for (let i = 1; i <= 5; i++) {
          const ins = await testPool.query(
            `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
             VALUES ($1, $2, $3, 'QUEUED', $4, 0) RETURNING id`,
            [orgId, taskBreaker.id, worker2Id, i],
          );
          const rid = ins.rows[0].id;
          breakerRunIds.push(rid);
          await testPool.query("UPDATE agent_runs SET status = 'RUNNING' WHERE id = $1", [rid]);
          if (i < 5) {
            await testPool.query(
              `UPDATE agent_runs
                  SET status = 'FAILED', error_code = 'timeout', finished_at = now() - ($2 || ' minutes')::interval
                WHERE id = $1`,
              [rid, 5 - i],
            );
          }
        }
        // Complete the 5th run through RunQueue.complete with a fresh claim_token
        const tokenRes = await testPool.query(
          "UPDATE agent_runs SET claim_token = gen_random_uuid() WHERE id = $1 RETURNING claim_token",
          [breakerRunIds[4]],
        );
        await runQueue.complete(breakerRunIds[4], tokenRes.rows[0].claim_token, {
          status: "FAILED",
          errorCode: "timeout",
          summary: "5th failure opens breaker",
        });

        // Restart API2 -> verify circuit_open dead letter is preserved and no retry spawned
        killProcessHard(api2.child);
        await sleep(200);
        const api3 = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
        try {
          await waitForApiReady(api3);
          const dlqResp = await apiJson(api3.baseUrl, "GET", `/runs/${breakerRunIds[4]}`, sessionToken);
          assert.equal(dlqResp.status, 200);
          assert.equal(dlqResp.body.deadLetterReason, "circuit_open");
          assert.ok(dlqResp.body.deadLetteredAt, "deadLetteredAt must be preserved after restart");

          const retriesOnDlq = await testPool.query(
            "SELECT count(*)::int AS cnt FROM agent_runs WHERE retry_of = $1",
            [breakerRunIds[4]],
          );
          assert.equal(retriesOnDlq.rows[0].cnt, 0, "open breaker must not schedule retry");
        } finally {
          await stopChildGracefully(api3.child);
        }

        return {
          evidence: `backoff=${backoffMs}ms; retry_of_count=1; executed=SUCCEEDED after restart; circuit_open DLQ preserved`,
        };
      } finally {
        await stopChildGracefully(api2.child);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 4: Cancel racing completion (CLAUDE.md 6.2-5)
    // -----------------------------------------------------------------------
    await record(4, "Cancel racing completion across 20 rounds -> strict state machine, no overwrite", async () => {
      await testPool.query("DELETE FROM agent_runs");
      const task = await createTodoTask("Resilience S4 Race Task");

      const api = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
      try {
        await waitForApiReady(api);
        let cancelWins = 0;
        let completeWins = 0;

        for (let i = 0; i < 20; i++) {
          const disp = await apiJson(api.baseUrl, "POST", `/projects/example-project/tasks/${task.number}/dispatch`, sessionToken, {
            workerSlug: "res-worker-1",
          });
          assert.equal(disp.status, 201);
          const runId = disp.body.id;

          const claimed = await runQueue.claim();
          assert.equal(claimed.id, runId);

          const completeCall = async () => {
            if (i >= 10) {
              await sleep(10 + (i % 3) * 10);
            }
            return runQueue.complete(runId, claimed.claimToken, {
              status: "SUCCEEDED",
              summary: `Race round ${i}`,
            });
          };

          const [cancelRes, completeRes] = await Promise.all([
            apiJson(api.baseUrl, "POST", `/runs/${runId}/cancel`, sessionToken),
            completeCall(),
          ]);

          const rowRes = await testPool.query("SELECT status FROM agent_runs WHERE id = $1", [runId]);
          const finalStatus = rowRes.rows[0].status;

          if (cancelRes.status === 200) {
            cancelWins++;
            assert.equal(completeRes.applied, false, "complete must not apply after cancel won");
            assert.equal(finalStatus, "CANCELLED");
          } else {
            assert.equal(cancelRes.status, 409, `expected 409 when complete won, got ${cancelRes.status}`);
            assert.equal(cancelRes.body.message, "run_not_cancellable");
            assert.equal(completeRes.applied, true);
            assert.equal(finalStatus, "SUCCEEDED");
            completeWins++;
          }

          // Exactly 1 terminal audit (either run.cancelled or run.finished, never both)
          const audits = await testPool.query(
            "SELECT action FROM audit_events WHERE target_id = $1 AND action IN ('run.cancelled', 'run.finished')",
            [runId],
          );
          assert.equal(audits.rows.length, 1, `expected 1 terminal audit for ${runId}, got ${audits.rows.length}`);
        }

        return {
          evidence: `20 concurrent race rounds: cancel_won=${cancelWins}, complete_won=${completeWins}, mutual_exclusion=20/20, single_audit=20/20`,
        };
      } finally {
        await stopChildGracefully(api.child);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 5: Concurrent release train open & hotfix advance CLI
    // -----------------------------------------------------------------------
    await record(5, "Concurrent CLI release train open (4x) & hotfix advance (2x) -> 1 train, no invalid jump", async () => {
      await testPool.query("DELETE FROM release_trains WHERE project_id = $1", [projectId]);

      // 5a: 4 parallel `admin-cli.js release train open`
      const trainRuns = await Promise.all(
        Array.from({ length: 4 }, () =>
          runAdminCliAsync(dbUrl, ["release", "train", "open", "org-test-a", "example-project", "900000001"]),
        ),
      );
      for (const tr of trainRuns) {
        assert.equal(tr.code, 0, `release train open failed: stdout=${tr.stdout} stderr=${tr.stderr}`);
      }
      const openedCount = trainRuns.filter((r) => r.stdout.startsWith("opened ")).length;
      const existsCount = trainRuns.filter((r) => r.stdout.startsWith("exists ")).length;
      assert.equal(openedCount, 1, `expected 1 opened, got ${openedCount} (${JSON.stringify(trainRuns)})`);
      assert.equal(existsCount, 3, `expected 3 exists, got ${existsCount}`);

      const dbTrainCount = await testPool.query(
        "SELECT count(*)::int AS cnt FROM release_trains WHERE project_id = $1",
        [projectId],
      );
      assert.equal(dbTrainCount.rows[0].cnt, 1, "exactly 1 release_train row must exist");

      // 5b: Concurrent `hotfix advance` targeting same state HOTFIX_BRANCH
      const tmpDir = makeTempDir("res-s5-");
      const justFile = path.join(tmpDir, "just.txt");
      const branchFile = path.join(tmpDir, "branch.json");
      const testsFile = path.join(tmpDir, "tests.json");
      writeFileSync(justFile, "Resilience S5 SEV1 simulated emergency justification.", "utf8");
      const inc1 = "INC-20261208-001";
      const inc2 = "INC-20261208-002";
      writeFileSync(branchFile, JSON.stringify({ branch_name: `hotfix/${inc1}-resilience` }), "utf8");
      writeFileSync(testsFile, JSON.stringify({ ci_run_id: "900099001", ci_conclusion: "success" }), "utf8");

      const open1 = await runAdminCliAsync(dbUrl, [
        "release", "hotfix", "open", "org-test-a", "example-project", inc1, "SEV1", justFile, "900000001",
      ]);
      assert.equal(open1.code, 0, `hotfix open failed: ${open1.stdout} ${open1.stderr}`);

      const [advA, advB] = await Promise.all([
        runAdminCliAsync(dbUrl, [
          "release", "hotfix", "advance", "org-test-a", "example-project", inc1, "HOTFIX_BRANCH", branchFile, "900000001",
        ]),
        runAdminCliAsync(dbUrl, [
          "release", "hotfix", "advance", "org-test-a", "example-project", inc1, "HOTFIX_BRANCH", branchFile, "900000001",
        ]),
      ]);
      const advCodes = [advA.code, advB.code].sort((a, b) => a - b);
      assert.deepEqual(advCodes, [0, 1], `expected [0, 1] for concurrent same-state advance, got ${JSON.stringify(advCodes)}`);

      const hf1Row = await testPool.query(
        "SELECT id, state FROM hotfixes WHERE project_id = $1 AND incident_id = $2",
        [projectId, inc1],
      );
      assert.equal(hf1Row.rows[0].state, "HOTFIX_BRANCH");
      const ev1 = await testPool.query(
        "SELECT from_state, to_state FROM hotfix_events WHERE hotfix_id = $1 ORDER BY created_at ASC, id ASC",
        [hf1Row.rows[0].id],
      );
      assert.deepEqual(
        ev1.rows.map((r) => [r.from_state, r.to_state]),
        [[null, "INCIDENT_CONFIRMED"], ["INCIDENT_CONFIRMED", "HOTFIX_BRANCH"]],
      );

      // 5c: Competing advance (HOTFIX_BRANCH vs TARGETED_TESTS from INCIDENT_CONFIRMED) -> no skipped state
      const branchFile2 = path.join(tmpDir, "branch2.json");
      writeFileSync(branchFile2, JSON.stringify({ branch_name: `hotfix/${inc2}-resilience` }), "utf8");
      const open2 = await runAdminCliAsync(dbUrl, [
        "release", "hotfix", "open", "org-test-a", "example-project", inc2, "SEV1", justFile, "900000001",
      ]);
      assert.equal(open2.code, 0);

      const [stepBranch, stepTests] = await Promise.all([
        runAdminCliAsync(dbUrl, [
          "release", "hotfix", "advance", "org-test-a", "example-project", inc2, "HOTFIX_BRANCH", branchFile2, "900000001",
        ]),
        runAdminCliAsync(dbUrl, [
          "release", "hotfix", "advance", "org-test-a", "example-project", inc2, "TARGETED_TESTS", testsFile, "900000001",
        ]),
      ]);
      assert.equal(stepBranch.code, 0, "HOTFIX_BRANCH must succeed");
      const hf2Row = await testPool.query(
        "SELECT id, state FROM hotfixes WHERE project_id = $1 AND incident_id = $2",
        [projectId, inc2],
      );
      const ev2 = await testPool.query(
        "SELECT from_state, to_state FROM hotfix_events WHERE hotfix_id = $1 ORDER BY created_at ASC, id ASC",
        [hf2Row.rows[0].id],
      );
      const transitions2 = ev2.rows.map((r) => `${r.from_state ?? "NULL"}->${r.to_state}`);
      // Either TARGETED_TESTS ran first (refused, transitions = [NULL->INCIDENT_CONFIRMED, INCIDENT_CONFIRMED->HOTFIX_BRANCH])
      // or HOTFIX_BRANCH committed first and TARGETED_TESTS ran strictly after (transitions = [..., HOTFIX_BRANCH->TARGETED_TESTS]).
      assert.equal(transitions2[0], "NULL->INCIDENT_CONFIRMED");
      assert.equal(transitions2[1], "INCIDENT_CONFIRMED->HOTFIX_BRANCH");
      if (stepTests.code === 0) {
        assert.equal(transitions2[2], "HOTFIX_BRANCH->TARGETED_TESTS");
      } else {
        assert.equal(transitions2.length, 2);
      }

      return {
        evidence: `train_open 4x=(1 opened, 3 exists, db_rows=1); hotfix_same_advance=(exit 0+1, events=2); competing=(no skipped state: ${transitions2.join(",")})`,
      };
    });

    // -----------------------------------------------------------------------
    // Scenario 6: Duplicate & concurrent GitHub webhooks
    // -----------------------------------------------------------------------
    await record(6, "Concurrent & duplicate GitHub webhooks (same delivery ID & replay body) -> processed once", async () => {
      await testPool.query("DELETE FROM github_webhook_deliveries");
      await testPool.query("DELETE FROM rate_limit_hits");

      const api = spawnApiProcess({ port: 3931, dbUrl, webhookEnabled: true });
      try {
        await waitForApiReady(api);
        const deliveryId = randomUUID();
        const payload = JSON.stringify({
          action: "opened",
          installation: { id: 900001 },
          repository: { full_name: "example-org/example-repo" },
        });
        const sig = signGithubWebhook(Buffer.from(payload, "utf8"), FAKE_WEBHOOK_SECRET);

        const postWebhook = (delivId, raw) =>
          fetch(`${api.baseUrl}/webhooks/github`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-GitHub-Event": "pull_request",
              "X-GitHub-Delivery": delivId,
              "X-Hub-Signature-256": signGithubWebhook(Buffer.from(raw, "utf8"), FAKE_WEBHOOK_SECRET),
            },
            body: raw,
            signal: AbortSignal.timeout(10_000),
          }).then(async (r) => ({ status: r.status, body: await r.json() }));

        // 10 concurrent identical deliveries + 1 sequential replay
        const concurrent = await Promise.all(
          Array.from({ length: 10 }, () => postWebhook(deliveryId, payload)),
        );
        const replay = await postWebhook(deliveryId, payload);
        const all = [...concurrent, replay];

        const accepted = all.filter((r) => r.status === 202 && r.body?.status === "accepted");
        const duplicates = all.filter((r) => r.status === 200 && r.body?.status === "duplicate");
        assert.equal(accepted.length, 1, `expected 1 accepted (202), got ${accepted.length}`);
        assert.equal(duplicates.length, 10, `expected 10 duplicate (200), got ${duplicates.length}`);

        const dbCount1 = await testPool.query(
          "SELECT count(*)::int AS cnt FROM github_webhook_deliveries WHERE delivery_id = $1",
          [deliveryId],
        );
        assert.equal(dbCount1.rows[0].cnt, 1);

        // Replay attack check: same body with a different delivery ID -> duplicate + audit
        const replayDeliveryId = randomUUID();
        const replayBodyResp = await postWebhook(replayDeliveryId, payload);
        assert.equal(replayBodyResp.status, 200);
        assert.equal(replayBodyResp.body.status, "duplicate");
        assert.ok(sig.startsWith("sha256="));

        const totalRows = await testPool.query("SELECT count(*)::int AS cnt FROM github_webhook_deliveries");
        assert.equal(totalRows.rows[0].cnt, 1);
        const replayAudit = await testPool.query(
          "SELECT count(*)::int AS cnt FROM audit_events WHERE action = 'github.webhook_replay_suspected'",
        );
        assert.equal(replayAudit.rows[0].cnt, 1);

        return {
          evidence: `10 concurrent + 1 replay same delivery_id => 1x202(accepted), 10x200(duplicate), db_rows=1; different-id same-body => 200(duplicate)+audit`,
        };
      } finally {
        await stopChildGracefully(api.child);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 7: Temporary DB disconnect + pool saturation -> 503 + recovery
    // -----------------------------------------------------------------------
    await record(7, "pg_terminate_backend on test DB & pool exhaustion -> API stays alive, /health/ready fails & recovers, 503 on pool timeout", async () => {
      await testPool.query("DELETE FROM agent_runs");
      const task = await createTodoTask("Resilience S7 DB Loss Task");

      const api = spawnApiProcess({ port: 3931, dbUrl, mockWorkerEnabled: false });
      try {
        await waitForApiReady(api);

        // 7a: Light concurrent load while terminating backend connections of ONLY our *_test DB
        let loadRunning = true;
        let okCount = 0;
        let controlled5xx = 0;
        let unexpectedErrors = 0;

        const loadLoop = async () => {
          while (loadRunning) {
            try {
              const r = await apiJson(api.baseUrl, "GET", "/projects", sessionToken, undefined, {}, 4000);
              if (r.status === 200) {
                okCount++;
              } else if (r.status >= 500 && r.status < 600) {
                controlled5xx++;
                assert.ok(
                  r.body && typeof r.body.statusCode === "number" && !r.rawText.includes("postgres://") && !r.rawText.includes("55432"),
                  `5xx response leaked internal details: ${r.rawText}`,
                );
              } else {
                unexpectedErrors++;
              }
            } catch {
              unexpectedErrors++;
            }
            await sleep(20);
          }
        };

        const workers = Array.from({ length: 6 }, () => loadLoop());
        await sleep(200);
        // Terminate DB backends for our isolated test DB 3 times
        let terminatedTotal = 0;
        for (let i = 0; i < 3; i++) {
          const termRes = await adminPool.query(
            `SELECT count(*)::int AS cnt FROM (
               SELECT pg_terminate_backend(pid)
                 FROM pg_stat_activity
                WHERE datname = $1 AND pid <> pg_backend_pid()
             ) s`,
            [dbName],
          );
          terminatedTotal += termRes.rows[0].cnt;
          await sleep(150);
        }
        loadRunning = false;
        await Promise.all(workers);

        assert.equal(api.child.exitCode, null, "API process must NOT crash on pg_terminate_backend");
        assert.equal(unexpectedErrors, 0, `expected 0 unhandled/network errors, got ${unexpectedErrors}`);
        assert.ok(okCount > 0, "expected successful responses before/after terminate");

        // Reconnect testPool after terminate (pool's idle listener discards broken sockets)
        const postTermReady = await apiJson(api.baseUrl, "GET", "/health/ready", null);
        assert.equal(postTermReady.status, 200);
        assert.equal(postTermReady.body.status, "ok");

        // 7b: Saturate pg.Pool (max=10, connectionTimeoutMillis=5000) via external advisory lock on org runs
        const blockerPool = createPool(dbUrl, { max: 1 });
        const blockerClient = await blockerPool.connect();
        let readyDuringOutage = null;
        let dispatchStatuses = [];
        try {
          await blockerClient.query("BEGIN");
          await blockerClient.query("SELECT pg_advisory_xact_lock(hashtext('runs:' || $1::text))", [orgId]);

          // Send 12 concurrent dispatches: 10 saturate pg.Pool waiting on advisory lock; 2+ time out at 5000ms -> 503
          const dispatchPromises = Array.from({ length: 12 }, () =>
            apiJson(
              api.baseUrl,
              "POST",
              `/projects/example-project/tasks/${task.number}/dispatch`,
              sessionToken,
              { workerSlug: "res-worker-1" },
              {},
              12_000,
            ),
          );

          // Wait 600ms so all 10 pool connections are held, then probe /health/ready (2000ms internal timeout)
          await sleep(600);
          readyDuringOutage = await apiJson(api.baseUrl, "GET", "/health/ready", null, undefined, {}, 5000);
          assert.equal(readyDuringOutage.status, 503, `expected /health/ready=503 when pool saturated, got ${readyDuringOutage.status}`);
          assert.equal(readyDuringOutage.body.status, "unavailable");

          // Wait past 5000ms pool connectionTimeoutMillis before releasing the lock
          await sleep(5000);
          await blockerClient.query("ROLLBACK");

          const responses = await Promise.all(dispatchPromises);
          dispatchStatuses = responses.map((r) => ({
            status: r.status,
            retryAfter: r.headers.get("retry-after"),
            message: r.body?.message,
          }));
        } finally {
          await blockerClient.query("ROLLBACK").catch(() => undefined);
          blockerClient.release();
          await blockerPool.end();
        }

        const count503 = dispatchStatuses.filter((d) => d.status === 503);
        assert.ok(count503.length >= 2, `expected >=2 HTTP 503 on pool timeout, got ${JSON.stringify(dispatchStatuses)}`);
        for (const r503 of count503) {
          assert.equal(r503.retryAfter, "5");
          assert.equal(r503.message, "service_unavailable");
        }

        // Verify /health/ready auto-recovers to 200 ok
        const recovered = await apiJson(api.baseUrl, "GET", "/health/ready", null);
        assert.equal(recovered.status, 200);
        assert.equal(recovered.body.status, "ok");

        // Ensure API logs contain no raw DB connection string
        const combinedLogs = api.logs.join("");
        assert.ok(!combinedLogs.includes("postgres://"), "API logs must not expose DATABASE_URL");

        return {
          evidence: `pg_terminate_backend=${terminatedTotal} conns (API stayed up, ok=${okCount}, controlled_5xx=${controlled5xx}); pool_saturation=(/health/ready 503->200, ${count503.length}x503 Retry-After:5)`,
        };
      } finally {
        await stopChildGracefully(api.child);
      }
    });

    // -----------------------------------------------------------------------
    // Scenario 8: Worker-runtime restart (lease + worktree cleanup vs child PGID)
    // -----------------------------------------------------------------------
    await record(8, "Worker-runtime restart: worker-main.js lease + worktree_leases recovery (child PGID NOT RUN)", async () => {
      await testPool.query("DELETE FROM worktree_leases");
      await testPool.query("DELETE FROM agent_runs");
      await testPool.query("DELETE FROM worker_instances");

      const task = await createTodoTask("Resilience S8 Worker Task");
      const wtDir = makeTempDir("res-s8-wt-");
      const fakeRepo = path.join(wtDir, "repo");
      const worktreeRoot = path.join(wtDir, "worktrees");
      const stalePath = path.join(worktreeRoot, "wt-run-s8");
      const { mkdirSync } = await import("node:fs");
      mkdirSync(fakeRepo, { recursive: true });
      mkdirSync(stalePath, { recursive: true });

      // Start worker-main.js with short lease (800ms) and heartbeat (300ms)
      const w1 = spawnWorkerProcess({ dbUrl, workerLabel: "res-s8-w1", leaseMs: 800, heartbeatMs: 300 });
      let runId;
      let leaseId;
      try {
        await pollUntil(async () => {
          if (w1.child.exitCode !== null) {
            throw new Error(`worker-main 1 exited prematurely (code=${w1.child.exitCode}): ${w1.logs.join("").slice(-800)}`);
          }
          const r = await testPool.query("SELECT id FROM worker_instances WHERE label = 'res-s8-w1' AND stopped_at IS NULL");
          return r.rows.length === 1;
        }, 25_000, 150, "worker-main 1 registration");

        // Insert a QUEUED run, claim it with a lease for a simulated dead worker instance, attach a worktree_lease
        const deadInstId = await runQueue.registerInstance("res-s8-dead-inst", 1);
        const insRun = await testPool.query(
          `INSERT INTO agent_runs (org_id, task_id, worker_id, status, attempt, retry_count)
           VALUES ($1, $2, $3, 'QUEUED', 1, 0) RETURNING id`,
          [orgId, task.id, worker1Id],
        );
        runId = insRun.rows[0].id;
        const claim = await runQueue.claim(deadInstId, 800);
        assert.equal(claim.id, runId);

        const lease = await acquireLease(testPool, {
          orgId,
          workerId: worker1Id,
          runId,
          repoKey: "res-s8-repo",
          path: stalePath,
          branch: "ai/t108-s8-resilience",
        });
        leaseId = lease.id;

        // SIGKILL worker-main 1, wait past lease expiration, restart worker-main 2
        killProcessHard(w1.child);
        await sleep(1000);
      } finally {
        killProcessHard(w1.child);
      }

      const w2 = spawnWorkerProcess({ dbUrl, workerLabel: "res-s8-w2", leaseMs: 800, heartbeatMs: 300 });
      try {
        // Wait for w2's reaper loop to transition run -> INTERRUPTED (lease_expired)
        await pollUntil(async () => {
          if (w2.child.exitCode !== null) {
            throw new Error(`worker-main 2 exited prematurely (code=${w2.child.exitCode}): ${w2.logs.join("").slice(-800)}`);
          }
          const r = await testPool.query("SELECT status, error_code FROM agent_runs WHERE id = $1", [runId]);
          return r.rows[0]?.status === "INTERRUPTED";
        }, 25_000, 150, "restarted worker-main reapExpiredRuns");

        const runAfter = await testPool.query("SELECT status, error_code FROM agent_runs WHERE id = $1", [runId]);
        assert.equal(runAfter.rows[0].error_code, "lease_expired");

        const staleBefore = await listStaleLeases(testPool);
        assert.ok(staleBefore.some((l) => l.id === leaseId), "terminated run lease must appear in listStaleLeases");

        const removedPaths = [];
        const cleanupMgr = {
          remove: async (opts) => {
            removedPaths.push(opts.path);
            rmSync(opts.path, { recursive: true, force: true });
          },
        };
        const cleanupReport = await cleanupStale(testPool, cleanupMgr, { repoPath: fakeRepo, worktreeRoot });
        assert.equal(cleanupReport.cleaned, 1);
        assert.equal(cleanupReport.failed, 0);
        assert.equal(existsSync(stalePath), false, "stale worktree directory must be removed");

        const staleAfter = await listStaleLeases(testPool);
        assert.equal(staleAfter.length, 0);

        return {
          status: "PARTIAL",
          evidence: `worker-main restart + lease reap -> INTERRUPTED(lease_expired) + worktree_lease cleaned=1 PASS; OS child-process/PGID orphan cleanup NOT RUN (AGY_REAL_EXECUTION_ALLOWED=false, no worker child process spawned in Release 0.1, host=win32)`,
        };
      } finally {
        await stopChildGracefully(w2.child);
      }
    });

    log("\n=== RESILIENCE SUMMARY ===");
    log(JSON.stringify({ database: dbName, platform: process.platform, node: process.version, results }, null, 2));

    const failed = results.filter((r) => r.status === "FAIL");
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    for (const child of Array.from(activeChildren)) {
      killProcessHard(child);
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop(), { recursive: true, force: true });
    }
    if (testPool) {
      await testPool.end().catch(() => undefined);
    }
    await terminateTestDbConns().catch(() => undefined);
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName}`).catch(() => undefined);
    await adminPool.end().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error("Resilience runner failed:", err);
  process.exit(1);
});

// Unused import guard for spawnSync kept cleanly absent if not needed
void spawnSync;
