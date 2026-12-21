import {
  computePortfolioRunSummary,
  computeRunMetrics,
  PORTFOLIO_WINDOW_MS,
  RUN_METRICS_WINDOW_MS,
  type PortfolioWindow,
  type RunAlertThresholds,
  type RunMetricRow,
  type RunMetricsWindow,
} from "@aidevteam/contracts";
import { createPool, migrateUp, seed, type Pool, type PoolClient } from "@aidevteam/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { queryPortfolioRunSummaries, queryRunMetrics, EMPTY_PORTFOLIO_RUNS } from "../../src/run-metrics/run-metrics.sql";

function makeRng(seedValue: number): () => number {
  let state = seedValue >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

interface RawRunRow {
  project_id: string;
  status: string;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  available_at: Date;
  error_code: string | null;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

const STALE_MS = 30_000;
const ERROR_POOL = [
  "err_alpha",
  "ERR_BETA",
  "err_gamma",
  "err_delta",
  "err_epsilon",
  "err_zeta",
  "err_eta",
  "   ",
  null,
] as const;

let pool: Pool;
let orgAId = "";
let orgBId = "";
let projAIds: string[] = [];
let projBId = "";
let workerAId = "";
let workerBId = "";
let taskAIds: string[] = [];
let taskBIds: string[] = [];

let instFreshId = "";
let instStaleId = "";
let instStoppedId = "";

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  projAIds = [];
  taskAIds = [];
  const perProjectTasks: string[][] = [];
  for (let i = 1; i <= 3; i++) {
    const pRes = await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, $2, $3) RETURNING id",
      [orgAId, `eq-proj-a-${i}`, `Eq Proj A ${i}`],
    );
    const pid = pRes.rows[0]!.id;
    projAIds.push(pid);
    const tRes = await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title)
       SELECT $1, $2, gs, $3 || ' ' || gs
       FROM generate_series(1, 100) AS gs
       RETURNING id`,
      [orgAId, pid, `Eq Task A ${i}`],
    );
    perProjectTasks.push(tRes.rows.map((r) => r.id));
  }
  for (let idx = 0; idx < 300; idx++) {
    taskAIds.push(perProjectTasks[idx % 3]![Math.floor(idx / 3)]!);
  }

  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'eq-proj-b', 'Eq Proj B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;
  taskBIds = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title)
       SELECT $1, $2, gs, 'Eq Task B ' || gs
       FROM generate_series(1, 30) AS gs
       RETURNING id`,
      [orgBId, projBId],
    )
  ).rows.map((r) => r.id);

  workerAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'eq-w-a', 'Eq W A', 'mock', '/tmp/eq-w-a') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  workerBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path) VALUES ($1, 'eq-w-b', 'Eq W B', 'mock', '/tmp/eq-w-b') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;
});

afterAll(async () => {
  await pool?.end();
});

beforeEach(async () => {
  await pool.query("DELETE FROM agent_runs");
  await pool.query("DELETE FROM worker_instances");
});

async function createInstances(db: Pick<Pool | PoolClient, "query">, now: Date): Promise<void> {
  instFreshId = (
    await db.query<{ id: string }>(
      "INSERT INTO worker_instances (label, last_heartbeat_at) VALUES ('fresh', $1) RETURNING id",
      [new Date(now.getTime() - 5_000)],
    )
  ).rows[0]!.id;
  instStaleId = (
    await db.query<{ id: string }>(
      "INSERT INTO worker_instances (label, last_heartbeat_at) VALUES ('stale', $1) RETURNING id",
      [new Date(now.getTime() - STALE_MS - 1_000)],
    )
  ).rows[0]!.id;
  instStoppedId = (
    await db.query<{ id: string }>(
      "INSERT INTO worker_instances (label, last_heartbeat_at, stopped_at) VALUES ('stopped', $1, $1) RETURNING id",
      [new Date(now.getTime() - 1_000)],
    )
  ).rows[0]!.id;
}

