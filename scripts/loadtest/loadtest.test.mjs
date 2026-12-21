import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertLocalBaseUrl,
  assertTestDatabaseUrl,
  computeLatencyStats,
  loadNearestRankPercentile,
  parseConcurrencyList,
} from "./lib.mjs";
import { DEFAULT_ENDPOINTS, formatMarkdownTable, parseRunArgs } from "./run.mjs";
import { assertMinTasksPerOrg, parseSeedArgs } from "./seed-volume.mjs";

test("assertLocalBaseUrl accepts http://127.0.0.1 and http://localhost origins", () => {
  assert.equal(assertLocalBaseUrl("http://127.0.0.1:3001"), "http://127.0.0.1:3001");
  assert.equal(assertLocalBaseUrl("http://localhost:3001/"), "http://localhost:3001");
  assert.equal(assertLocalBaseUrl("http://localhost"), "http://localhost");
  assert.equal(assertLocalBaseUrl("http://127.0.0.1"), "http://127.0.0.1");
});

test("assertLocalBaseUrl rejects non-localhost hosts, https, paths, and credentials", () => {
  const invalid = [
    "",
    "not-a-url",
    "https://127.0.0.1:3001",
    "https://localhost:3001",
    "https://staging.example.com",
    "http://192.168.250.40:3001",
    "http://10.0.0.5:3001",
    "http://localhost.evil.com:3001",
    "http://127.0.0.1.nip.io:3001",
    "http://user:pass@127.0.0.1:3001",
    "http://127.0.0.1:3001/dashboard",
  ];
  for (const url of invalid) {
    assert.throws(() => assertLocalBaseUrl(url), /Refusing|Invalid|--base-url/);
  }
});

test("assertTestDatabaseUrl accepts *_test postgres URLs", () => {
  assert.deepEqual(assertTestDatabaseUrl("postgres://postgres@127.0.0.1:55432/aidevteam_test"), {
    url: "postgres://postgres@127.0.0.1:55432/aidevteam_test",
    dbName: "aidevteam_test",
  });
  assert.deepEqual(assertTestDatabaseUrl("postgresql://postgres@localhost:5432/e2e_ui_test"), {
    url: "postgresql://postgres@localhost:5432/e2e_ui_test",
    dbName: "e2e_ui_test",
  });
});

test("assertTestDatabaseUrl rejects databases not ending with _test or invalid protocols", () => {
  const invalid = [
    "",
    "not-a-url",
    "postgres://postgres@127.0.0.1:55432/aidevteam",
    "postgres://postgres@127.0.0.1:55432/aidevteam_prod",
    "postgres://postgres@127.0.0.1:55432/postgres",
    "postgres://postgres@127.0.0.1:55432/_test",
    "postgres://postgres@127.0.0.1:55432/",
    "mysql://localhost:3306/aidevteam_test",
  ];
  for (const url of invalid) {
    assert.throws(() => assertTestDatabaseUrl(url));
  }
});

test("computeLatencyStats reuses @aidevteam/contracts nearestRankPercentile accurately", async () => {
  const percentileFn = await loadNearestRankPercentile();
  assert.deepEqual(computeLatencyStats([], percentileFn), {
    count: 0,
    min: null,
    mean: null,
    p50: null,
    p95: null,
    p99: null,
    max: null,
  });

  // 1..100 unsorted
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
  const stats = computeLatencyStats(samples, percentileFn);
  assert.equal(stats.count, 100);
  assert.equal(stats.min, 1);
  assert.equal(stats.mean, 50.5);
  assert.equal(stats.p50, 50);
  assert.equal(stats.p95, 95);
  assert.equal(stats.p99, 99);
  assert.equal(stats.max, 100);
});

test("CLI parsers validate concurrency and flags", () => {
  assert.deepEqual(parseConcurrencyList("1,10,50"), [1, 10, 50]);
  assert.throws(() => parseConcurrencyList("0,10"));
  assert.throws(() => parseConcurrencyList("abc"));

  const runOpts = parseRunArgs(["--", "--base-url", "http://localhost:3001", "-n", "50", "--warmup", "5", "--concurrency", "1,5"]);
  assert.equal(runOpts.baseUrl, "http://localhost:3001");
  assert.equal(runOpts.requests, 50);
  assert.equal(runOpts.warmup, 5);
  assert.deepEqual(runOpts.concurrencyLevels, [1, 5]);

  const seedOpts = parseSeedArgs(["--no-reset", "--database-url", "postgres://postgres@127.0.0.1:55432/aidevteam_test"]);
  assert.equal(seedOpts.reset, false);
  assert.equal(seedOpts.databaseUrl, "postgres://postgres@127.0.0.1:55432/aidevteam_test");
});

test("DEFAULT_ENDPOINTS covers all required P7-08 read endpoints and formatMarkdownTable renders rows", () => {
  const paths = DEFAULT_ENDPOINTS.map((e) => e.path);
  for (const required of [
    "/dashboard",
    "/portfolio?window=7d",
    "/portfolio?window=30d",
    "/metrics/runs?window=24h",
    "/metrics/runs?window=7d",
    "/usage",
    "/stats/projects",
    "/approvals",
    "/approvals/queues",
    "/agents/monitor",
    "/tasks/search?q=task&limit=50",
  ]) {
    assert.ok(paths.includes(required), `Missing endpoint ${required}`);
  }

  const md = formatMarkdownTable([
    {
      path: "/dashboard",
      concurrency: 10,
      requests: 200,
      statusCounts: { 200: 200 },
      networkErrors: {},
      throughputRps: 123.45,
      latencyMs: { p50: 12.3, p95: 45.6, p99: 78.9, max: 90.1 },
      avgResponseBytes: 512,
    },
  ]);
  assert.match(md, /\| `GET \/dashboard` \| 10 \| 200 \| 0 \| 123\.45 \| 12\.30 \| 45\.60 \| 78\.90 \| 90\.10 \| 512 \|/);
});

test("assertMinTasksPerOrg requires at least 300 tasks per org", () => {
  assert.doesNotThrow(() => assertMinTasksPerOrg(new Array(300).fill("t"), "loadtest-org-1"));
  assert.throws(
    () => assertMinTasksPerOrg(new Array(299).fill("t"), "loadtest-org-1"),
    /loadtest-org-1 has 299 tasks, but at least 300 tasks are required/,
  );
});
