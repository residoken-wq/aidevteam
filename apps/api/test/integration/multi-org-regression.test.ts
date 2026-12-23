import { createHash, createHmac, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { computeKbContentSha256 } from "@aidevteam/contracts";
import { createPool, migrateUp, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import type { InstallationRepoSyncClient } from "../../src/github/installation-repo-sync.service";
import { ManagerError } from "../../src/manager/errors";
import { reserveProviderBudget } from "../../src/providers/budget";
import {
  resolveCodingProviderKey,
  resolveProviderAccountSecret,
} from "../../src/providers/provider-secret-resolver";
import { testConfig } from "../helpers";
import {
  createSessionCookie,
  setupTwoOrgFixtures,
  type TwoOrgFixtures,
} from "../two-org-fixtures";

const ORIGIN = "https://cc.example.com";
const WEBHOOK_SECRET = "fake-webhook-secret-for-mo07-regression-tests";
const WEBHOOK_APP_ID = 990077;

const ALPHA_RUNNER_TOKEN = "wkr_FAKE_alpha_runner_token_mo04_0001";
const BETA_RUNNER_TOKEN = "wkr_FAKE_beta_runner_token_mo04_0002";
const REVOKED_RUNNER_TOKEN = "wkr_FAKE_revoked_runner_token_mo04_0003";
const EXPIRED_RUNNER_TOKEN = "wkr_FAKE_expired_runner_token_mo04_0004";
const LEGACY_SHARED_TOKEN = "wkr_FAKE_legacy_shared_token_mo04_0005";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function signGithubPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

let pool: Pool;
let app: INestApplication;
let fixtures: TwoOrgFixtures;
let alphaCookie = "";
let betaCookie = "";

const api = () => request(app.getHttpServer());

async function insertRunnerCredential(opts: {
  orgId: string;
  label: string;
  token: string;
  maxConcurrency: number;
  expiresAtSql?: string;
  revokedAtSql?: string;
}): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO runner_credentials (
       org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at, revoked_at
     ) VALUES (
       $1, $2, $3, $4, 900000101,
       ${opts.expiresAtSql ?? "now() + interval '30 days'"},
       ${opts.revokedAtSql ?? "NULL"}
     )
     RETURNING id`,
    [opts.orgId, opts.label, sha256(opts.token), opts.maxConcurrency],
  );
  return res.rows[0]!.id;
}

async function createQueuedTaskAndRun(opts: {
  orgId: string;
  projectId: string;
  workerId: string;
  userId: string;
  taskNumber: number;
  title: string;
}): Promise<{ taskId: string; runId: string }> {
  const taskRes = await pool.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title, description, status)
     VALUES ($1, $2, $3, $4, 'Fake regression task', 'BACKLOG')
     RETURNING id`,
    [opts.orgId, opts.projectId, opts.taskNumber, opts.title],
  );
  const taskId = taskRes.rows[0]!.id;
  const runRes = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status, created_by_user_id)
     VALUES ($1, $2, $3, 'QUEUED', $4)
     RETURNING id`,
    [opts.orgId, taskId, opts.workerId, opts.userId],
  );
  return { taskId, runId: runRes.rows[0]!.id };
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

  fixtures = await setupTwoOrgFixtures(pool);
  alphaCookie = await createSessionCookie(pool, fixtures.alpha.userId, fixtures.alpha.orgId);
  betaCookie = await createSessionCookie(pool, fixtures.beta.userId, fixtures.beta.orgId);

  app = await createApp({
    config: testConfig({
      githubWebhook: {
        enabled: true,
        secret: WEBHOOK_SECRET,
        appId: WEBHOOK_APP_ID,
      },
      workerApi: {
        enabled: true,
        tokenSha256: [sha256(LEGACY_SHARED_TOKEN)],
        legacyTokenOrg: null,
        globalMaxConcurrency: 3,
        leaseMs: 120_000,
        heartbeatMs: 40_000,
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
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("MO-04 / ADR-009 §5: Runner credentials, org isolation, revocation, caps, legacy token", () => {
  let alphaCredId = "";
  let betaCredId = "";
  let alphaInstanceId = "";
  let betaInstanceId = "";
  let betaRunId = "";
  let betaClaimToken = "";

  beforeAll(async () => {
    alphaCredId = await insertRunnerCredential({
      orgId: fixtures.alpha.orgId,
      label: "alpha-runner-cred",
      token: ALPHA_RUNNER_TOKEN,
      maxConcurrency: 2,
    });
    betaCredId = await insertRunnerCredential({
      orgId: fixtures.beta.orgId,
      label: "beta-runner-cred",
      token: BETA_RUNNER_TOKEN,
      maxConcurrency: 2,
    });
    await insertRunnerCredential({
      orgId: fixtures.alpha.orgId,
      label: "alpha-revoked-cred",
      token: REVOKED_RUNNER_TOKEN,
      maxConcurrency: 1,
      revokedAtSql: "now() - interval '1 minute'",
    });
    await insertRunnerCredential({
      orgId: fixtures.alpha.orgId,
      label: "alpha-expired-cred",
      token: EXPIRED_RUNNER_TOKEN,
      maxConcurrency: 1,
      expiresAtSql: "now() - interval '1 minute'",
    });

    const regAlpha = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ label: "alpha-inst-1", maxConcurrency: 4 })
      .expect(201);
    alphaInstanceId = regAlpha.body.instanceId as string;

    const regBeta = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({ label: "beta-inst-1", maxConcurrency: 4 })
      .expect(201);
    betaInstanceId = regBeta.body.instanceId as string;
  });

  it("MO-04 / ADR-009 §5: Alpha runner credential cannot claim Beta run", async () => {
    const dispatchBeta = await api()
      .post(`/projects/${fixtures.beta.projectSlug}/tasks/${fixtures.beta.taskNumber}/dispatch`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ workerSlug: fixtures.beta.workerSlug })
      .expect(201);
    betaRunId = dispatchBeta.body.id as string;

    const alphaClaim = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(200);
    expect(alphaClaim.body).toEqual({ run: null });

    const betaClaim = await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/claim`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .expect(200);
    expect(betaClaim.body.run).not.toBeNull();
    expect(betaClaim.body.run.runId).toBe(betaRunId);
    betaClaimToken = betaClaim.body.run.claimToken as string;
  });

  it("MO-04 / ADR-009 §5: Alpha callbacks (claim, stop, heartbeat, complete, repoToken, proposePatch, pullRequest) on Beta run/instance return 404 or do not renew, and write org-Alpha audit without Beta data or tokens", async () => {
    const maxAuditBefore = (
      await pool.query<{ id: string }>("SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_events")
    ).rows[0]!.id;

    // Claim targeting Beta's instanceId -> 404
    await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(404);

    // Stop targeting Beta's instanceId -> 404
    await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/stop`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(404);

    // Heartbeat targeting Beta's instanceId -> 404
    await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/heartbeat`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ runs: [{ runId: betaRunId, claimToken: betaClaimToken }] })
      .expect(404);

    // Heartbeat from Alpha's own instanceId passing Beta's runId -> never renews Beta's run
    const hbOwn = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/heartbeat`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ runs: [{ runId: betaRunId, claimToken: betaClaimToken }] })
      .expect(200);
    expect(hbOwn.body).toEqual({ renewed: [], lost: [betaRunId] });

    // complete -> 404
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/complete`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: alphaInstanceId,
        claimToken: betaClaimToken,
        status: "SUCCEEDED",
        summary: "cross-org complete attempt",
      })
      .expect(404);

    // repo-token -> 404
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/repo-token`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: alphaInstanceId,
        claimToken: betaClaimToken,
        purpose: "fetch",
      })
      .expect(404);

    // propose-patch -> 404
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/propose-patch`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: alphaInstanceId,
        claimToken: betaClaimToken,
        files: [{ path: "src/index.ts", content: "// fake" }],
      })
      .expect(404);

    // pull-request -> 404
    await api()
      .post(`/worker-api/v1/runs/${betaRunId}/pull-request`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: alphaInstanceId,
        claimToken: betaClaimToken,
        branch: "ai/cross-org",
        headSha: "0".repeat(40),
        summary: "cross-org PR attempt",
      })
      .expect(404);

    // ADR-009 §5 / T04: every 404 cross-org denial is audited under Alpha org without Beta data or tokens
    const deniedAudits = await pool.query<{
      org_id: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      metadata: Record<string, unknown>;
    }>(
      `SELECT org_id, action, target_type, target_id, metadata
         FROM audit_events
        WHERE id > $1::bigint
          AND action = 'worker_api.cross_org_denied'
        ORDER BY id`,
      [maxAuditBefore],
    );
    expect(deniedAudits.rows).toHaveLength(7);
    for (const row of deniedAudits.rows) {
      expect(row.org_id).toBe(fixtures.alpha.orgId);
      const serialized = JSON.stringify(row);
      for (const forbidden of [
        ALPHA_RUNNER_TOKEN,
        BETA_RUNNER_TOKEN,
        betaClaimToken,
        fixtures.beta.orgId,
        fixtures.beta.orgSlug,
        fixtures.beta.projectId,
        fixtures.beta.userId,
        betaRunId,
        betaInstanceId,
        "Beta Test Org",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }
  });

  it("MO-04 / ADR-009 §5: Revoked or expired runner credential gets 401 immediately", async () => {
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${REVOKED_RUNNER_TOKEN}`)
      .send({ label: "revoked-inst", maxConcurrency: 1 })
      .expect(401);

    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${EXPIRED_RUNNER_TOKEN}`)
      .send({ label: "expired-inst", maxConcurrency: 1 })
      .expect(401);

    // Revoke an active credential and verify its next request returns 401
    const tempToken = "wkr_FAKE_temp_revoke_token_mo04_0009";
    const tempCredId = await insertRunnerCredential({
      orgId: fixtures.alpha.orgId,
      label: "alpha-temp-cred",
      token: tempToken,
      maxConcurrency: 1,
    });
    const regTemp = await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${tempToken}`)
      .send({ label: "temp-inst", maxConcurrency: 1 })
      .expect(201);
    await pool.query("UPDATE runner_credentials SET revoked_at = now() WHERE id = $1", [tempCredId]);

    await api()
      .post(`/worker-api/v1/instances/${regTemp.body.instanceId}/claim`)
      .set("Authorization", `Bearer ${tempToken}`)
      .expect(401);
  });

  it("MO-04 / ADR-009 §5: Org concurrency cap (2) and VPS global cap (3) block further claims", async () => {
    // Currently Beta has 1 RUNNING run (betaRunId). Alpha has 0.
    // Queue 3 runs for Alpha and 2 runs for Beta.
    const a1 = await createQueuedTaskAndRun({
      orgId: fixtures.alpha.orgId,
      projectId: fixtures.alpha.projectId,
      workerId: fixtures.alpha.workerId,
      userId: fixtures.alpha.userId,
      taskNumber: 101,
      title: "Alpha cap run 1",
    });
    const a2 = await createQueuedTaskAndRun({
      orgId: fixtures.alpha.orgId,
      projectId: fixtures.alpha.projectId,
      workerId: fixtures.alpha.workerId,
      userId: fixtures.alpha.userId,
      taskNumber: 102,
      title: "Alpha cap run 2",
    });
    const a3 = await createQueuedTaskAndRun({
      orgId: fixtures.alpha.orgId,
      projectId: fixtures.alpha.projectId,
      workerId: fixtures.alpha.workerId,
      userId: fixtures.alpha.userId,
      taskNumber: 103,
      title: "Alpha cap run 3",
    });
    const b2 = await createQueuedTaskAndRun({
      orgId: fixtures.beta.orgId,
      projectId: fixtures.beta.projectId,
      workerId: fixtures.beta.workerId,
      userId: fixtures.beta.userId,
      taskNumber: 104,
      title: "Beta cap run 2",
    });

    // Alpha claims 2 runs -> succeeds up to org cap (2)
    const c1 = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(200);
    expect(c1.body.run.runId).toBe(a1.runId);

    const c2 = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(200);
    expect(c2.body.run.runId).toBe(a2.runId);

    // Alpha 3rd claim is blocked by org cap (2) AND global cap (1 Beta + 2 Alpha = 3)
    const c3 = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .expect(200);
    expect(c3.body).toEqual({ run: null });

    // Beta only has 1 running run (< org cap 2), but global VPS cap is 3 (2 Alpha + 1 Beta) -> blocked!
    const bClaimBlocked = await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/claim`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .expect(200);
    expect(bClaimBlocked.body).toEqual({ run: null });

    // Clean up running/queued runs so later tests have a clean queue
    await pool.query(
      `UPDATE agent_runs SET status = 'SUCCEEDED', finished_at = now()
        WHERE id = ANY($1::uuid[]) AND status = 'RUNNING'`,
      [[betaRunId, a1.runId, a2.runId, a3.runId, b2.runId]],
    );
    await pool.query(
      `UPDATE agent_runs SET status = 'CANCELLED', finished_at = now()
        WHERE id = ANY($1::uuid[]) AND status = 'QUEUED'`,
      [[betaRunId, a1.runId, a2.runId, a3.runId, b2.runId]],
    );
    expect(alphaCredId).toBeTruthy();
    expect(betaCredId).toBeTruthy();
  });

  it("MO-04 / ADR-009 §5: Legacy shared token without WORKER_API_LEGACY_TOKEN_ORG returns 401", async () => {
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${LEGACY_SHARED_TOKEN}`)
      .send({ label: "legacy-inst", maxConcurrency: 1 })
      .expect(401);
  });
});

describe("MO-05: Org-scoped & provider-account-scoped budget isolation", () => {
  let alphaAcctId = "";
  let betaAcctId = "";

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO org_budgets (org_id, provider, monthly_budget_usd_micros)
       VALUES ($1, 'anthropic', 10000000), ($2, 'anthropic', 10000000)
       ON CONFLICT (org_id, provider) DO UPDATE SET monthly_budget_usd_micros = EXCLUDED.monthly_budget_usd_micros`,
      [fixtures.alpha.orgId, fixtures.beta.orgId],
    );

    const alphaAcctRes = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (
         org_id, slug, name, provider, monthly_budget_usd, license_status, created_by_user_id
       ) VALUES ($1, 'shared-anthropic', 'Shared Anthropic', 'anthropic', 5.00, 'approved', $2)
       RETURNING id`,
      [fixtures.alpha.orgId, fixtures.alpha.userId],
    );
    alphaAcctId = alphaAcctRes.rows[0]!.id;

    const betaAcctRes = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (
         org_id, slug, name, provider, monthly_budget_usd, license_status, created_by_user_id
       ) VALUES ($1, 'shared-anthropic', 'Shared Anthropic', 'anthropic', 5.00, 'approved', $2)
       RETURNING id`,
      [fixtures.beta.orgId, fixtures.beta.userId],
    );
    betaAcctId = betaAcctRes.rows[0]!.id;
  });

  it("MO-05: Alpha spending does not reduce Beta org budget or Beta same-named account quota", async () => {
    // Alpha spends $4.80 on its 'shared-anthropic' account (account cap $5.00, org cap $10.00)
    await pool.query(
      `INSERT INTO provider_usage (
         org_id, provider, provider_account_id, model, purpose, status, reserved_usd_micros, cost_usd_micros, finished_at
       ) VALUES ($1, 'anthropic', $2, 'claude-sonnet-4-20250514', 'coding_patch', 'completed', 4800000, 4800000, now())`,
      [fixtures.alpha.orgId, alphaAcctId],
    );

    // Alpha trying to reserve $0.50 on its account exceeds $5.00 account cap
    const alphaOverAcct = await reserveProviderBudget(pool, {
      orgId: fixtures.alpha.orgId,
      provider: "anthropic",
      providerAccountId: alphaAcctId,
      model: "claude-sonnet-4-20250514",
      purpose: "coding_patch",
      reserveUsdMicros: 500_000,
      monthlyBudgetUsd: 100,
    });
    expect(alphaOverAcct).toEqual({
      budgetExceeded: true,
      usageId: null,
      reason: "account_budget_exceeded",
    });

    // Beta's same-named 'shared-anthropic' account still has its full $5.00 cap
    const betaOk = await reserveProviderBudget(pool, {
      orgId: fixtures.beta.orgId,
      provider: "anthropic",
      providerAccountId: betaAcctId,
      model: "claude-sonnet-4-20250514",
      purpose: "coding_patch",
      reserveUsdMicros: 500_000,
      monthlyBudgetUsd: 100,
    });
    expect(betaOk.budgetExceeded).toBe(false);
    expect(betaOk.usageId).not.toBeNull();
  });

  it("MO-05: Concurrent budget reservations across Alpha and Beta never exceed each org's limit", async () => {
    // Use an isolated future month so prior append-only usage in the current month does not skew math.
    const now = new Date();
    const isolatedMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 15));

    const alphaCalls = Array.from({ length: 5 }, (_, i) =>
      reserveProviderBudget(pool, {
        orgId: fixtures.alpha.orgId,
        provider: "anthropic",
        model: "claude-sonnet-4-20250514",
        purpose: "manager_plan",
        reserveUsdMicros: 3_000_000, // 5 * $3 = $15 > $10 limit -> at most 3 succeed ($9)
        monthlyBudgetUsd: 100,
        idempotencyKey: `mo05-alpha-conc-${i}`,
        now: isolatedMonth,
      }),
    );
    const betaCalls = Array.from({ length: 5 }, (_, i) =>
      reserveProviderBudget(pool, {
        orgId: fixtures.beta.orgId,
        provider: "anthropic",
        model: "claude-sonnet-4-20250514",
        purpose: "manager_plan",
        reserveUsdMicros: 3_000_000,
        monthlyBudgetUsd: 100,
        idempotencyKey: `mo05-beta-conc-${i}`,
        now: isolatedMonth,
      }),
    );

    const [alphaResults, betaResults] = await Promise.all([
      Promise.all(alphaCalls),
      Promise.all(betaCalls),
    ]);

    expect(alphaResults.filter((r) => !r.budgetExceeded)).toHaveLength(3);
    expect(alphaResults.filter((r) => r.budgetExceeded)).toHaveLength(2);
    expect(betaResults.filter((r) => !r.budgetExceeded)).toHaveLength(3);
    expect(betaResults.filter((r) => r.budgetExceeded)).toHaveLength(2);
  });
});