async function seedRandomRuns(seedValue: number, now: Date, count: number): Promise<void> {
  if (count > taskAIds.length) {
    throw new Error(`seedRandomRuns count ${count} exceeds pre-created taskAIds (${taskAIds.length})`);
  }
  const rng = makeRng(seedValue);
  // Batch all seed inserts/updates in a single transaction to avoid per-statement fsync overhead.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await createInstances(client, now);

    // Force equal counts across two error codes in each seed to exercise tie-breaking
    const forcedTieErrors = ["tie_b", "tie_a", "tie_b", "tie_a"];

    for (let i = 0; i < count; i++) {
      const taskId = taskAIds[i]!;
      // Mix inside 24h, inside 7d, inside 30d, and outside 30d
      const ageMs =
        i < 4
          ? 60_000 + i * 1_000
          : Math.floor(rng() * 35 * 24 * 60 * 60 * 1000);
      // Include sub-millisecond offsets via raw timestamp string on some rows
      const subMicros = Math.floor(rng() * 1000);
      const queuedDate = new Date(now.getTime() - ageMs);
      const queuedIso = queuedDate.toISOString().replace("Z", `${String(subMicros).padStart(3, "0")}Z`);

      const roll = rng();
      const isDue = rng() < 0.65;
      const availableAt = isDue
        ? new Date(queuedDate.getTime())
        : new Date(now.getTime() + 60_000 + Math.floor(rng() * 600_000));

      const ins = await client.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
         VALUES ($1, $2, $3, 'QUEUED', $4::timestamptz, $5)
         RETURNING id`,
        [orgAId, taskId, workerAId, queuedIso, availableAt],
      );
      const runId = ins.rows[0]!.id;

      if (i >= 4 && roll < 0.12) {
        // Leave QUEUED (mix of due and waiting_retry)
        continue;
      }

      if (i >= 4 && roll < 0.18) {
        // Cancelled directly from QUEUED -> started_at remains NULL
        const finishedAt = new Date(queuedDate.getTime() + 1_000 + Math.floor(rng() * 20_000));
        await client.query(
          "UPDATE agent_runs SET status = 'CANCELLED', finished_at = $2 WHERE id = $1",
          [runId, finishedAt],
        );
        continue;
      }

      const waitMs = Math.floor(rng() * 180_000);
      const startedAt = new Date(queuedDate.getTime() + waitMs);
      const runningCase = Math.floor(rng() * 5);
      const leaseOwner =
        runningCase === 0
          ? instFreshId
          : runningCase === 1
            ? instStaleId
            : runningCase === 2
              ? instStoppedId
              : null;
      const leaseExpiresAt =
        runningCase === 3
          ? new Date(now.getTime() - 1_000)
          : runningCase === 4
            ? null
            : new Date(now.getTime() + 60_000);

      await client.query(
        `UPDATE agent_runs
            SET status = 'RUNNING',
                started_at = $2,
                lease_owner = $3,
                lease_expires_at = $4
          WHERE id = $1`,
        [runId, startedAt, leaseOwner, leaseExpiresAt],
      );

      if (i >= 4 && roll < 0.28) {
        // Leave RUNNING (mix of confirmed + unconfirmed)
        continue;
      }

      const durationMs = 500 + Math.floor(rng() * 300_000);
      const finishedAt = new Date(startedAt.getTime() + durationMs);
      const termRoll = rng();
      const status =
        i < 4
          ? "FAILED"
          : termRoll < 0.55
            ? "SUCCEEDED"
            : termRoll < 0.85
              ? "FAILED"
              : termRoll < 0.94
                ? "CANCELLED"
                : "INTERRUPTED";

      const errorCode =
        i < 4
          ? forcedTieErrors[i]!
          : status === "FAILED" || status === "INTERRUPTED"
            ? ERROR_POOL[Math.floor(rng() * ERROR_POOL.length)]!
            : null;

      await client.query(
        `UPDATE agent_runs
            SET status = $2,
                finished_at = $3,
                error_code = $4
          WHERE id = $1`,
        [runId, status, finishedAt, errorCode],
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function fetchRawRows(orgId: string): Promise<RawRunRow[]> {
  const res = await pool.query<RawRunRow>(
    `SELECT t.project_id,
            ar.status,
            ar.queued_at,
            ar.started_at,
            ar.finished_at,
            ar.available_at,
            ar.error_code,
            ar.lease_expires_at,
            wi.last_heartbeat_at,
            wi.stopped_at
       FROM agent_runs ar
       JOIN tasks t ON t.id = ar.task_id AND t.org_id = ar.org_id
       LEFT JOIN worker_instances wi ON wi.id = ar.lease_owner
      WHERE ar.org_id = $1`,
    [orgId],
  );
  return res.rows;
}

function toMetricRows(rows: readonly RawRunRow[]): RunMetricRow[] {
  return rows.map((r) => ({
    status: r.status,
    queued_at: r.queued_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
    available_at: r.available_at,
    error_code: r.error_code,
    lease_expires_at: r.lease_expires_at,
    instance:
      r.last_heartbeat_at !== null
        ? { last_heartbeat_at: r.last_heartbeat_at, stopped_at: r.stopped_at }
        : null,
  }));
}

describe("SQL run aggregation equivalence with pure compute functions (PERF-01)", { timeout: 60_000 }, () => {
  const now = new Date("2026-12-07T12:00:00.500Z");
  const thresholds: RunAlertThresholds = {
    failureRateAbove: 0.25,
    queueWaitP95AboveMs: 50_000,
    queuedMaxAgeMs: 120_000,
    runningUnconfirmedAbove: 2,
  };

  it("matches computeRunMetrics and computePortfolioRunSummary across empty window and 3 fixed random seeds", async () => {
    // 1. Empty window (0 runs)
    for (const window of ["24h", "7d"] as const satisfies readonly RunMetricsWindow[]) {
      const sqlMetrics = await queryRunMetrics(pool, {
        orgId: orgAId,
        now,
        windowMs: RUN_METRICS_WINDOW_MS[window],
        staleMs: STALE_MS,
        thresholds,
        window,
      });
      const pureMetrics = computeRunMetrics([], {
        now,
        windowMs: RUN_METRICS_WINDOW_MS[window],
        staleMs: STALE_MS,
        thresholds,
        window,
      });
      expect(sqlMetrics).toEqual(pureMetrics);
    }
    const emptyPortfolio = await queryPortfolioRunSummaries(pool, {
      orgId: orgAId,
      projectIds: projAIds,
      now,
      windowMs: PORTFOLIO_WINDOW_MS["7d"],
    });
    expect(emptyPortfolio.size).toBe(0);

    // 2. Three different fixed seeds (~260 runs each)
    for (const seedValue of [101, 2026, 987654]) {
      await pool.query("DELETE FROM agent_runs");
      await pool.query("DELETE FROM worker_instances");
      await seedRandomRuns(seedValue, now, 260);

      const rawRows = await fetchRawRows(orgAId);
      const metricRows = toMetricRows(rawRows);

      for (const window of ["24h", "7d"] as const satisfies readonly RunMetricsWindow[]) {
        const windowMs = RUN_METRICS_WINDOW_MS[window];
        const sqlMetrics = await queryRunMetrics(pool, {
          orgId: orgAId,
          now,
          windowMs,
          staleMs: STALE_MS,
          thresholds,
          window,
        });
        const pureMetrics = computeRunMetrics(metricRows, {
          now,
          windowMs,
          staleMs: STALE_MS,
          thresholds,
          window,
        });
        expect(sqlMetrics).toEqual(pureMetrics);
      }

      for (const pWindow of ["7d", "30d"] as const satisfies readonly PortfolioWindow[]) {
        const windowMs = PORTFOLIO_WINDOW_MS[pWindow];
        const sqlPortfolio = await queryPortfolioRunSummaries(pool, {
          orgId: orgAId,
          projectIds: projAIds,
          now,
          windowMs,
        });

        for (const pid of projAIds) {
          const projRows = toMetricRows(rawRows.filter((r) => r.project_id === pid));
          const pureSummary = computePortfolioRunSummary(projRows, {
            now,
            windowMs,
            staleMs: STALE_MS,
          });
          expect(sqlPortfolio.get(pid) ?? EMPTY_PORTFOLIO_RUNS).toEqual(pureSummary);
        }
      }
    }
  });

  it("isolates org A metrics and portfolio run summaries from runs belonging to org B (cross-org negative test)", async () => {
    await seedRandomRuns(4242, now, 120);

    const beforeMetrics = await queryRunMetrics(pool, {
      orgId: orgAId,
      now,
      windowMs: RUN_METRICS_WINDOW_MS["7d"],
      staleMs: STALE_MS,
      thresholds,
      window: "7d",
    });
    const beforePortfolio = await queryPortfolioRunSummaries(pool, {
      orgId: orgAId,
      projectIds: projAIds,
      now,
      windowMs: PORTFOLIO_WINDOW_MS["30d"],
    });

    // Insert diverse runs in Org B (must have zero effect on Org A)
    for (let i = 0; i < 30; i++) {
      const queuedAt = new Date(now.getTime() - (i + 1) * 30_000);
      const startedAt = new Date(queuedAt.getTime() + 5_000);
      const finishedAt = new Date(startedAt.getTime() + 10_000);
      const ins = await pool.query<{ id: string }>(
        `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
         VALUES ($1, $2, $3, 'QUEUED', $4, $4) RETURNING id`,
        [orgBId, taskBIds[i]!, workerBId, queuedAt],
      );
      if (i % 3 === 0) continue; // leave QUEUED
      await pool.query(
        "UPDATE agent_runs SET status = 'RUNNING', started_at = $2 WHERE id = $1",
        [ins.rows[0]!.id, startedAt],
      );
      if (i % 3 === 1) continue; // leave RUNNING
      await pool.query(
        "UPDATE agent_runs SET status = 'FAILED', finished_at = $2, error_code = 'org_b_cross_leak' WHERE id = $1",
        [ins.rows[0]!.id, finishedAt],
      );
    }

    const afterMetrics = await queryRunMetrics(pool, {
      orgId: orgAId,
      now,
      windowMs: RUN_METRICS_WINDOW_MS["7d"],
      staleMs: STALE_MS,
      thresholds,
      window: "7d",
    });
    const afterPortfolio = await queryPortfolioRunSummaries(pool, {
      orgId: orgAId,
      projectIds: projAIds,
      now,
      windowMs: PORTFOLIO_WINDOW_MS["30d"],
    });

    expect(afterMetrics).toEqual(beforeMetrics);
    expect(afterPortfolio).toEqual(beforePortfolio);
  });
});
