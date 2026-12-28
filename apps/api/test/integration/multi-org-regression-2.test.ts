import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import {
  AgentModelsResponseSchema,
  MeResponseSchema,
  OrgBudgetsResponseSchema,
  ReleaseCalendarResponseSchema,
  UsageAnalyticsResponseSchema,
} from "@aidevteam/contracts";
import {
  createPool,
  grantPlatformAdmin,
  grantRole,
  migrateUp,
  setOrgBudget,
  setOrgTimezone,
  type Pool,
} from "@aidevteam/db";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";
import {
  ALPHA_ORG,
  BETA_ORG,
  createSessionCookie,
  setupTwoOrgFixtures,
  type TwoOrgFixtures,
} from "../two-org-fixtures";

/**
 * P10-02C: Multi-org tenant isolation regression suite for 0.10–0.13 endpoints.
 * Covers: SEC-3/GEM-3 (org & platform provider secrets), GEM-5 (usageMode),
 * SEC-2 (WebAuthn passkeys & step-up), GEM-6/AGT-1 (GET /agent-models & agent binding),
 * MO-15 (GET /budgets, /auth/me memberships, /auth/active-org), SDK-1 (LLM proxy & run token),
 * SDK-2a (tool approvals & run events), and MO-09 (org timezone).
 */

const ORIGIN = "https://cc.example.com";
const RP_ID = "cc.example.com";
const RP_NAME = "AI Dev Team Control Center";
const MODEL = "claude-opus-5-5";
const GEMINI_MODEL = "gemini-2.5-pro";

const ALPHA_RUNNER_TOKEN = ["wkr", "FAKE", "p1002c", "alpha", "runner", "token", "0001"].join("_");
const BETA_RUNNER_TOKEN = ["wkr", "FAKE", "p1002c", "beta", "runner", "token", "0002"].join("_");
const makeFakeAnthropicKey = (tag: string) => ["sk", "ant", "p1002c"].join("-") + "-" + "k".repeat(20) + "-" + tag;
const makeFakeGoogleKey = (tag: string) => ["AIza", "Sy", "P1002C", "000000000000000000", tag].join("");

const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

interface VirtualAuthenticator {
  credentialId: string;
  credIdBytes: Buffer;
  privateKey: KeyObject;
  cosePublicKeyBytes: Buffer;
  counter: number;
}

function createVirtualAuthenticator(): VirtualAuthenticator {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const coseMap = new Map<number, unknown>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(jwk.x, "base64url")],
    [-3, Buffer.from(jwk.y, "base64url")],
  ]);
  const cosePublicKeyBytes = Buffer.from(isoCBOR.encode(coseMap as never));
  const credIdBytes = randomBytes(32);
  return {
    credentialId: credIdBytes.toString("base64url"),
    credIdBytes,
    privateKey,
    cosePublicKeyBytes,
    counter: 0,
  };
}

function buildRegistrationResponse(auth: VirtualAuthenticator, challenge: string) {
  const rpIdHash = createHash("sha256").update(RP_ID, "utf8").digest();
  const flags = Buffer.from([0x01 | 0x04 | 0x40]); // UP + UV + AT
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(auth.counter, 0);
  const aaguid = Buffer.alloc(16, 0);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(auth.credIdBytes.length, 0);
  const authData = Buffer.concat([
    rpIdHash,
    flags,
    signCount,
    aaguid,
    credLen,
    auth.credIdBytes,
    auth.cosePublicKeyBytes,
  ]);
  const attestationObject = Buffer.from(
    isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as never,
    ),
  ).toString("base64url");
  const clientDataJSON = Buffer.from(
    JSON.stringify({ type: "webauthn.create", challenge, origin: ORIGIN, crossOrigin: false }),
    "utf8",
  ).toString("base64url");
  return {
    id: auth.credentialId,
    rawId: auth.credentialId,
    type: "public-key" as const,
    response: { clientDataJSON, attestationObject, transports: ["internal"] },
    clientExtensionResults: {},
  };
}

function buildAuthenticationResponse(auth: VirtualAuthenticator, challenge: string) {
  const nextCounter = ++auth.counter;
  const rpIdHash = createHash("sha256").update(RP_ID, "utf8").digest();
  const flags = Buffer.from([0x01 | 0x04]); // UP + UV
  const signCount = Buffer.alloc(4);
  signCount.writeUInt32BE(nextCounter, 0);
  const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);
  const clientDataBytes = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin: ORIGIN, crossOrigin: false }),
    "utf8",
  );
  const clientDataHash = createHash("sha256").update(clientDataBytes).digest();
  const signature = sign("sha256", Buffer.concat([authenticatorData, clientDataHash]), auth.privateKey);
  return {
    id: auth.credentialId,
    rawId: auth.credentialId,
    type: "public-key" as const,
    response: {
      clientDataJSON: clientDataBytes.toString("base64url"),
      authenticatorData: authenticatorData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
    clientExtensionResults: {},
  };
}

let pool: Pool;
let app: INestApplication;
let fixtures: TwoOrgFixtures;
let kekDir = "";
let upstream: http.Server;
let upstreamUrl = "";
let upstreamCalls: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];

let alphaCookie = "";
let betaCookie = "";
let alphaPmUserId = "";
let alphaPmCookie = "";
let multiUserId = "";
let multiCookie = "";
let platformUserId = "";
let platformStepUpCookie = "";
let noRoleCookie = "";

let alphaInstanceId = "";
let betaInstanceId = "";
let alphaSdkWorkerId = "";
let betaSdkWorkerId = "";
let nextTaskNumber = 500;

const api = () => request(app.getHttpServer());

async function createAllowlistedUser(githubUserId: number, login: string): Promise<string> {
  await pool.query(
    "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'Test User P10-02C') ON CONFLICT DO NOTHING",
    [githubUserId],
  );
  const res = await pool.query<{ id: string }>(
    `INSERT INTO users (github_user_id, github_login)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
     RETURNING id`,
    [githubUserId, login],
  );
  return res.rows[0]!.id;
}

async function createNullOrgSessionCookie(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     VALUES ($1, $2, now() + interval '1 hour', NULL)`,
    [userId, createHash("sha256").update(token).digest()],
  );
  return `${SESSION_COOKIE}=${token}`;
}

async function createSteppedUpSessionCookie(
  userId: string,
  activeOrgId: string | null,
  tag: string,
): Promise<{ cookie: string; sessionId: string; credentialDbId: string }> {
  const token = randomBytes(32).toString("base64url");
  const credRes = await pool.query<{ id: string }>(
    `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
     VALUES ($1, $2, 'p1002c-passkey', '\\x01020304'::bytea, 1)
     RETURNING id`,
    [userId, `p1002c-cred-${tag}-${randomBytes(8).toString("hex")}`],
  );
  const credentialDbId = credRes.rows[0]!.id;
  const sessRes = await pool.query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
     VALUES ($1, $2, now() + interval '1 hour', $3, now(), $4)
     RETURNING id`,
    [userId, createHash("sha256").update(token).digest(), activeOrgId, credentialDbId],
  );
  return { cookie: `${SESSION_COOKIE}=${token}`, sessionId: sessRes.rows[0]!.id, credentialDbId };
}

