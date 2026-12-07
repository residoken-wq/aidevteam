#!/usr/bin/env node
/**
 * Local-only HTTP load tester for AI Dev Team Control Center API (P7-08).
 * Uses built-in Node fetch() and performance.now() with no external load-test dependencies.
 * Session tokens stay strictly in memory and are never logged or saved to disk.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertLocalBaseUrl,
  assertTestDatabaseUrl,
  computeLatencyStats,
  loadDbModule,
  loadNearestRankPercentile,
  parseConcurrencyList,
  parseNonNegativeInt,
  parsePositiveInt,
} from "./lib.mjs";

const SESSION_COOKIE_NAME = "__Host-cc_session";

export const DEFAULT_ENDPOINTS = [
  { id: "dashboard", path: "/dashboard" },
  { id: "portfolio-7d", path: "/portfolio?window=7d" },
  { id: "portfolio-30d", path: "/portfolio?window=30d" },
  { id: "metrics-runs-24h", path: "/metrics/runs?window=24h" },
  { id: "metrics-runs-7d", path: "/metrics/runs?window=7d" },
  { id: "usage", path: "/usage" },
  { id: "stats-projects", path: "/stats/projects" },
  { id: "approvals", path: "/approvals" },
  { id: "approvals-queues", path: "/approvals/queues" },
  { id: "agents-monitor", path: "/agents/monitor" },
  { id: "tasks-search", path: "/tasks/search?q=task&limit=50" },
];

export function parseRunArgs(argv) {
  let baseUrl = "http://127.0.0.1:3001";
  let databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "";
  let orgSlug = "loadtest-org-1";
  let githubUserId = 900000101;
  let requests = 200;
  let warmup = 20;
  let concurrencyLevels = [1, 10, 50];
  let outDir = null;
  let endpointFilter = null;
  let timeoutMs = 30_000;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    } else if (arg === "--help" || arg === "-h") {
      return { help: true };
    } else if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i];
    } else if (arg === "--database-url" && argv[i + 1]) {
      databaseUrl = argv[++i];
    } else if (arg === "--org" && argv[i + 1]) {
      orgSlug = argv[++i];
    } else if (arg === "--github-user-id" && argv[i + 1]) {
      githubUserId = parsePositiveInt(argv[++i], "--github-user-id");
    } else if ((arg === "--requests" || arg === "-n") && argv[i + 1]) {
      requests = parsePositiveInt(argv[++i], "--requests");
    } else if (arg === "--warmup" && argv[i + 1]) {
      warmup = parseNonNegativeInt(argv[++i], "--warmup");
    } else if (arg === "--concurrency" && argv[i + 1]) {
      concurrencyLevels = parseConcurrencyList(argv[++i]);
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = argv[++i];
    } else if (arg === "--endpoints" && argv[i + 1]) {
      endpointFilter = new Set(
        argv[++i]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      timeoutMs = parsePositiveInt(argv[++i], "--timeout-ms");
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  return {
    help: false,
    baseUrl,
    databaseUrl,
    orgSlug,
    githubUserId,
    requests,
    warmup,
    concurrencyLevels,
    outDir,
    endpointFilter,
    timeoutMs,
  };
}

async function createEphemeralSession(pool, orgSlug, githubUserId) {
  const orgRes = await pool.query(`SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL`, [orgSlug]);
  if (!orgRes.rows[0]) {
    throw new Error(`Org '${orgSlug}' not found in test database. Run scripts/loadtest/seed-volume.mjs first.`);
  }
  const orgId = orgRes.rows[0].id;

  const userRes = await pool.query(
    `SELECT id FROM users WHERE github_user_id = $1 AND disabled_at IS NULL`,
    [githubUserId],
  );
  if (!userRes.rows[0]) {
    throw new Error(`User github_user_id=${githubUserId} not found in test database.`);
  }
  const userId = userRes.rows[0].id;

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest();

  const sessRes = await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     VALUES ($1, $2, now() + interval '2 hours', $3)
     RETURNING id`,
    [userId, tokenHash, orgId],
  );

  return {
    sessionId: sessRes.rows[0].id,
    orgId,
    cookieHeader: `${SESSION_COOKIE_NAME}=${rawToken}`,
  };
}

async function revokeSession(pool, sessionId) {
  await pool.query(`UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
}

async function measureBatch({ url, cookieHeader, count, concurrency, timeoutMs, percentileFn, captureMeta }) {
  const statusCounts = {};
  const networkErrors = {};
  const samplesMs = [];
  let bytesTotal = 0;
  let okCount = 0;
  let meta = null;
  let nextIdx = 0;

  const workerCount = Math.min(concurrency, count);
  const phaseStart = performance.now();

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= count) return;
      const t0 = performance.now();
      try {
        const res = await fetch(url, {
          method: "GET",
          headers: {
            cookie: cookieHeader,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        const buf = await res.arrayBuffer();
        const elapsedMs = performance.now() - t0;
        samplesMs.push(elapsedMs);
        bytesTotal += buf.byteLength;
        const codeKey = String(res.status);
        statusCounts[codeKey] = (statusCounts[codeKey] ?? 0) + 1;
        if (res.status >= 200 && res.status < 300) {
          okCount++;
          if (captureMeta && meta === null && idx === 0) {
            try {
              const parsed = JSON.parse(Buffer.from(buf).toString("utf8"));
              if (typeof parsed?.truncated === "boolean") {
                meta = { truncated: parsed.truncated };
              }
            } catch {
              // ignore non-JSON metadata extraction
            }
          }
        }
      } catch (err) {
        const elapsedMs = performance.now() - t0;
        samplesMs.push(elapsedMs);
        const name = err instanceof Error ? err.name || "FetchError" : "UnknownError";
        networkErrors[name] = (networkErrors[name] ?? 0) + 1;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  const totalDurationMs = performance.now() - phaseStart;
  const latency = computeLatencyStats(samplesMs, percentileFn);
  const completedHttp = Object.values(statusCounts).reduce((a, b) => a + b, 0);
  const errorTotal = count - okCount;

  return {
    requests: count,
    ok: okCount,
    errors: errorTotal,
    statusCounts,
    networkErrors,
    totalDurationMs: Math.round(totalDurationMs * 100) / 100,
    throughputRps: totalDurationMs > 0 ? Math.round((count / (totalDurationMs / 1000)) * 100) / 100 : 0,
    avgResponseBytes: completedHttp > 0 ? Math.round(bytesTotal / completedHttp) : 0,
    latencyMs: latency,
    meta,
  };
}

export function formatMarkdownTable(results) {
  const header = [
    "| Endpoint | Concurrency | Requests | Errors (HTTP / Net) | Throughput (req/s) | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Avg Size (B) |",
    "|---|---:|---:|---|---:|---:|---:|---:|---:|---:|",
  ];
  const rows = results.map((r) => {
    const non2xx = Object.entries(r.statusCounts)
      .filter(([code]) => Number(code) < 200 || Number(code) >= 300)
      .map(([code, n]) => `${code}:${n}`);
    const netErr = Object.entries(r.networkErrors).map(([k, n]) => `${k}:${n}`);
    const errSummary = [...non2xx, ...netErr].join(", ") || "0";
    const l = r.latencyMs;
    return `| \`GET ${r.path}\` | ${r.concurrency} | ${r.requests} | ${errSummary} | ${r.throughputRps.toFixed(2)} | ${l.p50?.toFixed(2) ?? "-"} | ${l.p95?.toFixed(2) ?? "-"} | ${l.p99?.toFixed(2) ?? "-"} | ${l.max?.toFixed(2) ?? "-"} | ${r.avgResponseBytes} |`;
  });
  return [...header, ...rows].join("\n");
}

export async function runLoadTest(options) {
  const origin = assertLocalBaseUrl(options.baseUrl);
  const { url: dbUrl, dbName } = assertTestDatabaseUrl(options.databaseUrl);
  const nearestRankPercentile = await loadNearestRankPercentile();
  const { createPool } = loadDbModule();

  // Verify API readiness before running benchmarks.
  const readyRes = await fetch(`${origin}/health/ready`, {
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (!readyRes.ok) {
    throw new Error(`API readiness check failed at ${origin}/health/ready: HTTP ${readyRes.status}`);
  }

  const pool = createPool(dbUrl, { max: 2 });
  let sessionInfo;
  try {
    sessionInfo = await createEphemeralSession(pool, options.orgSlug, options.githubUserId);
  } finally {
    await pool.end();
  }

  const endpoints = options.endpointFilter
    ? DEFAULT_ENDPOINTS.filter((e) => options.endpointFilter.has(e.id) || options.endpointFilter.has(e.path))
    : DEFAULT_ENDPOINTS;

  if (endpoints.length === 0) {
    throw new Error("No matching endpoints selected");
  }

  const results = [];
  const startedAt = new Date().toISOString();

  try {
    for (const ep of endpoints) {
      const targetUrl = `${origin}${ep.path}`;
      for (const concurrency of options.concurrencyLevels) {
        if (options.warmup > 0) {
          await measureBatch({
            url: targetUrl,
            cookieHeader: sessionInfo.cookieHeader,
            count: options.warmup,
            concurrency: Math.min(concurrency, options.warmup),
            timeoutMs: options.timeoutMs,
            percentileFn: nearestRankPercentile,
            captureMeta: false,
          });
        }

        const stats = await measureBatch({
          url: targetUrl,
          cookieHeader: sessionInfo.cookieHeader,
          count: options.requests,
          concurrency,
          timeoutMs: options.timeoutMs,
          percentileFn: nearestRankPercentile,
          captureMeta: ep.path.startsWith("/metrics/runs"),
        });

        results.push({
          id: ep.id,
          path: ep.path,
          concurrency,
          ...stats,
        });
        console.warn(
          `[loadtest] GET ${ep.path} c=${concurrency} n=${stats.requests} ok=${stats.ok} err=${stats.errors} rps=${stats.throughputRps} p50=${stats.latencyMs.p50}ms p95=${stats.latencyMs.p95}ms`,
        );
      }
    }
  } finally {
    const cleanupPool = createPool(dbUrl, { max: 1 });
    try {
      await revokeSession(cleanupPool, sessionInfo.sessionId);
    } finally {
      await cleanupPool.end();
    }
  }

  const markdown = formatMarkdownTable(results);
  const report = {
    meta: {
      startedAt,
      finishedAt: new Date().toISOString(),
      baseUrl: origin,
      databaseName: dbName,
      orgSlug: options.orgSlug,
      requestsPerCase: options.requests,
      warmupPerCase: options.warmup,
      concurrencyLevels: options.concurrencyLevels,
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? "unknown",
        totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
      },
    },
    results,
    markdown,
  };

  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true });
    writeFileSync(path.join(options.outDir, "loadtest-results.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseRunArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      "Usage: TEST_DATABASE_URL=postgres://.../aidevteam_test node scripts/loadtest/run.mjs [--base-url http://127.0.0.1:3001] [--requests 200] [--warmup 20] [--concurrency 1,10,50] [--out <dir>]\n",
    );
    process.exit(0);
  }
  runLoadTest(opts)
    .then((report) => {
      process.stdout.write(`${report.markdown}\n`);
      if (opts.outDir) {
        process.stdout.write(`\nSaved JSON report to ${path.join(opts.outDir, "loadtest-results.json")}\n`);
      }
    })
    .catch((err) => {
      console.error("loadtest failed:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
