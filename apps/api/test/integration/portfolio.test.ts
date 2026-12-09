import type { INestApplication } from "@nestjs/common";
import {
  computeReleaseManifestDigest,
  PortfolioResponseSchema,
  type ReleaseManifestV1,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { PortfolioService } from "../../src/portfolio/portfolio.service";
import { testConfig } from "../helpers";

/**
 * P7-04 Executive Portfolio Dashboard integration tests. Fake data only:
 *   900000001 org_admin      org-test-a
 *   900000002 viewer         org-test-a
 *   900000004 maintainer     org-test-b
 *   900000005 allowlist only (no org role)
 *   900000007 project_member org-test-a (assigned only to proj-port-alpha)
 */
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const CANONICAL_MARKER = "TEST-CANONICAL-MARKER";
const LOG_MARKER = "TEST-PORTFOLIO-LOG-MARKER";
const SUMMARY_MARKER = "TEST-PORTFOLIO-SUMMARY-MARKER";
const JUSTIFICATION_MARKER = "TEST-JUSTIFICATION-MARKER-FOR-PORTFOLIO-SECURITY-CHECK";

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let orgAId = "";
let orgBId = "";
let projAlphaId = "";
let projBetaId = "";
let projArchivedId = "";
let projBId = "";
let pmUserId = "";

async function sessionFor(githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const api = () => request(app.getHttpServer());

let taskSeq = 1;
async function insertTask(
  orgId: string,
  projectId: string,
  status: "BACKLOG" | "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "DONE",
): Promise<string> {
  const num = taskSeq++;
  const res = await pool.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [orgId, projectId, num, `Portfolio task ${num}`],
  );
  const id = res.rows[0]!.id;
  const path: Array<"TODO" | "IN_PROGRESS" | "IN_REVIEW" | "DONE"> = ["TODO", "IN_PROGRESS", "IN_REVIEW", "DONE"];
  const targetIdx = path.indexOf(status as "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "DONE");
  for (let i = 0; i <= targetIdx; i++) {
    await pool.query("UPDATE tasks SET status = $2 WHERE id = $1", [id, path[i]!]);
  }
  return id;
}

async function insertTerminalRun(opts: {
  orgId: string;
  taskId: string;
  workerId: string;
  status: "SUCCEEDED" | "FAILED" | "CANCELLED" | "INTERRUPTED";
  queuedOffsetSec: number;
  startedOffsetSec: number | null;
  finishedOffsetSec: number;
  errorCode?: string | null;
}): Promise<string> {
  const ins = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status, queued_at, available_at)
     VALUES ($1, $2, $3, 'QUEUED', now() - ($4::int * interval '1 second'), now() - ($4::int * interval '1 second'))
     RETURNING id`,
    [opts.orgId, opts.taskId, opts.workerId, opts.queuedOffsetSec],
  );
  const id = ins.rows[0]!.id;
  if (opts.startedOffsetSec !== null) {
    const waitSec = opts.queuedOffsetSec - opts.startedOffsetSec;
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              started_at = queued_at + ($2::int * interval '1 second')
        WHERE id = $1`,
      [id, waitSec],
    );
  }
  const finishDeltaSec = opts.queuedOffsetSec - opts.finishedOffsetSec;
  await pool.query(
    `UPDATE agent_runs
        SET status = $2,
            finished_at = queued_at + ($3::int * interval '1 second'),
            error_code = $4,
            log = $5,
            output_summary = $6
      WHERE id = $1`,
    [id, opts.status, finishDeltaSec, opts.errorCode ?? null, LOG_MARKER, SUMMARY_MARKER],
  );
  return id;
}

