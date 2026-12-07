import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

/**
 * Validate that a PostgreSQL connection string points to a *_test database.
 * Fails closed on missing, malformed, or non-_test URLs so load tests cannot target production/staging.
 */
export function assertTestDatabaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
    throw new Error("TEST_DATABASE_URL or DATABASE_URL is required (database name must end with _test)");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid database URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`Unsupported database protocol '${parsed.protocol}'; expected postgres: or postgresql:`);
  }
  const dbName = parsed.pathname.replace(/^\/+/, "");
  if (!dbName || !/^.+_test$/.test(dbName)) {
    throw new Error(`Refusing to run against database '${dbName || "(empty)"}': database name must end with _test`);
  }
  return { url: rawUrl.trim(), dbName };
}

/**
 * Validate that the load-test target --base-url is strictly http://127.0.0.1 or http://localhost.
 * Prevents accidentally sending load to VPS, staging, or external domains.
 */
export function assertLocalBaseUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
    throw new Error("--base-url is required and must be http://127.0.0.1[:port] or http://localhost[:port]");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid --base-url");
  }
  if (parsed.protocol !== "http:") {
    throw new Error(`Refusing --base-url protocol '${parsed.protocol}': only http://127.0.0.1 or http://localhost is allowed`);
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Refusing --base-url host '${parsed.hostname}': only 127.0.0.1 or localhost is allowed`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Refusing --base-url with embedded credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "" || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    throw new Error("Refusing --base-url with path, query, or fragment; pass origin only (e.g. http://127.0.0.1:3001)");
  }
  return parsed.origin;
}

/**
 * Dynamically load nearestRankPercentile from @aidevteam/contracts (built dist fallback for root scripts).
 */
export async function loadNearestRankPercentile() {
  try {
    const contracts = await import("@aidevteam/contracts");
    if (typeof contracts.nearestRankPercentile === "function") {
      return contracts.nearestRankPercentile;
    }
  } catch {
    // Workspace package is not hoisted into root node_modules under pnpm strict isolation.
  }
  const distPath = path.join(REPO_ROOT, "packages/contracts/dist/index.js");
  const contracts = await import(pathToFileURL(distPath).href);
  if (typeof contracts.nearestRankPercentile !== "function") {
    throw new Error("nearestRankPercentile not found in @aidevteam/contracts; run pnpm build:packages");
  }
  return contracts.nearestRankPercentile;
}

/**
 * Load @aidevteam/db helpers (createPool, migrateUp) and pg Pool from packages/db.
 */
export function loadDbModule() {
  const require = createRequire(import.meta.url);
  const dbDistPath = path.join(REPO_ROOT, "packages/db/dist/index.js");
  return require(dbDistPath);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Compute latency summary statistics (min, mean, p50, p95, p99, max) in milliseconds.
 */
export function computeLatencyStats(samplesMs, percentileFn) {
  if (typeof percentileFn !== "function") {
    throw new Error("percentileFn is required");
  }
  if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const finite = samplesMs.filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
  if (finite.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  return {
    count: sorted.length,
    min: round2(sorted[0]),
    mean: round2(sum / sorted.length),
    p50: round2(percentileFn(sorted, 50)),
    p95: round2(percentileFn(sorted, 95)),
    p99: round2(percentileFn(sorted, 99)),
    max: round2(sorted[sorted.length - 1]),
  };
}

export function parsePositiveInt(raw, flagName) {
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw.trim())) {
    throw new Error(`${flagName} must be a positive integer`);
  }
  return Number(raw.trim());
}

export function parseNonNegativeInt(raw, flagName) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) {
    throw new Error(`${flagName} must be a non-negative integer`);
  }
  return Number(raw.trim());
}

export function parseConcurrencyList(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error("--concurrency must be a comma-separated list of positive integers");
  }
  return raw.split(",").map((part) => parsePositiveInt(part, "--concurrency"));
}
