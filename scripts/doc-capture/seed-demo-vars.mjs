#!/usr/bin/env node
/**
 * Creates fake demo entities via local API for DOC_CAPTURE_OUT mode in tests/e2e/run-local.sh.
 * Outputs JSON: { taskNumber, runId, productSlug, ticketId }.
 *
 * Note: /support/[slug] routes take the PROJECT slug (example-project), not the support product slug;
 * seed_demo_v1.json therefore uses /support/example-project literally (P9-03E). productSlug stays in the
 * output for callers that need the product identity.
 *
 * P9-03E also seeds the fake rows that sensitive routes need so their data-capture-mask regions render:
 * - /provider-accounts: one fake anthropic provider account (no key is ever set);
 * - /projects/example-project/members: assigns the fake project_member user (default 900000006, which
 *   tests/e2e/run-local.sh allowlists and grants role project_member before this script runs).
 * The release manifest for /approvals is created by run-local.sh with the existing admin CLI
 * (`release manifest create`) from scripts/doc-capture/demo-release-manifest.json.
 */
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE_NAME, validateLocalBaseUrl } from "./run-capture.mjs";

const __filename = fileURLToPath(import.meta.url);
const VAR_VALUE_RE = /^[A-Za-z0-9-]+$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const HOST_ORIGIN = "https://support-host.example.com";
const PROJECT_SLUG = "example-project";
const PRODUCT_SLUG = "example-product";
const PROVIDER_ACCOUNT_SLUG = "demo-claude-test-01";
export const DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID = 900000006;

function signIdentityToken(payload, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = crypto.createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

async function postJson(url, body, headers, allowedStatuses = [200, 201]) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!allowedStatuses.includes(res.status)) {
    throw new Error(`POST ${new URL(url).pathname} failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : {};
}

export async function seedDemoVars({
  baseUrl,
  adminToken,
  supportSecret,
  projectMemberGithubUserId = DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID,
}) {
  const origin = validateLocalBaseUrl(baseUrl);
  if (!adminToken || typeof adminToken !== "string") {
    throw new Error("Missing admin session token");
  }
  if (!supportSecret || typeof supportSecret !== "string") {
    throw new Error("Missing support HMAC secret");
  }
  if (!Number.isSafeInteger(projectMemberGithubUserId) || projectMemberGithubUserId <= 0) {
    throw new Error("Invalid project member GitHub user id");
  }

  const authHeaders = {
    origin,
    cookie: `${SESSION_COOKIE_NAME}=${adminToken}`,
  };

  // 1. Create a task in example-project and move to TODO
  const task = await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/tasks`,
    { title: "Example Demo Task", description: "Fake task for documentation capture." },
    authHeaders,
    [201],
  );
  const taskNumber = String(task.number);

  await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/tasks/${taskNumber}/transitions`,
    { expectedFrom: "BACKLOG", to: "TODO" },
    authHeaders,
    [200, 201],
  );

  // 2. Create mock worker and dispatch a mock run
  await postJson(
    `${origin}/api/workers`,
    {
      slug: "mock-demo-worker",
      name: "Mock Demo Worker",
      type: "mock",
      workspacePath: "/srv/e2e/mock-demo",
      projectSlug: PROJECT_SLUG,
    },
    authHeaders,
    [201, 409],
  );

  const run = await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/tasks/${taskNumber}/dispatch`,
    { workerSlug: "mock-demo-worker" },
    authHeaders,
    [200, 201],
  );
  const runId = String(run.id);

  // 3. Create support product + staging env + release + fake ticket
  await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/support-product`,
    {
      product_slug: PRODUCT_SLUG,
      display_name: "Example Product",
      status: "active",
    },
    authHeaders,
    [201, 409],
  );

  const envData = await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/support-product/environments`,
    {
      environment: "staging",
      allowed_origins: [HOST_ORIGIN],
      identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_E2E",
    },
    authHeaders,
    [201],
  );

  await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/support-product/environments/staging/releases`,
    {
      release_version: "1.0.0",
      target_sha: "2".repeat(40),
      release_manifest_digest: `sha256:${"b".repeat(64)}`,
      deployed_at: "2026-12-07T01:00:00.000Z",
    },
    authHeaders,
    [201],
  );

  const now = Math.floor(Date.now() / 1000);
  const identityToken = signIdentityToken(
    {
      v: 1,
      product: PRODUCT_SLUG,
      env: "staging",
      sub: "usr_demo_900000001",
      tenant: `a1b2c3d4${"e".repeat(56)}`,
      iat: now - 10,
      exp: now + 300,
      nonce: `demo_${crypto.randomBytes(12).toString("hex")}`,
    },
    supportSecret,
  );

  const hsData = await postJson(
    `${origin}/api/support/embed/handshake`,
    {
      publishable_key_id: envData.publishable_key_id,
      host_origin: HOST_ORIGIN,
      sdk_version: "1.0.0",
      release_version: "1.0.0",
      identity_token: identityToken,
    },
    {},
    [200],
  );

  const ticket = await postJson(
    `${origin}/api/support/embed/tickets`,
    {
      kind: "bug",
      title: "Test Demo Ticket",
      description: "Fake ticket for documentation capture.",
      evidence: { page: "/dashboard" },
      evidence_consent: true,
    },
    { authorization: `Bearer ${hsData.conversation_token}` },
    [201],
  );
  const ticketId = String(ticket.id);

  // 4. Fake provider account (P9-03E): gives /provider-accounts a masked "Cấu hình secret" cell.
  await postJson(
    `${origin}/api/provider-accounts`,
    {
      slug: PROVIDER_ACCOUNT_SLUG,
      name: "Claude Test 01",
      provider: "anthropic",
      description: "Fake provider account for documentation capture.",
    },
    authHeaders,
    [201, 409],
  );

  // 5. Assign the fake project_member user (P9-03E): gives /projects/:slug/members a masked row.
  await postJson(
    `${origin}/api/projects/${PROJECT_SLUG}/members`,
    { githubUserId: projectMemberGithubUserId, access: "read" },
    authHeaders,
    [200],
  );

  const result = {
    taskNumber,
    runId,
    productSlug: PRODUCT_SLUG,
    ticketId,
  };
  for (const [k, v] of Object.entries(result)) {
    if (!VAR_VALUE_RE.test(v)) {
      throw new Error(`Invalid generated var '${k}': ${v}`);
    }
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const argv = process.argv.slice(2);
  let baseUrl = null;
  let envName = "ADMIN_TOKEN";
  let projectMemberGithubUserId = DEFAULT_PROJECT_MEMBER_GITHUB_USER_ID;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--base-url") baseUrl = argv[++i];
    else if (argv[i] === "--session-cookie-from-env") envName = argv[++i];
    else if (argv[i] === "--project-member-github-id") projectMemberGithubUserId = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!ENV_NAME_RE.test(envName)) {
    throw new Error(`Invalid env var name: ${envName}`);
  }
  seedDemoVars({
    baseUrl,
    adminToken: process.env[envName],
    supportSecret: process.env.AIDEV_SECRET_SUPPORT_E2E,
    projectMemberGithubUserId,
  })
    .then((vars) => {
      process.stdout.write(`${JSON.stringify(vars)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`seed-demo-vars failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