async function insertProviderAccount(
  orgId: string,
  slug: string,
  opts?: { provider?: "anthropic" | "google" | "openai"; usageMode?: "api" | "assisted"; monthlyBudgetUsd?: string | null },
): Promise<string> {
  const provider = opts?.provider ?? "anthropic";
  const usageMode = opts?.usageMode ?? (provider === "anthropic" ? "api" : "assisted");
  const res = await pool.query<{ id: string }>(
    `INSERT INTO provider_accounts (org_id, slug, name, provider, usage_mode, license_status, monthly_budget_usd)
     VALUES ($1, $2, $3, $4, $5, 'approved', $6)
     RETURNING id`,
    [orgId, slug, `Account ${slug}`, provider, usageMode, opts?.monthlyBudgetUsd ?? null],
  );
  return res.rows[0]!.id;
}

async function insertSdkTaskAndRun(opts: {
  orgId: string;
  projectId: string;
  workerId: string;
  userId: string;
  agentId?: string | null;
  status?: "QUEUED" | "RUNNING";
  instanceId?: string;
}): Promise<{ taskId: string; runId: string; claimToken: string | null }> {
  nextTaskNumber += 1;
  const taskRes = await pool.query<{ id: string }>(
    `INSERT INTO tasks (org_id, project_id, number, title, description, agent_id)
     VALUES ($1, $2, $3, $4, 'Fake task P10-02C', $5)
     RETURNING id`,
    [opts.orgId, opts.projectId, nextTaskNumber, `Task ${nextTaskNumber}`, opts.agentId ?? null],
  );
  const taskId = taskRes.rows[0]!.id;
  const runRes = await pool.query<{ id: string }>(
    `INSERT INTO agent_runs (org_id, task_id, worker_id, status, created_by_user_id)
     VALUES ($1, $2, $3, 'QUEUED', $4)
     RETURNING id`,
    [opts.orgId, taskId, opts.workerId, opts.userId],
  );
  const runId = runRes.rows[0]!.id;
  if (opts.status === "RUNNING" && opts.instanceId) {
    const upd = await pool.query<{ claim_token: string }>(
      `UPDATE agent_runs
          SET status = 'RUNNING',
              claim_token = gen_random_uuid(),
              lease_owner = $2,
              lease_expires_at = now() + interval '2 minutes',
              started_at = now()
        WHERE id = $1
        RETURNING claim_token`,
      [runId, opts.instanceId],
    );
    return { taskId, runId, claimToken: upd.rows[0]!.claim_token };
  }
  return { taskId, runId, claimToken: null };
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }

  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      upstreamCalls.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_fake_p1002c" });
      res.end(
        JSON.stringify({
          id: "msg_fake_p1002c",
          type: "message",
          role: "assistant",
          model: MODEL,
          content: [{ type: "text", text: "Fake response" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => {
    upstream.listen(0, "127.0.0.1", () => {
      upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      resolve();
    });
  });

  kekDir = fs.mkdtempSync(path.join(os.tmpdir(), "aidev-p1002c-kek-"));
  fs.writeFileSync(path.join(kekDir, "aidev-kek-v1"), `${randomBytes(32).toString("hex")}\n`, { mode: 0o400 });

  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);

  fixtures = await setupTwoOrgFixtures(pool);
  alphaCookie = await createSessionCookie(pool, fixtures.alpha.userId, fixtures.alpha.orgId);
  betaCookie = await createSessionCookie(pool, fixtures.beta.userId, fixtures.beta.orgId);

  alphaPmUserId = await createAllowlistedUser(900000201, "test-hoc-vien-03");
  await grantRole(pool, 900000201, ALPHA_ORG.slug, "project_member");
  await pool.query(
    `INSERT INTO project_assignments (org_id, project_id, user_id, access)
     VALUES ($1, $2, $3, 'write')`,
    [fixtures.alpha.orgId, fixtures.alpha.projectId, alphaPmUserId],
  );
  alphaPmCookie = await createSessionCookie(pool, alphaPmUserId, fixtures.alpha.orgId);

  multiUserId = await createAllowlistedUser(900000202, "test-hoc-vien-04");
  await grantRole(pool, 900000202, ALPHA_ORG.slug, "org_admin");
  await grantRole(pool, 900000202, BETA_ORG.slug, "viewer");
  multiCookie = await createSessionCookie(pool, multiUserId, fixtures.alpha.orgId);

  platformUserId = await createAllowlistedUser(900000203, "test-hoc-vien-05");
  await grantPlatformAdmin(pool, 900000203, "p1002c-platform-admin");
  platformStepUpCookie = (await createSteppedUpSessionCookie(platformUserId, null, "platform")).cookie;

  const noRoleUserId = await createAllowlistedUser(900000204, "test-hoc-vien-06");
  noRoleCookie = await createNullOrgSessionCookie(noRoleUserId);

  await setOrgTimezone(pool, ALPHA_ORG.slug, "Asia/Ho_Chi_Minh");
  await setOrgTimezone(pool, BETA_ORG.slug, "UTC");
  await pool.query(
    "UPDATE orgs SET sdk_agent_enabled = true, sdk_agent_run_budget_usd_micros = 1000000 WHERE id = ANY($1)",
    [[fixtures.alpha.orgId, fixtures.beta.orgId]],
  );

  alphaSdkWorkerId = (
    await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       VALUES ($1, 'sdk-worker-shared', 'Alpha SDK Worker', 'sdk_agent', '/srv/workers/alpha-sdk', true)
       RETURNING id`,
      [fixtures.alpha.orgId],
    )
  ).rows[0]!.id;
  betaSdkWorkerId = (
    await pool.query<{ id: string }>(
      `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
       VALUES ($1, 'sdk-worker-shared', 'Beta SDK Worker', 'sdk_agent', '/srv/workers/beta-sdk', true)
       RETURNING id`,
      [fixtures.beta.orgId],
    )
  ).rows[0]!.id;

  await pool.query(
    `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
     VALUES ($1, 'alpha-sdk-cred', $2, 2, $3, now() + interval '30 days'),
            ($4, 'beta-sdk-cred', $5, 2, $6, now() + interval '30 days')`,
    [
      fixtures.alpha.orgId,
      sha256Hex(ALPHA_RUNNER_TOKEN),
      fixtures.alpha.githubUserId,
      fixtures.beta.orgId,
      sha256Hex(BETA_RUNNER_TOKEN),
      fixtures.beta.githubUserId,
    ],
  );

  app = await createApp({
    config: testConfig({
      providerSecretKek: { dir: kekDir, currentVersion: 1 },
      webauthn: { enabled: true, rpId: RP_ID, rpName: RP_NAME, origins: [ORIGIN] },
      workerApi: {
        enabled: true,
        tokenSha256: [],
        legacyTokenOrg: null,
        globalMaxConcurrency: 4,
        leaseMs: 120_000,
        heartbeatMs: 40_000,
      },
      claudeManager: {
        enabled: true,
        apiKey: makeFakeAnthropicKey("default00"),
        monthlyBudgetUsd: 100,
      },
      defaultBudgetOrg: ALPHA_ORG.slug,
      sdkAgent: {
        enabled: true,
        modelAllowlist: [MODEL],
        maxTokensCeiling: 32_000,
        upstreamUrl,
        maxBodyBytes: 256 * 1024,
      },
      geminiCoding: {
        enabled: true,
        monthlyBudgetUsd: 100,
        pricingTable: { [GEMINI_MODEL]: { inputPer1M: 1, outputPer1M: 4, cacheReadPer1M: 0, cacheWritePer1M: 0 } },
        priceSources: { [GEMINI_MODEL]: { source: "https://example.com/pricing", checkedAt: "2026-12-27" } },
      },
      geminiModels: { provider: "google", allowlist: [GEMINI_MODEL] },
    }),
    pool,
    githubClient: noGithub,
  });
  await app.init();

  alphaInstanceId = (
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ label: "alpha-sdk-inst", maxConcurrency: 2 })
      .expect(201)
  ).body.instanceId as string;

  betaInstanceId = (
    await api()
      .post("/worker-api/v1/instances")
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({ label: "beta-sdk-inst", maxConcurrency: 2 })
      .expect(201)
  ).body.instanceId as string;
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await new Promise<void>((resolve) => upstream?.close(() => resolve()));
  if (kekDir) fs.rmSync(kekDir, { recursive: true, force: true });
});

afterEach(() => {
  upstreamCalls = [];
});

describe("Group 1 — SEC-3 / GEM-3: Org & platform provider secrets isolation", () => {
  it("Alpha org_admin with step-up cannot read, set, or clear Beta's provider secret (by UUID, slug, shared slug, or body/query injection)", async () => {
    const alphaStep = await createSteppedUpSessionCookie(fixtures.alpha.userId, fixtures.alpha.orgId, "g1-a");
    const betaStep = await createSteppedUpSessionCookie(fixtures.beta.userId, fixtures.beta.orgId, "g1-b");

    const alphaShared = await insertProviderAccount(fixtures.alpha.orgId, "shared-sec3-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const betaShared = await insertProviderAccount(fixtures.beta.orgId, "shared-sec3-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const betaOnlyGoogle = await insertProviderAccount(fixtures.beta.orgId, "beta-only-google-sec3", {
      provider: "google",
      usageMode: "api",
    });

    const betaKey = makeFakeAnthropicKey("beta91");
    const betaGoogleKey = makeFakeGoogleKey("Beta92");
    const alphaKey = makeFakeAnthropicKey("alph11");

    await api()
      .put(`/provider-accounts/${betaShared}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaStep.cookie)
      .send({ apiKey: betaKey })
      .expect(200);
    await api()
      .put(`/provider-accounts/${betaOnlyGoogle}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaStep.cookie)
      .send({ apiKey: betaGoogleKey })
      .expect(200);

    // Cross-org UUID and Beta-only slug -> 404
    await api()
      .put(`/provider-accounts/${betaShared}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ apiKey: alphaKey })
      .expect(404);
    await api()
      .delete(`/provider-accounts/${betaShared}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .expect(404);
    await api()
      .put("/provider-accounts/beta-only-google-sec3/secret")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ apiKey: alphaKey })
      .expect(404);
    await api()
      .delete("/provider-accounts/beta-only-google-sec3/secret")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .expect(404);
    await api().get("/provider-accounts/beta-only-google-sec3").set("Cookie", alphaCookie).expect(404);

    // Shared slug resolves strictly within session org; query org_id/project_id ignored
    await api()
      .put(`/provider-accounts/shared-sec3-acct/secret?org_id=${fixtures.beta.orgId}&project_id=${fixtures.beta.projectId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ apiKey: alphaKey })
      .expect(200);

    // Body org_id / project_id rejected by strict schema (422)
    await api()
      .put(`/provider-accounts/${alphaShared}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ apiKey: alphaKey, org_id: fixtures.beta.orgId, project_id: fixtures.beta.projectId })
      .expect(422);

    // Query org_id on GET /provider-accounts is rejected (ListQuerySchema .strict())
    await api()
      .get(`/provider-accounts?org_id=${fixtures.beta.orgId}`)
      .set("Cookie", alphaCookie)
      .expect(422);

    // Verify Alpha list/get never exposes Beta's keyHint or Beta-only account
    const alphaList = await api().get("/provider-accounts").set("Cookie", alphaCookie).expect(200);
    const alphaSharedItem = (alphaList.body.items as Array<{ slug: string; keyHint: string | null }>).find(
      (i) => i.slug === "shared-sec3-acct",
    );
    expect(alphaSharedItem?.keyHint).toBe(alphaKey.slice(-4));
    expect(JSON.stringify(alphaList.body)).not.toContain("beta-only-google-sec3");
    expect(JSON.stringify(alphaList.body)).not.toContain(betaKey.slice(-4));
    expect(JSON.stringify(alphaList.body)).not.toContain(betaGoogleKey.slice(-4));

    // Beta's shared secret and keyHint remained untouched
    const betaGet = await api()
      .get(`/provider-accounts/shared-sec3-acct?org_id=${fixtures.alpha.orgId}`)
      .set("Cookie", betaCookie)
      .expect(200);
    expect(betaGet.body.keyHint).toBe(betaKey.slice(-4));
    expect(betaGet.body.secretRefStatus).toBe("configured");

    // Alpha deleting shared-sec3-acct only clears Alpha's row
    await api()
      .delete(`/provider-accounts/shared-sec3-acct/secret?org_id=${fixtures.beta.orgId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .expect(200);
    const betaStillConfigured = await api().get("/provider-accounts/shared-sec3-acct").set("Cookie", betaCookie).expect(200);
    expect(betaStillConfigured.body.secretRefStatus).toBe("configured");
    expect(betaStillConfigured.body.keyHint).toBe(betaKey.slice(-4));
  });

  it("Platform secret routes block org_admins (403) and reject cross-org :orgSlug/:id mismatches (404)", async () => {
    const alphaStep = await createSteppedUpSessionCookie(fixtures.alpha.userId, fixtures.alpha.orgId, "g1-plat-a");
    const alphaAcct = await insertProviderAccount(fixtures.alpha.orgId, "alpha-plat-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const betaAcct = await insertProviderAccount(fixtures.beta.orgId, "beta-plat-acct", {
      provider: "anthropic",
      usageMode: "api",
    });

    // Org admin cannot call platform endpoints -> 403
    await api()
      .put(`/platform/orgs/${BETA_ORG.slug}/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ apiKey: makeFakeAnthropicKey("nopl01") })
      .expect(403);
    await api()
      .delete(`/platform/orgs/${BETA_ORG.slug}/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .expect(403);

    // Platform admin mixing Alpha's orgSlug with Beta's account UUID (and vice-versa) -> 404
    await api()
      .put(`/platform/orgs/${ALPHA_ORG.slug}/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", platformStepUpCookie)
      .send({ apiKey: makeFakeAnthropicKey("mix001") })
      .expect(404);
    await api()
      .delete(`/platform/orgs/${ALPHA_ORG.slug}/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", platformStepUpCookie)
      .expect(404);
    await api()
      .put(`/platform/orgs/${BETA_ORG.slug}/provider-accounts/${alphaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", platformStepUpCookie)
      .send({ apiKey: makeFakeAnthropicKey("mix002") })
      .expect(404);

    // Body org_id rejected (422)
    await api()
      .put(`/platform/orgs/${ALPHA_ORG.slug}/provider-accounts/${alphaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", platformStepUpCookie)
      .send({ apiKey: makeFakeAnthropicKey("plat03"), org_id: fixtures.beta.orgId })
      .expect(422);

    // DB composite FK rejects cross-org provider_secrets insert
    await expect(
      pool.query(
        `INSERT INTO provider_secrets (
           org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek, kek_version, key_hint, created_by_github_user_id
         ) VALUES ($1, $2, '\\x01'::bytea, $3, $4, '\\x01'::bytea, 1, '0000', $5)`,
        [fixtures.alpha.orgId, betaAcct, randomBytes(12), randomBytes(16), fixtures.alpha.githubUserId],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "provider_secrets_account_same_org_fk" });
  });
});

describe("Group 2 — GEM-3 / GEM-5: Provider usageMode isolation", () => {
  it("Alpha org_admin with step-up cannot switch Beta's usageMode; shared slug & query/body spoofing stay within Alpha", async () => {
    const alphaStep = await createSteppedUpSessionCookie(fixtures.alpha.userId, fixtures.alpha.orgId, "g2-a");

    await insertProviderAccount(fixtures.alpha.orgId, "shared-google-gem5", {
      provider: "google",
      usageMode: "assisted",
    });
    const betaSharedId = await insertProviderAccount(fixtures.beta.orgId, "shared-google-gem5", {
      provider: "google",
      usageMode: "assisted",
    });
    const betaOnlyId = await insertProviderAccount(fixtures.beta.orgId, "beta-only-gem5", {
      provider: "google",
      usageMode: "assisted",
    });

    // POST /provider-accounts ignores query org_id and rejects body org_id/project_id
    await api()
      .post(`/provider-accounts?org_id=${fixtures.beta.orgId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ slug: "alpha-gem3-created", name: "Alpha Google", provider: "google" })
      .expect(201);
    await api()
      .get("/provider-accounts/alpha-gem3-created")
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .post("/provider-accounts")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ slug: "alpha-gem3-bad", name: "Bad", provider: "google", org_id: fixtures.beta.orgId })
      .expect(422);

    // Cross-org UUID and Beta-only slug -> 404
    await api()
      .put(`/provider-accounts/${betaSharedId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ usageMode: "api" })
      .expect(404);
    await api()
      .put(`/provider-accounts/${betaOnlyId}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ usageMode: "api" })
      .expect(404);
    await api()
      .put("/provider-accounts/beta-only-gem5/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ usageMode: "api" })
      .expect(404);

    // Body org_id / project_id -> 422
    await api()
      .put("/provider-accounts/shared-google-gem5/usage-mode")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ usageMode: "api", org_id: fixtures.beta.orgId, project_id: fixtures.beta.projectId })
      .expect(422);

    // Shared slug + spoofed query updates ONLY Alpha; Beta stays assisted
    const alphaUpd = await api()
      .put(`/provider-accounts/shared-google-gem5/usage-mode?org_id=${fixtures.beta.orgId}&project_id=${fixtures.beta.projectId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaStep.cookie)
      .send({ usageMode: "api" })
      .expect(200);
    expect(alphaUpd.body.usageMode).toBe("api");

    const betaCheck = await api().get("/provider-accounts/shared-google-gem5").set("Cookie", betaCookie).expect(200);
    expect(betaCheck.body.usageMode).toBe("assisted");
  });
});

describe("Group 3 — SEC-2: Passkeys & WebAuthn step-up cross-user / cross-org isolation", () => {
  it("isolates passkey listing, revocation, challenges, credentials, and step-up state across users, sessions, and orgs", async () => {
    const authA = createVirtualAuthenticator();
    const authB = createVirtualAuthenticator();

    // Dedicated users with zero pre-existing passkeys so first registration uses fresh login
    const sec2UserA = await createAllowlistedUser(900000211, "test-hoc-vien-sec2-a");
    await grantRole(pool, 900000211, ALPHA_ORG.slug, "org_admin");
    const sec2UserB = await createAllowlistedUser(900000212, "test-hoc-vien-sec2-b");
    await grantRole(pool, 900000212, BETA_ORG.slug, "org_admin");

    const sessA1 = await createSessionCookie(pool, sec2UserA, fixtures.alpha.orgId);
    const sessA2 = await createSessionCookie(pool, sec2UserA, fixtures.alpha.orgId);
    const sessB1 = await createSessionCookie(pool, sec2UserB, fixtures.beta.orgId);

    // Register passkey for User A (Org A)
    const regOptA = await api()
      .post(`/auth/passkeys/registration/options?org_id=${fixtures.beta.orgId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({})
      .expect(200);
    const regBodyA = buildRegistrationResponse(authA, regOptA.body.challenge as string);

    // Strict body rejects org_id/project_id on registration verify
    await api()
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({ response: regBodyA, label: "Alpha Key", org_id: fixtures.beta.orgId })
      .expect(422);

    // User B cannot consume User A's registration challenge
    await api()
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({ response: regBodyA, label: "Stolen Challenge" })
      .expect(400);

    const regA = await api()
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({ response: regBodyA, label: "Alpha Key" })
      .expect(201);
    const passkeyAId = regA.body.id as string;

    // Register passkey for User B (Org B) and step up User B
    const regOptB = await api()
      .post("/auth/passkeys/registration/options")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({})
      .expect(200);
    const regB = await api()
      .post("/auth/passkeys/registration/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({ response: buildRegistrationResponse(authB, regOptB.body.challenge as string), label: "Beta Key" })
      .expect(201);
    const passkeyBId = regB.body.id as string;

    const stepOptB = await api()
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({})
      .expect(200);

    // User B cannot verify step-up using User A's passkey against User B's challenge
    await api()
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({ response: buildAuthenticationResponse(authA, stepOptB.body.challenge as string) })
      .expect(400);

    // User B completes step-up with passkey B (after strict body rejection check)
    const stepOptB2 = await api()
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({})
      .expect(200);
    const stepAuthB = buildAuthenticationResponse(authB, stepOptB2.body.challenge as string);
    await api()
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({ response: stepAuthB, org_id: fixtures.alpha.orgId })
      .expect(422);
    await api()
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .send({ response: stepAuthB })
      .expect(200);

    // User A lists only passkey A; User B lists only passkey B (query org_id ignored)
    const listA = await api().get(`/auth/passkeys?org_id=${fixtures.beta.orgId}`).set("Cookie", sessA1).expect(200);
    expect((listA.body.items as Array<{ id: string }>).map((p) => p.id)).toEqual([passkeyAId]);
    const listB = await api().get(`/auth/passkeys?org_id=${fixtures.alpha.orgId}`).set("Cookie", sessB1).expect(200);
    expect((listB.body.items as Array<{ id: string }>).map((p) => p.id)).toEqual([passkeyBId]);

    // User B (even WITH User B's own valid step-up!) cannot revoke User A's passkey -> 404
    await api()
      .delete(`/auth/passkeys/${passkeyAId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", sessB1)
      .expect(404);

    // Step up User A on sessA1
    const stepOptA = await api()
      .post("/auth/step-up/options")
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({})
      .expect(200);
    await api()
      .post("/auth/step-up/verify")
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({ response: buildAuthenticationResponse(authA, stepOptA.body.challenge as string) })
      .expect(200);

    // User A's OTHER session sessA2 does NOT inherit step-up -> 403 step_up_required
    const alphaAcct = await insertProviderAccount(fixtures.alpha.orgId, "alpha-sec2-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const betaAcct = await insertProviderAccount(fixtures.beta.orgId, "beta-sec2-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const sessA2Res = await api()
      .put(`/provider-accounts/${alphaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", sessA2)
      .send({ apiKey: makeFakeAnthropicKey("sessA2") })
      .expect(403);
    expect(sessA2Res.body.message).toBe("step_up_required");

    // User A's stepped-up sessA1 still cannot touch Beta's account -> 404
    await api()
      .put(`/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", sessA1)
      .send({ apiKey: makeFakeAnthropicKey("cross1") })
      .expect(404);

    // Multi-org user (org_admin in Alpha, viewer in Beta) with step-up in Alpha switches to Beta -> 403 on Beta
    const multiStep = await createSteppedUpSessionCookie(multiUserId, fixtures.alpha.orgId, "g3-multi");
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", multiStep.cookie)
      .send({ orgSlug: BETA_ORG.slug })
      .expect(303);
    await api()
      .put(`/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", multiStep.cookie)
      .send({ apiKey: makeFakeAnthropicKey("multi1") })
      .expect(403);
    await api()
      .put(`/provider-accounts/${betaAcct}/usage-mode`)
      .set("Origin", ORIGIN)
      .set("Cookie", multiStep.cookie)
      .send({ usageMode: "assisted" })
      .expect(403);
  });
});

describe("Group 4 — GEM-6 / AGT-1: GET /agent-models & agent provider binding isolation", () => {
  it("gates GET /agent-models by auth/org role, ignores query org_id/project_id, and blocks cross-org providerAccountSlug on agents", async () => {
    await api().get("/agent-models").expect(401);
    await api().get("/agent-models").set("Cookie", noRoleCookie).expect(403);

    const res = await api()
      .get(`/agent-models?org_id=${fixtures.beta.orgId}&project_id=${fixtures.beta.projectId}`)
      .set("Cookie", alphaCookie)
      .expect(200);
    const parsed = AgentModelsResponseSchema.parse(res.body);
    expect(parsed.byProvider.map((p) => p.provider)).toEqual(["anthropic", "google"]);

    await insertProviderAccount(fixtures.beta.orgId, "beta-agt1-google", {
      provider: "google",
      usageMode: "api",
    });

    // Alpha cannot bind an agent to Beta's provider account slug -> 422 provider_account_not_licensed
    const createCross = await api()
      .post("/agents")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({
        slug: "alpha-cross-agent",
        name: "Alpha Cross Agent",
        model: GEMINI_MODEL,
        providerAccountSlug: "beta-agt1-google",
      })
      .expect(422);
    expect(createCross.body.issues?.[0]?.message).toBe("provider_account_not_licensed");

    // Strict schema rejects org_id/project_id in agent create/update body
    await api()
      .post("/agents")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ slug: "alpha-strict-agent", name: "Alpha Agent", org_id: fixtures.beta.orgId })
      .expect(422);

    await api()
      .post("/agents")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ slug: "alpha-own-agent", name: "Alpha Own Agent", model: MODEL })
      .expect(201);
    await api()
      .patch("/agents/alpha-own-agent")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ providerAccountSlug: "beta-agt1-google" })
      .expect(422);
  });
});

describe("Group 5 — MO-15: GET /budgets, /auth/me memberships & /auth/active-org isolation", () => {
  it("isolates GET /budgets, /auth/me memberships, and POST /auth/active-org across orgs", async () => {
    await setOrgBudget(pool, {
      orgSlug: ALPHA_ORG.slug,
      provider: "anthropic",
      monthlyBudgetUsdMicros: 12_000_000n,
      githubUserId: fixtures.alpha.githubUserId,
    });
    await setOrgBudget(pool, {
      orgSlug: BETA_ORG.slug,
      provider: "anthropic",
      monthlyBudgetUsdMicros: 99_000_000n,
      githubUserId: fixtures.beta.githubUserId,
    });

    await insertProviderAccount(fixtures.alpha.orgId, "alpha-budget-acct", {
      provider: "anthropic",
      usageMode: "api",
      monthlyBudgetUsd: "10.00",
    });
    await insertProviderAccount(fixtures.beta.orgId, "beta-secret-budget-acct", {
      provider: "anthropic",
      usageMode: "api",
      monthlyBudgetUsd: "50.00",
    });

    // Alpha org_admin passing ?org_id=beta&project_id=beta still receives ONLY Alpha's budgets
    const budgetAlpha = await api()
      .get(`/budgets?org_id=${fixtures.beta.orgId}&orgSlug=${BETA_ORG.slug}&project_id=${fixtures.beta.projectId}`)
      .set("Cookie", alphaCookie)
      .expect(200);
    const parsedAlpha = OrgBudgetsResponseSchema.parse(budgetAlpha.body);
    expect(parsedAlpha.orgSlug).toBe(ALPHA_ORG.slug);
    expect(parsedAlpha.orgBudgets.find((b) => b.provider === "anthropic")?.limitUsdMicros).toBe("12000000");
    expect(parsedAlpha.accountBudgets.map((a) => a.slug)).toContain("alpha-budget-acct");
    expect(JSON.stringify(parsedAlpha)).not.toContain("beta-secret-budget-acct");
    expect(JSON.stringify(parsedAlpha)).not.toContain("99000000");

    // Alpha project_member lacks provider_account:read -> 403
    await api().get("/budgets").set("Cookie", alphaPmCookie).expect(403);

    // /auth/me ignores query org_id and never leaks Beta membership to Alpha-only user
    const meAlpha = await api()
      .get(`/auth/me?org_id=${fixtures.beta.orgId}&orgSlug=${BETA_ORG.slug}`)
      .set("Cookie", alphaCookie)
      .expect(200);
    const parsedMe = MeResponseSchema.parse(meAlpha.body);
    expect(parsedMe.orgs.map((o) => o.slug)).toEqual([ALPHA_ORG.slug]);
    expect(parsedMe.memberships.map((m) => m.slug)).toEqual([ALPHA_ORG.slug]);
    expect(parsedMe.activeOrg?.slug).toBe(ALPHA_ORG.slug);

    // Alpha-only user cannot switch active org to Beta -> 403 + rbac.denied audit
    const deniedBefore = (
      await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied'")
    ).rows[0]!.n;
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ orgSlug: BETA_ORG.slug, org_id: fixtures.beta.orgId })
      .expect(403);
    const deniedAfter = (
      await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied'")
    ).rows[0]!.n;
    expect(deniedAfter).toBeGreaterThan(deniedBefore);

    // Multi-org user sees only active org in GET /budgets after switching
    const multiAlpha = await api().get("/budgets").set("Cookie", multiCookie).expect(200);
    expect(multiAlpha.body.orgSlug).toBe(ALPHA_ORG.slug);
    await api()
      .post("/auth/active-org")
      .set("Origin", ORIGIN)
      .set("Cookie", multiCookie)
      .send({ orgSlug: BETA_ORG.slug })
      .expect(303);
    const multiBeta = await api().get("/budgets").set("Cookie", multiCookie).expect(200);
    expect(multiBeta.body.orgSlug).toBe(BETA_ORG.slug);
    expect(JSON.stringify(multiBeta.body)).not.toContain("alpha-budget-acct");
  });
});

describe("Group 6 — SDK-1: LLM proxy & sdk_agent run token isolation", () => {
  it("isolates sdk_agent claim, runToken usage attribution, cross-org run tokens, and composite FKs", async () => {
    const betaAcct = await insertProviderAccount(fixtures.beta.orgId, "beta-sdk1-acct", {
      provider: "anthropic",
      usageMode: "api",
    });
    const betaStep = await createSteppedUpSessionCookie(fixtures.beta.userId, fixtures.beta.orgId, "g6-b");
    const betaSecretKey = makeFakeAnthropicKey("betaSdk1");
    await api()
      .put(`/provider-accounts/${betaAcct}/secret`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaStep.cookie)
      .send({ apiKey: betaSecretKey })
      .expect(200);

    // Queue one sdk_agent run in Alpha and one in Beta
    const alphaQueued = await insertSdkTaskAndRun({
      orgId: fixtures.alpha.orgId,
      projectId: fixtures.alpha.projectId,
      workerId: alphaSdkWorkerId,
      userId: fixtures.alpha.userId,
    });
    const betaQueued = await insertSdkTaskAndRun({
      orgId: fixtures.beta.orgId,
      projectId: fixtures.beta.projectId,
      workerId: betaSdkWorkerId,
      userId: fixtures.beta.userId,
    });

    // Beta runner cannot claim on Alpha's instance -> 404
    await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({ workerType: "sdk_agent" })
      .expect(404);

    // Beta is not DEFAULT_BUDGET_ORG -> claim returns { run: null } (ADR-013 §2.8)
    const betaClaim = await api()
      .post(`/worker-api/v1/instances/${betaInstanceId}/claim`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({ workerType: "sdk_agent" })
      .expect(200);
    expect(betaClaim.body).toEqual({ run: null });

    // Alpha claims its sdk_agent run and receives a runToken
    const alphaClaim = await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ workerType: "sdk_agent" })
      .expect(200);
    expect(alphaClaim.body.run?.runId).toBe(alphaQueued.runId);
    const alphaRunToken = alphaClaim.body.run.runToken as string;
    const alphaClaimToken = alphaClaim.body.run.claimToken as string;

    // Even if Beta has a running sdk_agent run + run_llm_tokens row in DB, Beta's runToken is blocked (403)
    const betaRun = await insertSdkTaskAndRun({
      orgId: fixtures.beta.orgId,
      projectId: fixtures.beta.projectId,
      workerId: betaSdkWorkerId,
      userId: fixtures.beta.userId,
      status: "RUNNING",
      instanceId: betaInstanceId,
    });
    const betaRawRunToken = randomBytes(32).toString("base64url");
    await pool.query(
      `INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [betaRun.runId, fixtures.beta.orgId, betaInstanceId, sha256Hex(betaRawRunToken)],
    );
    const betaProxyRes = await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", betaRawRunToken)
      .send({ model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] })
      .expect(403);
    expect(betaProxyRes.body.error?.message).toBe("sdk_agent_disabled_for_org");
    expect(upstreamCalls).toHaveLength(0);

    // Alpha's runToken cannot target Beta via query (?org_id=... -> 400 unsupported_query)
    await api()
      .post(`/llm-proxy/v1/messages?org_id=${fixtures.beta.orgId}&run_id=${betaRun.runId}`)
      .set("content-type", "application/json")
      .set("x-api-key", alphaRunToken)
      .send({ model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] })
      .expect(400);

    // Alpha's runToken with spoofed Beta headers/body fields only charges Alpha and never uses Beta's key
    await api()
      .post("/llm-proxy/v1/messages?beta=true")
      .set("content-type", "application/json")
      .set("x-api-key", alphaRunToken)
      .set("x-org-id", fixtures.beta.orgId)
      .set("x-run-id", betaRun.runId)
      .send({
        model: MODEL,
        max_tokens: 100,
        org_id: fixtures.beta.orgId,
        run_id: betaRun.runId,
        messages: [{ role: "user", content: "hello" }],
      })
      .expect(200);
    expect(upstreamCalls).toHaveLength(1);
    expect(upstreamCalls[0]!.headers["x-api-key"]).not.toBe(betaSecretKey);
    expect(upstreamCalls[0]!.headers["x-api-key"]).not.toBe(alphaRunToken);

    const betaUsage = await pool.query("SELECT 1 FROM provider_usage WHERE org_id = $1", [fixtures.beta.orgId]);
    expect(betaUsage.rowCount).toBe(0);
    const alphaUsage = await pool.query<{ org_id: string; run_id: string }>(
      "SELECT org_id, run_id FROM provider_usage WHERE run_id = $1",
      [alphaQueued.runId],
    );
    expect(alphaUsage.rows).toEqual([{ org_id: fixtures.alpha.orgId, run_id: alphaQueued.runId }]);

    // Token cross-surface misuse -> 401
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("Authorization", `Bearer ${alphaRunToken}`)
      .send({ model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] })
      .expect(401);
    await api()
      .post("/llm-proxy/v1/messages")
      .set("content-type", "application/json")
      .set("x-api-key", ALPHA_RUNNER_TOKEN)
      .send({ model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] })
      .expect(401);
    await api()
      .post(`/worker-api/v1/instances/${alphaInstanceId}/claim`)
      .set("Authorization", `Bearer ${alphaRunToken}`)
      .send({})
      .expect(401);

    // Beta user cancelling or Beta runner completing Alpha's run -> 404, alphaRunToken stays active
    await api()
      .post(`/runs/${alphaQueued.runId}/cancel`)
      .set("Origin", ORIGIN)
      .set("Cookie", betaCookie)
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${alphaQueued.runId}/complete`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({ instanceId: betaInstanceId, claimToken: alphaClaimToken, status: "FAILED", summary: "hijack" })
      .expect(404);

    // DB composite FKs reject cross-org run_llm_tokens and provider_usage
    await expect(
      pool.query(
        `INSERT INTO run_llm_tokens (run_id, org_id, worker_instance_id, token_sha256, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
        [betaQueued.runId, fixtures.alpha.orgId, alphaInstanceId, sha256Hex("cross-org-tok-0001")],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "run_llm_tokens_run_same_org_fk" });

    await expect(
      pool.query(
        `INSERT INTO provider_usage (org_id, provider, model, purpose, status, reserved_usd_micros, run_id)
         VALUES ($1, 'anthropic', $2, 'sdk_agent', 'reserved', 1000, $3)`,
        [fixtures.alpha.orgId, MODEL, betaRun.runId],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "provider_usage_run_same_org_fk" });

    // Clean up active runs so concurrency cap stays free
    await api()
      .post(`/worker-api/v1/runs/${alphaQueued.runId}/complete`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ instanceId: alphaInstanceId, claimToken: alphaClaimToken, status: "SUCCEEDED", summary: "done" })
      .expect(200);
    await pool.query(
      "UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = ANY($1)",
      [[betaQueued.runId, betaRun.runId]],
    );
  });
});

describe("Group 7 — SDK-2a: Tool approvals & run events isolation", () => {
  it("isolates worker-api and session-api tool approvals, inbox, run events, and SSE stream across orgs", async () => {
    const alphaRun = await insertSdkTaskAndRun({
      orgId: fixtures.alpha.orgId,
      projectId: fixtures.alpha.projectId,
      workerId: alphaSdkWorkerId,
      userId: fixtures.alpha.userId,
      status: "RUNNING",
      instanceId: alphaInstanceId,
    });
    const betaRun = await insertSdkTaskAndRun({
      orgId: fixtures.beta.orgId,
      projectId: fixtures.beta.projectId,
      workerId: betaSdkWorkerId,
      userId: fixtures.beta.userId,
      status: "RUNNING",
      instanceId: betaInstanceId,
    });

    const alphaApprovalId = (
      await api()
        .post(`/worker-api/v1/runs/${alphaRun.runId}/tool-approvals`)
        .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
        .send({
          instanceId: alphaInstanceId,
          claimToken: alphaRun.claimToken,
          tool: "Bash",
          inputSummary: "ALPHA_ONLY_APPROVAL_CMD",
        })
        .expect(201)
    ).body.id as string;

    const betaApprovalId = (
      await api()
        .post(`/worker-api/v1/runs/${betaRun.runId}/tool-approvals`)
        .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
        .send({
          instanceId: betaInstanceId,
          claimToken: betaRun.claimToken,
          tool: "Write",
          inputSummary: "BETA_ONLY_APPROVAL_CMD",
        })
        .expect(201)
    ).body.id as string;

    await api()
      .post(`/worker-api/v1/runs/${betaRun.runId}/events`)
      .set("Authorization", `Bearer ${BETA_RUNNER_TOKEN}`)
      .send({
        instanceId: betaInstanceId,
        claimToken: betaRun.claimToken,
        events: [{ seq: 1, kind: "assistant_text", payload: { text: "BETA_SECRET_TIMELINE_EVENT" } }],
      })
      .expect(200);

    // Worker API cross-org calls -> 404 + worker_api.cross_org_denied audit
    const auditBefore = (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'worker_api.cross_org_denied'",
      )
    ).rows[0]!.n;

    await api()
      .post(`/worker-api/v1/runs/${betaRun.runId}/tool-approvals`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({ instanceId: alphaInstanceId, claimToken: betaRun.claimToken, tool: "Bash", inputSummary: "hijack" })
      .expect(404);
    await api()
      .get(`/worker-api/v1/runs/${betaRun.runId}/tool-approvals/${betaApprovalId}?wait=0`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .set("X-Worker-Instance-Id", alphaInstanceId)
      .set("X-Claim-Token", betaRun.claimToken!)
      .expect(404);
    await api()
      .get(`/worker-api/v1/runs/${alphaRun.runId}/tool-approvals/${betaApprovalId}?wait=0`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .set("X-Worker-Instance-Id", alphaInstanceId)
      .set("X-Claim-Token", alphaRun.claimToken!)
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${betaRun.runId}/events`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: alphaInstanceId,
        claimToken: betaRun.claimToken,
        events: [{ seq: 2, kind: "turn", payload: { turn: 99 } }],
      })
      .expect(404);
    await api()
      .post(`/worker-api/v1/runs/${alphaRun.runId}/events`)
      .set("Authorization", `Bearer ${ALPHA_RUNNER_TOKEN}`)
      .send({
        instanceId: betaInstanceId,
        claimToken: alphaRun.claimToken,
        events: [{ seq: 1, kind: "turn", payload: { turn: 99 } }],
      })
      .expect(404);

    const auditAfter = (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'worker_api.cross_org_denied'",
      )
    ).rows[0]!.n;
    expect(auditAfter).toBe(auditBefore + 4);

    // Session API cross-org calls -> 404 (even with spoofed query org_id/project_id)
    await api()
      .get(`/runs/${betaRun.runId}/tool-approvals?org_id=${fixtures.beta.orgId}`)
      .set("Cookie", alphaCookie)
      .expect(404);
    await api()
      .post(`/runs/${betaRun.runId}/tool-approvals/${betaApprovalId}/decision?org_id=${fixtures.beta.orgId}`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ decision: "allow" })
      .expect(404);
    await api()
      .post(`/runs/${alphaRun.runId}/tool-approvals/${betaApprovalId}/decision`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ decision: "allow" })
      .expect(404);
    await api()
      .post(`/runs/${alphaRun.runId}/tool-approvals/${alphaApprovalId}/decision`)
      .set("Origin", ORIGIN)
      .set("Cookie", alphaCookie)
      .send({ decision: "allow", org_id: fixtures.beta.orgId, project_id: fixtures.beta.projectId })
      .expect(422);
    await api()
      .get(`/runs/${betaRun.runId}/events`)
      .set("Cookie", alphaCookie)
      .expect(404);
    await api()
      .get(`/runs/${alphaRun.runId}/events?org_id=${fixtures.beta.orgId}`)
      .set("Cookie", alphaCookie)
      .expect(422);
    await api()
      .get(`/runs/${betaRun.runId}/events/stream`)
      .set("Cookie", alphaCookie)
      .expect(404);
    await api()
      .get(`/runs/${alphaRun.runId}/events/stream?org_id=${fixtures.beta.orgId}`)
      .set("Cookie", alphaCookie)
      .expect(422);

    // Inbox ignores query org_id/project_id and excludes Beta's pending approvals
    const inboxAlpha = await api()
      .get(`/tool-approvals?org_id=${fixtures.beta.orgId}&project_id=${fixtures.beta.projectId}`)
      .set("Cookie", alphaCookie)
      .expect(200);
    const inboxIds = (inboxAlpha.body.items as Array<{ id: string }>).map((a) => a.id);
    expect(inboxIds).toContain(alphaApprovalId);
    expect(inboxIds).not.toContain(betaApprovalId);
    expect(JSON.stringify(inboxAlpha.body)).not.toContain("BETA_ONLY_APPROVAL_CMD");

    // Beta's approval stays pending
    const betaPending = await pool.query<{ status: string }>(
      "SELECT status FROM run_tool_approvals WHERE id = $1",
      [betaApprovalId],
    );
    expect(betaPending.rows[0]?.status).toBe("pending");

    // DB composite FKs reject cross-org run_tool_approvals and run_events
    await expect(
      pool.query(
        `INSERT INTO run_tool_approvals (run_id, org_id, tool, input_summary)
         VALUES ($1, $2, 'Bash', 'cross-org')`,
        [betaRun.runId, fixtures.alpha.orgId],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "run_tool_approvals_run_same_org_fk" });

    await expect(
      pool.query(
        `INSERT INTO run_events (run_id, org_id, seq, kind, payload_redacted)
         VALUES ($1, $2, 99, 'turn', '{}'::jsonb)`,
        [betaRun.runId, fixtures.alpha.orgId],
      ),
    ).rejects.toMatchObject({ code: "23503", constraint: "run_events_run_same_org_fk" });

    await pool.query(
      "UPDATE agent_runs SET status = 'CANCELLED', finished_at = now() WHERE id = ANY($1)",
      [[alphaRun.runId, betaRun.runId]],
    );
  });
});

describe("Group 8 — MO-09: Per-org timezone isolation", () => {
  it("resolves timezone strictly from session org across /auth/me, /usage, /budgets, and /releases/calendar", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    try {
      // 2026-11-30T17:30:00Z = 2026-12-01 00:30 Asia/Ho_Chi_Minh (Dec) = 2026-11-30 17:30 UTC (Nov)
      for (const orgId of [fixtures.alpha.orgId, fixtures.beta.orgId]) {
        await pool.query(
          `INSERT INTO provider_usage (
             org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
             input_tokens, output_tokens, created_at, finished_at
           ) VALUES (
             $1, 'anthropic', $2, 'manager_plan', 'completed',
             1000, 1000, 100, 50, '2026-11-30T17:30:00.000Z', '2026-11-30T17:30:05.000Z'
           )`,
          [orgId, MODEL],
        );
      }

      // /auth/me returns active org's timezone regardless of query params
      const meAlpha = await api()
        .get(`/auth/me?org_id=${fixtures.beta.orgId}&timezone=UTC`)
        .set("Cookie", alphaCookie)
        .expect(200);
      expect(meAlpha.body.activeOrg.timezone).toBe("Asia/Ho_Chi_Minh");

      const meBeta = await api()
        .get(`/auth/me?org_id=${fixtures.alpha.orgId}&timezone=Asia/Ho_Chi_Minh`)
        .set("Cookie", betaCookie)
        .expect(200);
      expect(meBeta.body.activeOrg.timezone).toBe("UTC");

      // /usage slices December by session org timezone; strict query rejects org_id/timezone
      await api().get(`/usage?month=2026-12&org_id=${fixtures.beta.orgId}`).set("Cookie", alphaCookie).expect(400);
      const usageAlphaDec = UsageAnalyticsResponseSchema.parse(
        (await api().get("/usage?month=2026-12").set("Cookie", alphaCookie).expect(200)).body,
      );
      expect(usageAlphaDec.timezone).toBe("Asia/Ho_Chi_Minh");
      expect(usageAlphaDec.daily.map((d) => d.date)).toContain("2026-12-01");

      const usageBetaDec = UsageAnalyticsResponseSchema.parse(
        (await api().get("/usage?month=2026-12").set("Cookie", betaCookie).expect(200)).body,
      );
      expect(usageBetaDec.timezone).toBe("UTC");
      expect(usageBetaDec.totals.requests.total).toBe(0);

      // /budgets uses session org timezone and ignores query timezone/org_id
      const budgetAlpha = OrgBudgetsResponseSchema.parse(
        (await api().get(`/budgets?org_id=${fixtures.beta.orgId}&timezone=UTC`).set("Cookie", alphaCookie).expect(200))
          .body,
      );
      expect(budgetAlpha.timezone).toBe("Asia/Ho_Chi_Minh");

      const budgetBeta = OrgBudgetsResponseSchema.parse(
        (await api().get(`/budgets?org_id=${fixtures.alpha.orgId}&timezone=Asia/Ho_Chi_Minh`).set("Cookie", betaCookie).expect(200))
          .body,
      );
      expect(budgetBeta.timezone).toBe("UTC");

      // /releases/calendar uses session org timezone and rejects strict query org_id/timezone
      await api()
        .get(`/releases/calendar?month=2026-12&org_id=${fixtures.beta.orgId}`)
        .set("Cookie", alphaCookie)
        .expect(422);
      const calAlpha = ReleaseCalendarResponseSchema.parse(
        (await api().get("/releases/calendar?month=2026-12").set("Cookie", alphaCookie).expect(200)).body,
      );
      expect(calAlpha.timezone).toBe("Asia/Ho_Chi_Minh");

      const calBeta = ReleaseCalendarResponseSchema.parse(
        (await api().get("/releases/calendar?month=2026-12").set("Cookie", betaCookie).expect(200)).body,
      );
      expect(calBeta.timezone).toBe("UTC");
    } finally {
      vi.useRealTimers();
    }
  });
});
