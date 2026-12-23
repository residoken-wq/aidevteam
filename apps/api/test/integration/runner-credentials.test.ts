import { createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import {
  createPool,
  createRunnerCredential,
  migrateUp,
  revokeRunnerCredential,
  type Pool,
} from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { RunQueue } from "../../src/runs/run-queue.service";
import type { WorkerRunDeps } from "../../src/runs/worker-run.service";
import { testConfig } from "../helpers";
import { setupTwoOrgFixtures, type TwoOrgFixtures } from "../two-org-fixtures";

const ALLOWLIST_ID = 900000201;
const LEGACY_TOKEN = "wkr_FAKE_legacy_shared_token_for_tests_01";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

const fakeDeps: WorkerRunDeps = {
  installationId: 12345,
  tokens: { getToken: async () => "ghs_FAKE_token_0001" },
  github: {
    createPullRequest: async () => ({
      id: 1,
      number: 1,
      title: "Fake PR",
      state: "open",
      draft: true,
      head: { ref: "ai/101-fake-branch", sha: "a".repeat(40) },
      base: { ref: "main", sha: "b".repeat(40) },
      html_url: "https://github.com/example-org/repo/pull/1",
    }),
    getPullRequest: async () => ({
      id: 1,
      number: 1,
      title: "Fake PR",
      state: "open",
      draft: true,
      head: { ref: "ai/101-fake-branch", sha: "a".repeat(40) },
      base: { ref: "main", sha: "b".repeat(40) },
      updated_at: "2026-12-22T00:00:00Z",
      html_url: "https://github.com/example-org/repo/pull/1",
    }),
  },
  proposer: {
    proposePatch: async () => ({
      summary: "Fake patch",
      patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n",
      touchedPaths: ["src/a.ts"],
      notes: [],
    }),
  },
};

const contract: TaskContract = {
  version: 1,
  objective: "Mục tiêu giả",
  acceptanceCriteria: [{ id: "AC-1", text: "Tiêu chí giả" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

let pool: Pool;
let app: INestApplication;
let legacyUnscopedApp: INestApplication;
let legacyAlphaApp: INestApplication;
let fixtures: TwoOrgFixtures;
let alphaToken = "";
let alphaCredId = "";
let betaToken = "";
let betaCredId = "";
let taskCounter = 100;

const api = () => request(app.getHttpServer());

async function queueRemoteRun(orgId: string, projectId: string, workerId: string, userId: string): Promise<string> {
  const num = ++taskCounter;
  const taskId = (
    await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, description, contract, contract_approved_at, contract_approved_by, contract_approved_sha256)
       VALUES ($1, $2, $3, $4, 'Mô tả giả', $5, now(), $6, $7) RETURNING id`,
      [orgId, projectId, num, `Task giả ${num}`, JSON.stringify(contract), userId, canonicalContractSha256(contract)],
    )
  ).rows[0]!.id;
  return (
    await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED') RETURNING id`,
      [orgId, taskId, workerId],
    )
  ).rows[0]!.id;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("CREATE SCHEMA IF NOT EXISTS public");
  await migrateUp(pool);

  fixtures = await setupTwoOrgFixtures(pool);
  await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Học viên Test 01')", [ALLOWLIST_ID]);

  app = await createApp({
    config: testConfig({
      workerApi: {
        enabled: true,
        tokenSha256: [sha256(LEGACY_TOKEN)],
        legacyTokenOrg: null,
        globalMaxConcurrency: 3,
        leaseMs: 120_000,
        heartbeatMs: 40_000,
        coding: {
          enabled: true,
          publishEnabled: true,
          appId: 1,
          installationId: 12345,
          privateKeyFile: null,
        },
      },
    }),
    pool,
    githubClient: noGithub,
    workerRunDeps: fakeDeps,
  });
  await app.init();

  legacyUnscopedApp = app;

  legacyAlphaApp = await createApp({
    config: testConfig({
      workerApi: {
        enabled: true,
        tokenSha256: [sha256(LEGACY_TOKEN)],
        legacyTokenOrg: fixtures.alpha.orgSlug,
        globalMaxConcurrency: 3,
        leaseMs: 120_000,
        heartbeatMs: 40_000,
        coding: {
          enabled: true,
          publishEnabled: true,
          appId: 1,
          installationId: 12345,
          privateKeyFile: null,
        },
      },
    }),
    pool,
    githubClient: noGithub,
    workerRunDeps: fakeDeps,
  });
  await legacyAlphaApp.init();
});

beforeEach(async () => {
  await pool.query("DELETE FROM run_patch_proposals");
  await pool.query("DELETE FROM agent_runs");
  await pool.query("DELETE FROM worker_instances");
  await pool.query("DELETE FROM runner_credentials");

  const alphaCred = await createRunnerCredential(pool, {
    orgSlug: fixtures.alpha.orgSlug,
    label: "alpha-runner-cred",
    expiresDays: 30,
    githubUserId: ALLOWLIST_ID,
    maxConcurrency: 2,
  });
  alphaToken = alphaCred.token;
  alphaCredId = alphaCred.id;

  const betaCred = await createRunnerCredential(pool, {
    orgSlug: fixtures.beta.orgSlug,
    label: "beta-runner-cred",
    expiresDays: 30,
    githubUserId: ALLOWLIST_ID,
    maxConcurrency: 2,
  });
  betaToken = betaCred.token;
  betaCredId = betaCred.id;
});

afterAll(async () => {
  await legacyAlphaApp?.close();
  await app?.close();
  await pool?.end();
});

describe("Per-org runner credentials (MO-04 / ADR-009 §5)", () => {
  it("registers worker_instances with org_id and runner_credential_id, and never leaks plaintext token", async () => {
    const reg = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ label: "alpha-node-1", maxConcurrency: 2 })
      .expect(201);

    const row = await pool.query<{ org_id: string | null; runner_credential_id: string | null }>(
      "SELECT org_id, runner_credential_id FROM worker_instances WHERE id = $1",
      [reg.body.instanceId],
    );
    expect(row.rows[0]).toEqual({
      org_id: fixtures.alpha.orgId,
      runner_credential_id: alphaCredId,
    });

    const audits = await pool.query<{ metadata: Record<string, unknown> }>("SELECT metadata FROM audit_events");
    for (const a of audits.rows) {
      expect(JSON.stringify(a.metadata)).not.toContain(alphaToken);
    }
  });

  it("returns 404 on cross-org callbacks (heartbeat, stop, claim, complete, repo-token, propose-patch, pull-request)", async () => {
    const alphaReg = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ label: "alpha-node", maxConcurrency: 1 })
      .expect(201);
    const alphaInst = alphaReg.body.instanceId as string;

    const betaReg = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({ label: "beta-node", maxConcurrency: 1 })
      .expect(201);
    const betaInst = betaReg.body.instanceId as string;

    const betaRunId = await queueRemoteRun(
      fixtures.beta.orgId,
      fixtures.beta.projectId,
      fixtures.beta.workerId,
      fixtures.beta.userId,
    );
    const claimed = await api()
      .post(`/worker-api/v1/instances/${betaInst}/claim`)
      .set("Authorization", `Bearer ${betaToken}`)
      .expect(200);
    expect(claimed.body.run.runId).toBe(betaRunId);
    const claimToken = claimed.body.run.claimToken as string;

    // Alpha credential hitting Beta instance or Beta run -> 404
    await api()
      .post(`/worker-api/v1/instances/${betaInst}/claim`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .expect(404);
    await api()
      .post(`/worker-api/v1/instances/${betaInst}/heartbeat`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ runs: [] })
      .expect(404);
    await api()
      .post(`/worker-api/v1/instances/${betaInst}/stop`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/complete`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ instanceId: alphaInst, claimToken, status: "SUCCEEDED", summary: "x", log: "y" })
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/repo-token`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ instanceId: alphaInst, claimToken, purpose: "fetch" })
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/propose-patch`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ instanceId: alphaInst, claimToken, files: [{ path: "src/a.ts", content: "x" }] })
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/pull-request`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ instanceId: alphaInst, claimToken, branch: "ai/101-fake-branch", headSha: "a".repeat(40), summary: "x" })
      .expect(404);
  });

  it("rejects revoked or expired credentials with 401 immediately on next request", async () => {
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ label: "alpha-before-revoke", maxConcurrency: 1 })
      .expect(201);

    await revokeRunnerCredential(pool, { credentialId: alphaCredId, githubUserId: ALLOWLIST_ID });

    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ label: "alpha-after-revoke", maxConcurrency: 1 })
      .expect(401);

    // Expire Beta credential
    await pool.query("UPDATE runner_credentials SET expires_at = now() - interval '1 second' WHERE id = $1", [betaCredId]);
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({ label: "beta-after-expire", maxConcurrency: 1 })
      .expect(401);
  });

  it("enforces per-org cap (2) and global VPS cap (3) in claim transaction", async () => {
    const alphaReg = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${alphaToken}`)
      .send({ label: "alpha-cap", maxConcurrency: 4 })
      .expect(201);
    const alphaInst = alphaReg.body.instanceId as string;

    const betaReg = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${betaToken}`)
      .send({ label: "beta-cap", maxConcurrency: 4 })
      .expect(201);
    const betaInst = betaReg.body.instanceId as string;

    const a1 = await queueRemoteRun(fixtures.alpha.orgId, fixtures.alpha.projectId, fixtures.alpha.workerId, fixtures.alpha.userId);
    const a2 = await queueRemoteRun(fixtures.alpha.orgId, fixtures.alpha.projectId, fixtures.alpha.workerId, fixtures.alpha.userId);
    await queueRemoteRun(fixtures.alpha.orgId, fixtures.alpha.projectId, fixtures.alpha.workerId, fixtures.alpha.userId);

    const b1 = await queueRemoteRun(fixtures.beta.orgId, fixtures.beta.projectId, fixtures.beta.workerId, fixtures.beta.userId);
    await queueRemoteRun(fixtures.beta.orgId, fixtures.beta.projectId, fixtures.beta.workerId, fixtures.beta.userId);

    // Alpha claims 2 (hits org cap 2 even though instance maxConcurrency is 4)
    expect((await api().post(`/worker-api/v1/instances/${alphaInst}/claim`).set("Authorization", `Bearer ${alphaToken}`).expect(200)).body.run.runId).toBe(a1);
    expect((await api().post(`/worker-api/v1/instances/${alphaInst}/claim`).set("Authorization", `Bearer ${alphaToken}`).expect(200)).body.run.runId).toBe(a2);
    expect((await api().post(`/worker-api/v1/instances/${alphaInst}/claim`).set("Authorization", `Bearer ${alphaToken}`).expect(200)).body).toEqual({ run: null });

    // Beta claims 1 (global active = 3)
    expect((await api().post(`/worker-api/v1/instances/${betaInst}/claim`).set("Authorization", `Bearer ${betaToken}`).expect(200)).body.run.runId).toBe(b1);
    // Global VPS cap = 3 reached -> Beta cannot claim a 2nd run
    expect((await api().post(`/worker-api/v1/instances/${betaInst}/claim`).set("Authorization", `Bearer ${betaToken}`).expect(200)).body).toEqual({ run: null });
  });

  it("fails closed (401) for legacy WORKER_API_TOKEN_SHA256 when WORKER_API_LEGACY_TOKEN_ORG is missing", async () => {
    await request(legacyUnscopedApp.getHttpServer())
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${LEGACY_TOKEN}`)
      .send({ label: "legacy-runner", maxConcurrency: 1 })
      .expect(401);
  });

  it("binds the legacy shared token to WORKER_API_LEGACY_TOKEN_ORG: registers in that org and only claims its runs", async () => {
    const legacy = () => request(legacyAlphaApp.getHttpServer());
    const reg = await legacy()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${LEGACY_TOKEN}`)
      .send({ label: "legacy-alpha", maxConcurrency: 2 })
      .expect(201);
    const inst = reg.body.instanceId as string;
    const row = await pool.query<{ org_id: string; runner_credential_id: string | null }>(
      "SELECT org_id, runner_credential_id FROM worker_instances WHERE id = $1",
      [inst],
    );
    expect(row.rows[0]).toEqual({ org_id: fixtures.alpha.orgId, runner_credential_id: null });

    const betaRun = await queueRemoteRun(fixtures.beta.orgId, fixtures.beta.projectId, fixtures.beta.workerId, fixtures.beta.userId);
    const alphaRun = await queueRemoteRun(fixtures.alpha.orgId, fixtures.alpha.projectId, fixtures.alpha.workerId, fixtures.alpha.userId);
    const claimed = await legacy()
      .post(`/worker-api/v1/instances/${inst}/claim`)
      .set("Authorization", `Bearer ${LEGACY_TOKEN}`)
      .expect(200);
    expect(claimed.body.run.runId).toBe(alphaRun);
    const again = await legacy()
      .post(`/worker-api/v1/instances/${inst}/claim`)
      .set("Authorization", `Bearer ${LEGACY_TOKEN}`)
      .expect(200);
    expect(again.body).toEqual({ run: null });
    const betaStatus = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [betaRun]);
    expect(betaStatus.rows[0]!.status).toBe("QUEUED");
  });

  it("lets the legacy token adopt an instance registered before 0051 (org_id NULL); a per-org credential cannot", async () => {
    const legacy = () => request(legacyAlphaApp.getHttpServer());
    const pre = (
      await pool.query<{ id: string }>(
        `INSERT INTO worker_instances (label, max_concurrency, started_at, last_heartbeat_at)
         VALUES ('remote:pre-0051', 1, now(), now()) RETURNING id`,
      )
    ).rows[0]!.id;
    const pre2 = (
      await pool.query<{ id: string }>(
        `INSERT INTO worker_instances (label, max_concurrency, started_at, last_heartbeat_at)
         VALUES ('remote:pre-0051-b', 1, now(), now()) RETURNING id`,
      )
    ).rows[0]!.id;

    // A per-org credential never adopts an org-less instance.
    await api()
      .post(`/worker-api/v1/instances/${pre2}/heartbeat`)
      .set("Authorization", `Bearer ${betaToken}`)
      .send({ runs: [] })
      .expect(404);
    const stillNull = await pool.query<{ org_id: string | null }>("SELECT org_id FROM worker_instances WHERE id = $1", [pre2]);
    expect(stillNull.rows[0]!.org_id).toBeNull();

    // The legacy token (bound to Alpha) keeps the running runner alive after deploy.
    await legacy()
      .post(`/worker-api/v1/instances/${pre}/heartbeat`)
      .set("Authorization", `Bearer ${LEGACY_TOKEN}`)
      .send({ runs: [] })
      .expect(200);
    const adopted = await pool.query<{ org_id: string | null }>("SELECT org_id FROM worker_instances WHERE id = $1", [pre]);
    expect(adopted.rows[0]!.org_id).toBe(fixtures.alpha.orgId);

    // Once adopted by Alpha, Beta credential still gets 404.
    await api()
      .post(`/worker-api/v1/instances/${pre}/heartbeat`)
      .set("Authorization", `Bearer ${betaToken}`)
      .send({ runs: [] })
      .expect(404);
  });

  it("keeps two orgs with identical worker slugs completely isolated", async () => {
    const sharedSlug = "shared-remote-worker";
    const alphaW = (
      await pool.query<{ id: string }>(
        `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
         VALUES ($1, $2, 'Shared Worker A', 'remote_coding', '/srv/workers/shared-a', true) RETURNING id`,
        [fixtures.alpha.orgId, sharedSlug],
      )
    ).rows[0]!.id;
    const betaW = (
      await pool.query<{ id: string }>(
        `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
         VALUES ($1, $2, 'Shared Worker B', 'remote_coding', '/srv/workers/shared-b', true) RETURNING id`,
        [fixtures.beta.orgId, sharedSlug],
      )
    ).rows[0]!.id;

    const alphaRun = await queueRemoteRun(fixtures.alpha.orgId, fixtures.alpha.projectId, alphaW, fixtures.alpha.userId);
    const betaRun = await queueRemoteRun(fixtures.beta.orgId, fixtures.beta.projectId, betaW, fixtures.beta.userId);

    const alphaInst = (
      await api()
        .post("/worker-api/v1/instances")
        .set("Authorization", `Bearer ${alphaToken}`)
        .send({ label: "alpha-shared", maxConcurrency: 1 })
        .expect(201)
    ).body.instanceId as string;
    const betaInst = (
      await api()
        .post("/worker-api/v1/instances")
        .set("Authorization", `Bearer ${betaToken}`)
        .send({ label: "beta-shared", maxConcurrency: 1 })
        .expect(201)
    ).body.instanceId as string;

    const alphaClaim = await api()
      .post(`/worker-api/v1/instances/${alphaInst}/claim`)
      .set("Authorization", `Bearer ${alphaToken}`)
      .expect(200);
    expect(alphaClaim.body.run.runId).toBe(alphaRun);

    const betaClaim = await api()
      .post(`/worker-api/v1/instances/${betaInst}/claim`)
      .set("Authorization", `Bearer ${betaToken}`)
      .expect(200);
    expect(betaClaim.body.run.runId).toBe(betaRun);
  });

  it("returns 401 and blocks completion when credential is revoked mid-lease, then lets lease expire via reaper (ADR-009 §5)", async () => {
    const shortLeaseApp = await createApp({
      config: testConfig({
        workerApi: {
          enabled: true,
          tokenSha256: [],
          legacyTokenOrg: null,
          globalMaxConcurrency: 3,
          leaseMs: 150,
          heartbeatMs: 50,
          coding: {
            enabled: true,
            publishEnabled: false,
            appId: null,
            installationId: null,
            privateKeyFile: null,
          },
        },
      }),
      pool,
      githubClient: noGithub,
      workerRunDeps: null,
    });
    await shortLeaseApp.init();

    try {
      const shortApi = () => request(shortLeaseApp.getHttpServer());
      const reg = await shortApi()
        .post("/worker-api/v1/instances")
        .set("Authorization", `Bearer ${alphaToken}`)
        .send({ label: "alpha-short-lease", maxConcurrency: 1 })
        .expect(201);
      const instId = reg.body.instanceId as string;

      const runId = await queueRemoteRun(
        fixtures.alpha.orgId,
        fixtures.alpha.projectId,
        fixtures.alpha.workerId,
        fixtures.alpha.userId,
      );

      const claimed = await shortApi()
        .post(`/worker-api/v1/instances/${instId}/claim`)
        .set("Authorization", `Bearer ${alphaToken}`)
        .expect(200);
      expect(claimed.body.run.runId).toBe(runId);
      const claimToken = claimed.body.run.claimToken as string;

      // Revoke the credential while the runner holds an active lease
      await revokeRunnerCredential(pool, { credentialId: alphaCredId, githubUserId: ALLOWLIST_ID });

      // Next request (heartbeat + complete) returns 401; run must NOT be completed
      await shortApi()
        .post(`/worker-api/v1/instances/${instId}/heartbeat`)
        .set("Authorization", `Bearer ${alphaToken}`)
        .send({ runs: [{ runId, claimToken }] })
        .expect(401);

      await shortApi()
        .post(`/worker-api/v1/runs/${runId}/complete`)
        .set("Authorization", `Bearer ${alphaToken}`)
        .send({
          instanceId: instId,
          claimToken,
          status: "SUCCEEDED",
          summary: "should be rejected after revoke",
          log: "rejected",
        })
        .expect(401);

      const stillRunning = await pool.query<{ status: string; finished_at: Date | null }>(
        "SELECT status, finished_at FROM agent_runs WHERE id = $1",
        [runId],
      );
      expect(stillRunning.rows[0]).toEqual({ status: "RUNNING", finished_at: null });

      // Short lease (150ms) expires via existing reaper mechanism without long sleeps
      const queue = new RunQueue(pool);
      let reaped: Awaited<ReturnType<RunQueue["reapExpiredRuns"]>> = [];
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        reaped = await queue.reapExpiredRuns();
        if (reaped.some((r) => r.id === runId)) break;
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(reaped.some((r) => r.id === runId)).toBe(true);

      const afterExpire = await pool.query<{ status: string; error_code: string | null; finished_at: Date | null }>(
        "SELECT status, error_code, finished_at FROM agent_runs WHERE id = $1",
        [runId],
      );
      expect(afterExpire.rows[0]!.status).toBe("INTERRUPTED");
      expect(afterExpire.rows[0]!.error_code).toBe("lease_expired");
      expect(afterExpire.rows[0]!.finished_at).not.toBeNull();
    } finally {
      await shortLeaseApp.close();
    }
  });
});