describe("MO-06 / MO-06b: Provider secret_ref isolation and org API redaction", () => {
  const betaSecretSlug = "beta-secret-acct";
  const betaSecretRef = "env:AIDEV_SECRET_ANTHROPIC_BETA_MO06";
  const betaFakeKey = "sk-ant-FAKE-beta-key-mo06-never-real";
  let betaAcctId = "";

  beforeAll(async () => {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO provider_accounts (
         org_id, slug, name, provider, secret_ref, license_status, created_by_user_id
       ) VALUES ($1, $2, 'Beta Secret Account', 'anthropic', $3, 'approved', $4)
       RETURNING id`,
      [fixtures.beta.orgId, betaSecretSlug, betaSecretRef, fixtures.beta.userId],
    );
    betaAcctId = res.rows[0]!.id;
  });

  it("MO-06: Alpha cannot resolve key using Beta's provider_account_id or secret_ref", async () => {
    const env = { AIDEV_SECRET_ANTHROPIC_BETA_MO06: betaFakeKey };

    // Beta resolves its own account key
    const betaResolved = await resolveProviderAccountSecret(pool, fixtures.beta.orgId, betaAcctId, {
      env,
    });
    expect(betaResolved).toEqual({
      ok: true,
      apiKey: betaFakeKey,
      providerAccountId: betaAcctId,
    });

    // Alpha fails closed when passing Beta's account ID
    const alphaResolved = await resolveProviderAccountSecret(
      pool,
      fixtures.alpha.orgId,
      betaAcctId,
      { env },
    );
    expect(alphaResolved).toEqual({
      ok: false,
      code: "provider_key_unavailable",
      reason: "account_not_found",
    });

    // resolveCodingProviderKey does not fall back to default key for non-default org
    await expect(
      resolveCodingProviderKey(
        pool,
        {
          orgId: fixtures.alpha.orgId,
          providerAccountId: betaAcctId,
          defaultApiKey: "sk-ant-FAKE-default-key",
          defaultBudgetOrg: "some-other-default-org",
        },
        { env },
      ),
    ).rejects.toThrow(ManagerError);
  });

  it("MO-06b: Org API returns secretRefStatus only, never secret_ref value; sending secretRef returns 422", async () => {
    const betaList = await api()
      .get("/provider-accounts")
      .set("Cookie", betaCookie)
      .expect(200);
    const serializedList = JSON.stringify(betaList.body);
    expect(serializedList).not.toContain(betaSecretRef);
    expect(serializedList).not.toContain("secret_ref");
    expect(serializedList).not.toContain('"secretRef"');

    const betaItem = (betaList.body.items as Array<{ slug: string; secretRefStatus: string }>).find(
      (item) => item.slug === betaSecretSlug,
    );
    expect(betaItem?.secretRefStatus).toBe("configured");

    const betaGet = await api()
      .get(`/provider-accounts/${betaSecretSlug}`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(betaGet.body.secretRefStatus).toBe("configured");
    expect(betaGet.body.secretRef).toBeUndefined();
    expect(betaGet.body.secret_ref).toBeUndefined();

    // POST with secretRef -> 422
    await api()
      .post("/provider-accounts")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        slug: "alpha-with-secret-ref",
        name: "Alpha Secret Ref Attempt",
        provider: "anthropic",
        secretRef: "env:AIDEV_SECRET_ANTHROPIC_ALPHA",
      })
      .expect(422);

    // PATCH with secretRef -> 422
    await api()
      .patch(`/provider-accounts/${betaSecretSlug}`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        secretRef: "env:AIDEV_SECRET_ANTHROPIC_TAMPER",
      })
      .expect(422);
  });
});

describe("MO-07: GitHub installation per-org webhook routing, repo sync, and last_webhook_at isolation", () => {
  const alphaInstId = 9901001;
  const betaInstId = 9901002;
  const unknownInstId = 9901999;

  beforeAll(async () => {
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, $2, 'alpha-gh-org', $3), ($4, $5, 'beta-gh-org', $6)`,
      [
        fixtures.alpha.orgId,
        alphaInstId,
        fixtures.alpha.githubUserId,
        fixtures.beta.orgId,
        betaInstId,
        fixtures.beta.githubUserId,
      ],
    );
  });

  it("MO-07: Webhook from Alpha installation routes to Alpha only and does not affect Beta last_webhook_at", async () => {
    const payload = JSON.stringify({
      action: "opened",
      installation: { id: alphaInstId },
      repository: { id: 88001, full_name: "alpha-gh-org/app" },
    });
    const deliveryId = randomUUID();

    const res = await api()
      .post("/webhooks/github")
      .set("X-GitHub-Event", "pull_request")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", signGithubPayload(payload, WEBHOOK_SECRET))
      .set("X-GitHub-Hook-Installation-Target-Type", "integration")
      .set("X-GitHub-Hook-Installation-Target-ID", String(WEBHOOK_APP_ID))
      .set("Content-Type", "application/json")
      .send(payload)
      .expect(202);
    expect(res.body).toEqual({ status: "accepted" });

    const row = await pool.query<{ org_id: string | null; status: string }>(
      "SELECT org_id, status FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    expect(row.rows[0]).toEqual({ org_id: fixtures.alpha.orgId, status: "received" });

    // Alpha sees lastWebhookAt; Beta does not
    const alphaStatus = await api()
      .get(`/projects/${fixtures.alpha.projectSlug}/github/status`)
      .set("Cookie", alphaCookie)
      .expect(200);
    expect(alphaStatus.body.lastWebhookAt).not.toBeNull();

    const betaStatus = await api()
      .get(`/projects/${fixtures.beta.projectSlug}/github/status`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(betaStatus.body.lastWebhookAt).toBeNull();
  });

  it("MO-07: Unregistered installation webhook is ignored with org_id = NULL and payload = NULL", async () => {
    const payload = JSON.stringify({
      action: "opened",
      installation: { id: unknownInstId },
      repository: { id: 88999, full_name: "unknown-gh-org/secret-repo" },
    });
    const deliveryId = randomUUID();

    const res = await api()
      .post("/webhooks/github")
      .set("X-GitHub-Event", "pull_request")
      .set("X-GitHub-Delivery", deliveryId)
      .set("X-Hub-Signature-256", signGithubPayload(payload, WEBHOOK_SECRET))
      .set("X-GitHub-Hook-Installation-Target-Type", "integration")
      .set("X-GitHub-Hook-Installation-Target-ID", String(WEBHOOK_APP_ID))
      .set("Content-Type", "application/json")
      .send(payload)
      .expect(202);
    expect(res.body).toEqual({ status: "ignored" });

    const row = await pool.query<{
      org_id: string | null;
      status: string;
      payload: unknown;
    }>(
      "SELECT org_id, status, payload FROM github_webhook_deliveries WHERE delivery_id = $1",
      [deliveryId],
    );
    expect(row.rows[0]).toEqual({
      org_id: null,
      status: "ignored",
      payload: null,
    });
  });

  it("MO-07: Alpha repo sync does not touch Beta repos or trigger Beta sync_cooldown", async () => {
    const stubSyncClient: InstallationRepoSyncClient = {
      installationId: alphaInstId,
      tokenProvider: {
        getToken: async (_perms, installationId) => `fake-token-inst-${installationId}`,
      },
      github: {
        listInstallationRepositories: async (token) => {
          if (token === `fake-token-inst-${alphaInstId}`) {
            return [
              {
                id: 770011,
                full_name: "alpha-gh-org/repo-one",
                private: true,
                archived: false,
                default_branch: "main",
              },
            ];
          }
          return [
            {
              id: 770012,
              full_name: "beta-gh-org/repo-one",
              private: true,
              archived: false,
              default_branch: "main",
            },
          ];
        },
      },
    };

    const syncApp = await createApp({
      config: testConfig({ databaseUrl: process.env.TEST_DATABASE_URL! }),
      pool,
      githubClient: noGithub,
      githubRepoSyncClient: stubSyncClient,
    });
    await syncApp.init();

    try {
      await request(syncApp.getHttpServer())
        .post(`/projects/${fixtures.alpha.projectSlug}/github/linkable-repos/sync`)
        .set("Origin", ORIGIN)
        .set("Cookie", alphaCookie)
        .send({})
        .expect(200);

      // Beta is NOT rate-limited (429) right after Alpha's sync
      await request(syncApp.getHttpServer())
        .post(`/projects/${fixtures.beta.projectSlug}/github/linkable-repos/sync`)
        .set("Origin", ORIGIN)
        .set("Cookie", betaCookie)
        .send({})
        .expect(200);

      // Alpha's synced repo is not linkable by Beta
      const betaLinkable = await request(syncApp.getHttpServer())
        .get(`/projects/${fixtures.beta.projectSlug}/github/linkable-repos`)
        .set("Cookie", betaCookie)
        .expect(200);
      const betaLinkableNames = (betaLinkable.body.repos as Array<{ fullName: string }>).map(
        (r) => r.fullName,
      );
      expect(betaLinkableNames).not.toContain("alpha-gh-org/repo-one");
    } finally {
      await syncApp.close();
    }
  });
});

describe("MO-08: Composite org-scoped foreign keys reject cross-org references (SQLSTATE 23503)", () => {
  it("MO-08: Task in Alpha referencing Beta epic or sprint fails with FK 23503", async () => {
    const betaEpic = (
      await pool.query<{ id: string }>(
        `INSERT INTO epics (org_id, project_id, slug, title)
         VALUES ($1, $2, 'beta-epic-mo08', 'Beta Epic MO08') RETURNING id`,
        [fixtures.beta.orgId, fixtures.beta.projectId],
      )
    ).rows[0]!.id;

    const betaSprint = (
      await pool.query<{ id: string }>(
        `INSERT INTO sprints (org_id, project_id, number, name, start_date, end_date)
         VALUES ($1, $2, 1, 'Beta Sprint MO08', '2026-01-01', '2026-01-14') RETURNING id`,
        [fixtures.beta.orgId, fixtures.beta.projectId],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO tasks (org_id, project_id, number, title, description, epic_id)
         VALUES ($1, $2, 901, 'Cross-org epic task', 'Fake', $3)`,
        [fixtures.alpha.orgId, fixtures.alpha.projectId, betaEpic],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "tasks_epic_same_org_fk" });

    await expect(
      pool.query(
        `INSERT INTO tasks (org_id, project_id, number, title, description, sprint_id)
         VALUES ($1, $2, 902, 'Cross-org sprint task', 'Fake', $3)`,
        [fixtures.alpha.orgId, fixtures.alpha.projectId, betaSprint],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "tasks_sprint_same_org_fk" });
  });

  it("MO-08: task_pull_requests with cross-org project_id/repo_id fails with FK 23503", async () => {
    const betaRepoId = 9908801;
    await pool.query(
      `INSERT INTO github_repositories (id, full_name, private, archived)
       VALUES ($1, 'beta-gh-org/pr-repo', true, false)`,
      [betaRepoId],
    );
    await pool.query(
      `INSERT INTO project_repositories (org_id, project_id, repo_id)
       VALUES ($1, $2, $3)`,
      [fixtures.beta.orgId, fixtures.beta.projectId, betaRepoId],
    );
    await pool.query(
      `INSERT INTO github_pull_requests (
         repo_id, number, gh_id, title, state, draft, merged, head_ref, head_sha, base_ref, base_sha, gh_updated_at
       ) VALUES ($1, 1, 990880101, 'Beta PR', 'open', true, false, 'feat', $2, 'main', $3, now())`,
      [betaRepoId, "a".repeat(40), "b".repeat(40)],
    );

    await expect(
      pool.query(
        `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
         VALUES ($1, $2, $3, $4, 1, 'branch')`,
        [fixtures.alpha.orgId, fixtures.beta.projectId, fixtures.alpha.taskId, betaRepoId],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "task_pull_requests_project_repo_same_org_fk",
    });
  });

  it("MO-08: worker_instances referencing another org's runner_credential fails with FK 23503", async () => {
    const betaCred = (
      await pool.query<{ id: string }>(
        `SELECT id FROM runner_credentials WHERE org_id = $1 LIMIT 1`,
        [fixtures.beta.orgId],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO worker_instances (label, max_concurrency, org_id, runner_credential_id)
         VALUES ('cross-org-inst', 1, $1, $2)`,
        [fixtures.alpha.orgId, betaCred],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("MO-08: support_kb_edit_proposals referencing another org's document fails with FK 23503", async () => {
    const prodAlpha = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_products (org_id, project_id, product_slug, display_name)
         VALUES ($1, $2, 'mo08-prod-alpha', 'MO08 Prod Alpha') RETURNING id`,
        [fixtures.alpha.orgId, fixtures.alpha.projectId],
      )
    ).rows[0]!.id;

    const prodBeta = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_products (org_id, project_id, product_slug, display_name)
         VALUES ($1, $2, 'mo08-prod-beta', 'MO08 Prod Beta') RETURNING id`,
        [fixtures.beta.orgId, fixtures.beta.projectId],
      )
    ).rows[0]!.id;

    const envAlpha = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_product_environments (
           org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref
         ) VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_mo08_a', 'env:AIDEV_SECRET_MO08_A')
         RETURNING id`,
        [fixtures.alpha.orgId, prodAlpha],
      )
    ).rows[0]!.id;

    const tenantHash = "c".repeat(64);
    const convAlpha = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_conversations (
           org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at
         ) VALUES ($1, $2, $3, $4, 'usr-mo08', false, '1.0.0', $5, now() + interval '1 hour')
         RETURNING id`,
        [fixtures.alpha.orgId, fixtures.alpha.projectId, envAlpha, tenantHash, createHash("sha256").update("tok-mo08").digest()],
      )
    ).rows[0]!.id;

    const ticketAlpha = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_tickets (
           org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description
         ) VALUES ($1, $2, $3, $4, $5, $6, 'usr-mo08', '1.0.0', 'bug', 'MO08 ticket', 'Fake ticket')
         RETURNING id`,
        [fixtures.alpha.orgId, fixtures.alpha.projectId, prodAlpha, envAlpha, convAlpha, tenantHash],
      )
    ).rows[0]!.id;

    const docSha = computeKbContentSha256("Beta KB Doc", "Beta content");
    const docBeta = (
      await pool.query<{ id: string }>(
        `INSERT INTO support_kb_documents (
           org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by, approved_by, approved_at
         ) VALUES ($1, $2, 'beta-doc', 1, 'Beta KB Doc', 'Beta content', $3, 'approved', $4, $4, now())
         RETURNING id`,
        [fixtures.beta.orgId, prodBeta, docSha, fixtures.beta.githubUserId],
      )
    ).rows[0]!.id;

    await expect(
      pool.query(
        `INSERT INTO support_kb_edit_proposals (
           org_id, product_id, product, ticket_id, document_id, base_revision, base_content_sha256,
           change_kind, reviewer_notes, checks, untrusted_feedback_excerpt, created_by_github_user_id
         ) VALUES ($1, $2, 'mo08-prod-alpha', $3, $4, 1, $5, 'missing_step', '{}'::jsonb, '{}'::jsonb, 'Fake excerpt', $6)`,
        [
          fixtures.alpha.orgId,
          prodAlpha,
          ticketAlpha,
          docBeta,
          docSha,
          fixtures.alpha.githubUserId,
        ],
      ),
    ).rejects.toMatchObject({ code: "23503" });
  });
});

describe("Cross-org REST API reads for MO-04..MO-08 resources return 404 or exclude other org", () => {
  it("Alpha reading Beta's runs, patch proposals, unique provider account, unique worker, and project github status returns 404", async () => {
    const betaRun = (
      await pool.query<{ id: string }>(
        "SELECT id FROM agent_runs WHERE org_id = $1 LIMIT 1",
        [fixtures.beta.orgId],
      )
    ).rows[0]!.id;

    await api().get(`/runs/${betaRun}`).set("Cookie", alphaCookie).expect(404);
    await api().get(`/runs/${betaRun}/patch-proposals`).set("Cookie", alphaCookie).expect(404);
    await api().get("/provider-accounts/beta-secret-acct").set("Cookie", alphaCookie).expect(404);

    await api()
      .post("/workers")
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({
        slug: "beta-only-worker",
        name: "Beta Only Worker",
        type: "mock",
        workspacePath: "/srv/workers/beta-only",
      })
      .expect(201);

    await api().get("/workers/beta-only-worker").set("Cookie", alphaCookie).expect(404);

    await api()
      .post("/projects")
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .send({ slug: "beta-only-proj", name: "Beta Only Project" })
      .expect(201);

    await api()
      .get("/projects/beta-only-proj/github/status")
      .set("Cookie", alphaCookie)
      .expect(404);

    // Monitor and usage endpoints only return Alpha's own data
    const monitorRes = await api().get("/agents/monitor").set("Cookie", alphaCookie).expect(200);
    expect(JSON.stringify(monitorRes.body)).not.toContain("beta-only-worker");
    expect(JSON.stringify(monitorRes.body)).not.toContain("beta-inst-1");
  });
});