async function insertManifest(opts: {
  orgId: string;
  projectId: string;
  projectSlug: string;
  version: string;
  kind: "release_train" | "emergency_hotfix";
  createdOffsetSec: number;
  withCanonicalMarker?: boolean;
}): Promise<{ id: string; digest: string; targetSha: string }> {
  const targetSha = "a".repeat(39) + (opts.version.endsWith("2") ? "2" : "1");
  const payload: ReleaseManifestV1 = {
    manifest_version: 1,
    project_slug: opts.projectSlug,
    release_version: opts.version,
    kind: opts.kind,
    target_sha: targetSha,
    images: [{ name: "api", ref: `ghcr.io/example-org/api@sha256:${"b".repeat(64)}` }],
    pipeline_runs: [{ workflow: "ci", run_id: "900000001" }],
    pull_requests: [10],
    migrations: [],
    rollback_plan: opts.withCanonicalMarker ? CANONICAL_MARKER : "Revert deployment.",
    policy_version: "1.0.3",
  };
  const digest = computeReleaseManifestDigest(payload);
  const canonicalJson = JSON.stringify(payload);
  const res = await pool.query<{ id: string }>(
    `INSERT INTO release_manifests (
       org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 900000001, now() - ($8::int * interval '1 second'))
     RETURNING id`,
    [opts.orgId, opts.projectId, digest, targetSha, opts.version, opts.kind, canonicalJson, opts.createdOffsetSec],
  );
  return { id: res.rows[0]!.id, digest, targetSha };
}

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

  for (const id of [900000004, 900000005, 900000007]) {
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
      [id],
    );
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");
  await grantRole(pool, 900000007, "org-test-a", "project_member");

  tokens.adminA = await sessionFor(900000001);
  tokens.viewerA = await sessionFor(900000002);
  tokens.maintB = await sessionFor(900000004);
  tokens.noRole = await sessionFor(900000005);
  tokens.pmA = await sessionFor(900000007);

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  pmUserId = (await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000007")).rows[0]!.id;

  app = await createApp({
    config: testConfig(),
    pool,
    githubClient: noGithub,
  });
  await app.init();

  // Projects in Org A: alpha (active), beta (active, zero runs), archived (must be hidden)
  projAlphaId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-port-alpha', 'Portfolio Alpha') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projBetaId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-port-beta', 'Portfolio Beta') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projArchivedId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name, archived_at) VALUES ($1, 'proj-port-archived', 'Portfolio Archived', now()) RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;

  // Project in Org B: must NEVER appear in Org A
  projBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-port-orgb', 'Portfolio Org B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  // Assign project_member (900000007) ONLY to proj-port-alpha
  await pool.query(
    "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'read')",
    [orgAId, projAlphaId, pmUserId],
  );

  // Workers
  const workerAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-port-a', 'Worker Port A', 'mock', '/srv/workers/port-a', true) RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  const workerBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled) VALUES ($1, 'worker-port-b', 'Worker Port B', 'mock', '/srv/workers/port-b', true) RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  // Tasks in Org A Alpha: 1 TODO, 1 IN_PROGRESS, 1 DONE
  const tAlpha1 = await insertTask(orgAId, projAlphaId, "TODO");
  const tAlpha2 = await insertTask(orgAId, projAlphaId, "IN_PROGRESS");
  const tAlpha3 = await insertTask(orgAId, projAlphaId, "DONE");

  // Tasks in Org A Beta: 1 BACKLOG (no runs)
  await insertTask(orgAId, projBetaId, "BACKLOG");

  // Task in Org A Archived (must not show)
  const tArch = await insertTask(orgAId, projArchivedId, "DONE");
  await insertTerminalRun({
    orgId: orgAId,
    taskId: tArch,
    workerId: workerAId,
    status: "FAILED",
    queuedOffsetSec: 500,
    startedOffsetSec: 490,
    finishedOffsetSec: 480,
  });

  // Runs in Org A Alpha:
  // - 1 SUCCEEDED (2h ago -> in 7d and 30d)
  // - 1 FAILED (10d ago -> excluded in 7d, included in 30d)
  // - 1 CANCELLED (1h ago -> finished, excluded from failure_rate denominator)
  // - 1 QUEUED (active)
  // - 1 RUNNING (active)
  await insertTerminalRun({
    orgId: orgAId,
    taskId: tAlpha1,
    workerId: workerAId,
    status: "SUCCEEDED",
    queuedOffsetSec: 7210,
    startedOffsetSec: 7205,
    finishedOffsetSec: 7200,
  });
  await insertTerminalRun({
    orgId: orgAId,
    taskId: tAlpha2,
    workerId: workerAId,
    status: "FAILED",
    queuedOffsetSec: 10 * 86400 + 20,
    startedOffsetSec: 10 * 86400 + 10,
    finishedOffsetSec: 10 * 86400,
    errorCode: "err_10d",
  });
  await insertTerminalRun({
    orgId: orgAId,
    taskId: tAlpha3,
    workerId: workerAId,
    status: "CANCELLED",
    queuedOffsetSec: 3610,
    startedOffsetSec: null,
    finishedOffsetSec: 3600,
  });
  await pool.query(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED')`,
    [orgAId, tAlpha1, workerAId],
  );
  const runningIns = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status) VALUES ($1, $2, $3, 'QUEUED') RETURNING id`,
    [orgAId, tAlpha2, workerAId],
  );
  await pool.query(
    `UPDATE agent_runs SET status = 'RUNNING', started_at = now() WHERE id = $1`,
    [runningIns.rows[0]!.id],
  );

  // Release manifests, trains, hotfixes, and approvals in Org A Alpha
  const manifestOld = await insertManifest({
    orgId: orgAId,
    projectId: projAlphaId,
    projectSlug: "proj-port-alpha",
    version: "0.1.1",
    kind: "release_train",
    createdOffsetSec: 10 * 86400,
    withCanonicalMarker: true,
  });
  const manifestLatest = await insertManifest({
    orgId: orgAId,
    projectId: projAlphaId,
    projectSlug: "proj-port-alpha",
    version: "0.1.2",
    kind: "release_train",
    createdOffsetSec: 3600,
    withCanonicalMarker: true,
  });

  // Release train in Alpha
  const trainRes = await pool.query<{ id: string }>(
    `INSERT INTO release_trains (org_id, project_id, train_date, opened_by_github_user_id)
     VALUES ($1, $2, '2026-12-06', 900000001) RETURNING id`,
    [orgAId, projAlphaId],
  );
  await pool.query(
    `UPDATE release_trains SET state = 'manifest_attached', manifest_id = $2 WHERE id = $1`,
    [trainRes.rows[0]!.id, manifestLatest.id],
  );

  // Hotfixes in Alpha: 1 open, 1 cancelled (must count only 1 open)
  await pool.query(
    `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
     VALUES ($1, $2, 'INC-20261206-001', 'SEV1', $3, 900000001)`,
    [orgAId, projAlphaId, JUSTIFICATION_MARKER],
  );
  const hfClosed = await pool.query<{ id: string }>(
    `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
     VALUES ($1, $2, 'INC-20261205-002', 'SEV2', $3, 900000001) RETURNING id`,
    [orgAId, projAlphaId, JUSTIFICATION_MARKER],
  );
  await pool.query(`UPDATE hotfixes SET state = 'CANCELLED' WHERE id = $1`, [hfClosed.rows[0]!.id]);

  // Approvals in Alpha:
  // - 1 approved UAT 2 days ago (in 7d and 30d)
  // - 1 rejected UAT 2 days ago (not counted)
  // - 1 approved production 10 days ago (only in 30d)
  await pool.query(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_url, source_comment_id, source_repo_id, decided_at
     ) VALUES
       ($1, $2, $3, 'uat', 'approved', $4, $5, '900000001', 900000001, 'https://github.com/example-org/repo/pull/1#issuecomment-1001', 1001, 5001, now() - interval '2 days'),
       ($1, $2, $3, 'uat', 'rejected', $4, $5, '900000001', 900000001, 'https://github.com/example-org/repo/pull/1#issuecomment-1002', 1002, 5001, now() - interval '2 days'),
       ($1, $2, $6, 'production', 'approved', $7, $8, '900000002', 900000001, 'https://github.com/example-org/repo/pull/1#issuecomment-1003', 1003, 5001, now() - interval '10 days')`,
    [
      orgAId,
      projAlphaId,
      manifestLatest.id,
      manifestLatest.targetSha,
      manifestLatest.digest,
      manifestOld.id,
      manifestOld.targetSha,
      manifestOld.digest,
    ],
  );

  // Org B data: tasks, failed run, manifest, hotfix, approved production (must NEVER leak to Org A)
  const tB = await insertTask(orgBId, projBId, "IN_REVIEW");
  await insertTerminalRun({
    orgId: orgBId,
    taskId: tB,
    workerId: workerBId,
    status: "FAILED",
    queuedOffsetSec: 300,
    startedOffsetSec: 290,
    finishedOffsetSec: 280,
    errorCode: "org_b_err",
  });
  const manifestB = await insertManifest({
    orgId: orgBId,
    projectId: projBId,
    projectSlug: "proj-port-orgb",
    version: "9.9.9",
    kind: "release_train",
    createdOffsetSec: 100,
  });
  await pool.query(
    `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
     VALUES ($1, $2, 'INC-20261206-099', 'SEV1', $3, 900000004)`,
    [orgBId, projBId, JUSTIFICATION_MARKER],
  );
  await pool.query(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
       pipeline_run_id, approver_github_user_id, source_comment_url, source_comment_id, source_repo_id, decided_at
     ) VALUES
       ($1, $2, $3, 'production', 'approved', $4, $5, '900000099', 900000004, 'https://github.com/example-org/repo/pull/2#issuecomment-2001', 2001, 5002, now() - interval '1 hour')`,
    [orgBId, projBId, manifestB.id, manifestB.targetSha, manifestB.digest],
  );
});

afterAll(async () => {
  if (app) await app.close();
  if (pool) await pool.end();
});

describe("Auth, RBAC, and query validation (P7-04)", () => {
  it("returns 401 without session, 403 for noRole and project_member, 200 for viewer and org_admin", async () => {
    await api().get("/portfolio").expect(401);
    await api().get("/portfolio").set("Cookie", as("noRole")).expect(403);
    await api().get("/portfolio").set("Cookie", as("pmA")).expect(403);
    await api().get("/portfolio").set("Cookie", as("viewerA")).expect(200);
    await api().get("/portfolio").set("Cookie", as("adminA")).expect(200);
  });

  it("returns 422 for invalid window, bad slug, >20 projects, or org/org_id query injection", async () => {
    await api().get("/portfolio?window=1y").set("Cookie", as("viewerA")).expect(422);
    await api().get("/portfolio?window=").set("Cookie", as("viewerA")).expect(422);
    await api().get("/portfolio?project=Invalid_Slug!").set("Cookie", as("viewerA")).expect(422);
    await api().get(`/portfolio?org_id=${orgBId}`).set("Cookie", as("viewerA")).expect(422);
    await api().get("/portfolio?org=org-test-b").set("Cookie", as("viewerA")).expect(422);

    const tooMany = Array.from({ length: 21 }, (_, i) => `project=proj-${String(i + 1).padStart(2, "0")}`).join("&");
    await api().get(`/portfolio?${tooMany}`).set("Cookie", as("viewerA")).expect(422);
  });
});

describe("Portfolio metrics, cross-org isolation, windowing & project filtering (P7-04)", () => {
  it("viewer sees all unarchived projects of Org A sorted by slug, isolated from Org B and archived projects", async () => {
    const res7d = await api().get("/portfolio").set("Cookie", as("viewerA")).expect(200);
    const parsed7d = PortfolioResponseSchema.parse(res7d.body);

    expect(parsed7d.window).toBe("7d");
    const slugs = parsed7d.items.map((i) => i.project.slug);
    expect(slugs).toEqual(["example-project", "proj-port-alpha", "proj-port-beta"]);

    const alpha = parsed7d.items.find((i) => i.project.slug === "proj-port-alpha")!;
    expect(alpha.tasks).toEqual({
      BACKLOG: 0,
      TODO: 1,
      IN_PROGRESS: 1,
      IN_REVIEW: 0,
      DONE: 1,
      CANCELLED: 0,
      total: 3,
    });
    expect(alpha.runs).toEqual({
      finished: 2, // 1 SUCCEEDED + 1 CANCELLED (10d-old FAILED excluded in 7d)
      succeeded: 1,
      failed: 0,
      cancelled: 1,
      interrupted: 0,
      failure_rate: 0,
      active: { queued: 1, running: 1 },
    });
    expect(alpha.releases).toEqual({
      last_train: { train_date: "2026-12-06", train_window: "14:00", state: "manifest_attached" },
      last_manifest: {
        digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
        release_version: "0.1.2",
        created_at: expect.any(String),
      },
      open_hotfixes: 1,
      approvals_in_window: { uat: 1, production: 0 },
    });
    expect(alpha.links).toEqual({
      project: "/projects/proj-port-alpha/tasks",
      tasks: "/tasks?project=proj-port-alpha",
      metrics: "/metrics?window=7d",
      approvals: "/approvals",
    });

    const beta = parsed7d.items.find((i) => i.project.slug === "proj-port-beta")!;
    expect(beta.runs.failure_rate).toBeNull();
    expect(beta.releases.last_train).toBeNull();
    expect(beta.releases.last_manifest).toBeNull();

    // Never leaks canonical_json, logs, summaries, hotfix justification, or Org B data
    const json7d = JSON.stringify(res7d.body);
    expect(json7d).not.toContain(CANONICAL_MARKER);
    expect(json7d).not.toContain("canonical_json");
    expect(json7d).not.toContain(LOG_MARKER);
    expect(json7d).not.toContain(SUMMARY_MARKER);
    expect(json7d).not.toContain(JUSTIFICATION_MARKER);
    expect(json7d).not.toContain("proj-port-orgb");
    expect(json7d).not.toContain("proj-port-archived");
  });

  it("includes 10-day-old finished runs and production approvals in window=30d", async () => {
    const res30d = await api().get("/portfolio?window=30d").set("Cookie", as("viewerA")).expect(200);
    const parsed30d = PortfolioResponseSchema.parse(res30d.body);

    const alpha = parsed30d.items.find((i) => i.project.slug === "proj-port-alpha")!;
    expect(alpha.runs.finished).toBe(3);
    expect(alpha.runs.succeeded).toBe(1);
    expect(alpha.runs.failed).toBe(1);
    expect(alpha.runs.failure_rate).toBe(0.5);
    expect(alpha.releases.approvals_in_window).toEqual({ uat: 1, production: 1 });
  });

  it("filters by requested project slugs and silently ignores unknown, archived, or other-org slugs", async () => {
    const res = await api()
      .get("/portfolio?project=proj-port-beta&project=proj-port-orgb&project=proj-port-archived&project=nonexistent-proj")
      .set("Cookie", as("viewerA"))
      .expect(200);

    const parsed = PortfolioResponseSchema.parse(res.body);
    expect(parsed.items.map((i) => i.project.slug)).toEqual(["proj-port-beta"]);

    const emptyRes = await api()
      .get("/portfolio?project=proj-port-orgb")
      .set("Cookie", as("viewerA"))
      .expect(200);
    expect(emptyRes.body.items).toEqual([]);
  });

  it("isolates Org B from Org A", async () => {
    const resB = await api().get("/portfolio").set("Cookie", as("maintB")).expect(200);
    const parsedB = PortfolioResponseSchema.parse(resB.body);
    expect(parsedB.items.map((i) => i.project.slug)).toEqual(["proj-port-orgb"]);
    expect(parsedB.items[0]!.runs.failed).toBe(1);
    expect(parsedB.items[0]!.runs.failure_rate).toBe(1);
    expect(parsedB.items[0]!.releases.open_hotfixes).toBe(1);
    expect(parsedB.items[0]!.releases.approvals_in_window).toEqual({ uat: 0, production: 1 });
  });
});

describe("Service-level project_assignments defense-in-depth (P7-04)", () => {
  it("restricts non-org-wide roles (project_member) to assigned projects only and silently omits unassigned slugs", async () => {
    const svc = app.get(PortfolioService);

    const scopedAll = await svc.getPortfolio({
      orgId: orgAId,
      userId: pmUserId,
      roles: ["project_member"],
      window: "7d",
      projectSlugs: [],
    });
    expect(scopedAll.items.map((i) => i.project.slug)).toEqual(["proj-port-alpha"]);

    // Requesting an unassigned Org A project must return empty (silent omit, no error)
    const scopedUnassigned = await svc.getPortfolio({
      orgId: orgAId,
      userId: pmUserId,
      roles: ["project_member"],
      window: "7d",
      projectSlugs: ["proj-port-beta"],
    });
    expect(scopedUnassigned.items).toEqual([]);
  });
});
