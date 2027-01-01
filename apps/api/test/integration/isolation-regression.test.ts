import { type INestApplication } from "@nestjs/common";
import {
  createPool,
  grantRole,
  migrateUp,
  seed,
  type Pool,
} from "@aidevteam/db";
import { API_OPERATIONS } from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import type { InstallationRepoSyncClient } from "../../src/github/installation-repo-sync.service";
import { testConfig } from "../helpers";
import {
  CROSS_ORG_CASES,
  EXEMPT_OPERATIONS,
  getAllOperationKeys,
  isProjectScopedPath,
  opKey,
  PROJECT_SCOPED_CASES,
  type OrgResources,
} from "../isolation-cases";

/**
 * P10-02A: Exhaustive Cross-Org & Cross-Project Isolation Regression Suite.
 *
 * Actors:
 *   - admin_a (900000001): org_admin in org-test-a
 *   - pm_a    (900000004): project_member in org-test-a, assigned ONLY to proj-a-assigned
 *   - admin_b (900000005): org_admin in org-test-b
 *   - pm_b    (900000006): project_member in org-test-b
 *   - extra_a (900000008): allowlisted user with no roles (used for session_write test)
 */

const ORIGIN = "https://cc.example.com";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let orgAUnassigned!: OrgResources;
const orgAAssignedSlug = "proj-a-assigned";
let orgB!: OrgResources;
let orgBMarkers: string[] = [];
let orgAUnassignedMarkers: string[] = [];

type OrgDbSnapshot = Record<string, { count: number; maxUpdated: string | null }>;
let initialOrgBSnapshot: OrgDbSnapshot = {};

async function sessionFor(
  githubUserId: number,
  activeOrgSlug: string,
  withStepUp = false,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const orgRes = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
  const activeOrgId = orgRes.rows[0]!.id;
  let stepUpCredId: string | null = null;
  if (withStepUp) {
    const cred = await pool.query<{ id: string }>(
      `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
       SELECT id, $2, 'iso-test-passkey', '\\x01020304'::bytea, 1
         FROM users WHERE github_user_id = $1
       RETURNING id`,
      [githubUserId, `iso-cred-${githubUserId}-${randomBytes(8).toString("hex")}`],
    );
    stepUpCredId = cred.rows[0]!.id;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
     SELECT id, $2, now() + interval '1 hour', $3, CASE WHEN $4::uuid IS NOT NULL THEN now() ELSE NULL END, $4
       FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId, stepUpCredId],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const api = () => request(app.getHttpServer());

function sendReq(
  method: "get" | "post" | "patch" | "put" | "delete",
  path: string,
  who: string,
  opts?: { query?: Record<string, string>; body?: Record<string, unknown> },
) {
  let req = api()[method](path).set("Origin", ORIGIN).set("Cookie", as(who));
  if (opts?.query) {
    req = req.query(opts.query);
  }
  if (method !== "get") {
    req = req.send(opts?.body ?? {});
  }
  return req;
}

const ORG_SCOPED_TABLES: ReadonlyArray<{ table: string; orgCol: string; hasUpdatedAt: boolean }> = [
  { table: "orgs", orgCol: "id", hasUpdatedAt: true },
  { table: "roles", orgCol: "org_id", hasUpdatedAt: false },
  { table: "role_bindings", orgCol: "org_id", hasUpdatedAt: false },
  { table: "projects", orgCol: "org_id", hasUpdatedAt: true },
  { table: "provider_accounts", orgCol: "org_id", hasUpdatedAt: true },
  { table: "provider_secrets", orgCol: "org_id", hasUpdatedAt: false },
  { table: "workers", orgCol: "org_id", hasUpdatedAt: true },
  { table: "agents", orgCol: "org_id", hasUpdatedAt: true },
  { table: "agent_config_versions", orgCol: "org_id", hasUpdatedAt: false },
  { table: "milestones", orgCol: "org_id", hasUpdatedAt: true },
  { table: "epics", orgCol: "org_id", hasUpdatedAt: true },
  { table: "sprints", orgCol: "org_id", hasUpdatedAt: true },
  { table: "tasks", orgCol: "org_id", hasUpdatedAt: true },
  { table: "agent_runs", orgCol: "org_id", hasUpdatedAt: false },
  { table: "run_patch_proposals", orgCol: "org_id", hasUpdatedAt: false },
  { table: "worktree_leases", orgCol: "org_id", hasUpdatedAt: false },
  { table: "project_assignments", orgCol: "org_id", hasUpdatedAt: false },
  { table: "task_dependencies", orgCol: "org_id", hasUpdatedAt: false },
  { table: "task_comments", orgCol: "org_id", hasUpdatedAt: false },
  { table: "project_repositories", orgCol: "org_id", hasUpdatedAt: false },
  { table: "task_pull_requests", orgCol: "org_id", hasUpdatedAt: false },
  { table: "pr_reviews", orgCol: "org_id", hasUpdatedAt: false },
  { table: "fix_loop_escalations", orgCol: "org_id", hasUpdatedAt: false },
  { table: "release_manifests", orgCol: "org_id", hasUpdatedAt: false },
  { table: "release_trains", orgCol: "org_id", hasUpdatedAt: true },
  { table: "hotfixes", orgCol: "org_id", hasUpdatedAt: true },
  { table: "hotfix_events", orgCol: "org_id", hasUpdatedAt: false },
  { table: "release_approvals", orgCol: "org_id", hasUpdatedAt: false },
  { table: "release_approval_verifications", orgCol: "org_id", hasUpdatedAt: true },
  { table: "notification_outbox", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_products", orgCol: "org_id", hasUpdatedAt: true },
  { table: "support_product_connector_configs", orgCol: "org_id", hasUpdatedAt: true },
  { table: "support_product_environments", orgCol: "org_id", hasUpdatedAt: true },
  { table: "support_product_releases", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_tenants", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_token_nonces", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_conversations", orgCol: "org_id", hasUpdatedAt: true },
  { table: "support_messages", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_kb_documents", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_kb_edit_proposals", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_tickets", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_ticket_evidence_links", orgCol: "org_id", hasUpdatedAt: true },
  { table: "support_ticket_fix_verifications", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_ticket_hotfix_links", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_ticket_task_links", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_ticket_severity_decisions", orgCol: "org_id", hasUpdatedAt: false },
  { table: "support_ticket_duplicate_links", orgCol: "org_id", hasUpdatedAt: false },
  { table: "provider_usage", orgCol: "org_id", hasUpdatedAt: false },
  { table: "org_budgets", orgCol: "org_id", hasUpdatedAt: true },
  { table: "runner_credentials", orgCol: "org_id", hasUpdatedAt: false },
  { table: "org_github_installations", orgCol: "org_id", hasUpdatedAt: false },
  { table: "github_webhook_deliveries", orgCol: "org_id", hasUpdatedAt: false },
  { table: "worker_instances", orgCol: "org_id", hasUpdatedAt: false },
  { table: "run_llm_tokens", orgCol: "org_id", hasUpdatedAt: false },
  { table: "run_tool_approvals", orgCol: "org_id", hasUpdatedAt: false },
  { table: "run_events", orgCol: "org_id", hasUpdatedAt: false },
  { table: "docs_drafts", orgCol: "org_id", hasUpdatedAt: true },
  { table: "docs_publications", orgCol: "org_id", hasUpdatedAt: false },
  { table: "deployment_records", orgCol: "org_id", hasUpdatedAt: false },
  { table: "audit_events", orgCol: "org_id", hasUpdatedAt: false },
];

/**
 * Tables in `public` that contain an `org_id` column yet are intentionally excluded
 * from `ORG_SCOPED_TABLES` snapshots. Every entry must explain why it is exempt.
 */
const EXEMPT_ORG_ID_TABLES: Readonly<Record<string, string>> = {};

async function snapshotOrgDb(orgId: string): Promise<OrgDbSnapshot> {
  const entries = await Promise.all(
    ORG_SCOPED_TABLES.map(async ({ table, orgCol, hasUpdatedAt }) => {
      const sql = hasUpdatedAt
        ? `SELECT count(*)::int AS count, max(updated_at) AS max_updated FROM ${table} WHERE ${orgCol} = $1`
        : `SELECT count(*)::int AS count, NULL::timestamptz AS max_updated FROM ${table} WHERE ${orgCol} = $1`;
      const res = await pool.query<{ count: number; max_updated: Date | null }>(sql, [orgId]);
      const row = res.rows[0]!;
      return [
        table,
        {
          count: Number(row.count),
          maxUpdated: row.max_updated ? row.max_updated.toISOString() : null,
        },
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}

function assertNoLeakMarkers(rawText: string, markers: readonly string[], context: string): void {
  for (const marker of markers) {
    expect(
      rawText.includes(marker),
      `Response leak detected in ${context}: found forbidden marker "${marker}"`,
    ).toBe(false);
  }
}

function serializeResponse(res: request.Response): string {
  if (res.text && res.text.length > 0) return res.text;
  return JSON.stringify(res.body ?? "");
}

async function seedFullProjectResources(params: {
  who: string;
  orgId: string;
  orgSlug: string;
  orgName: string;
  prefix: string;
  projectSlug: string;
  projectName: string;
  providerAccountSlug: string;
  providerAccountName: string;
  workerSlug: string;
  workerName: string;
  agentSlug: string;
  agentName: string;
  milestoneSlug: string;
  milestoneTitle: string;
  epicSlug: string;
  epicTitle: string;
  sprintName: string;
  taskTitle: string;
  task2Title: string;
  repoId: number;
  repoFullName: string;
  prNumber: number;
  prTitle: string;
  prHeadSha: string;
  supportProductSlug: string;
  supportProductName: string;
  kbDocKey: string;
  kbDocTitle: string;
  manifestDigest: string;
  targetSha: string;
  hotfixIncidentId: string;
  sourceCommentId: number;
  adminGithubUserId: number;
  pmGithubUserId: number;
}): Promise<OrgResources> {
  const adminUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = $1", [
      params.adminGithubUserId,
    ])
  ).rows[0]!.id;

  // 1. Provider Account
  await sendReq("post", "/provider-accounts", params.who, {
    body: {
      slug: params.providerAccountSlug,
      name: params.providerAccountName,
      provider: "anthropic",
    },
  }).expect(201);
  await sendReq("post", `/provider-accounts/${params.providerAccountSlug}/license`, params.who, {
    body: { licenseStatus: "approved" },
  }).expect(200);
  const providerAccountId = (
    await pool.query<{ id: string }>(
      "SELECT id FROM provider_accounts WHERE org_id = $1 AND slug = $2",
      [params.orgId, params.providerAccountSlug],
    )
  ).rows[0]!.id;

  // 2. Project
  await sendReq("post", "/projects", params.who, {
    body: { slug: params.projectSlug, name: params.projectName },
  }).expect(201);
  const projectId = (
    await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND slug = $2", [
      params.orgId,
      params.projectSlug,
    ])
  ).rows[0]!.id;

  // 3. Worker
  await sendReq("post", "/workers", params.who, {
    body: {
      slug: params.workerSlug,
      name: params.workerName,
      type: "mock",
      workspacePath: `/srv/workspaces/${params.workerSlug}`,
      projectSlug: params.projectSlug,
    },
  }).expect(201);
  const workerId = (
    await pool.query<{ id: string }>("SELECT id FROM workers WHERE org_id = $1 AND slug = $2", [
      params.orgId,
      params.workerSlug,
    ])
  ).rows[0]!.id;

  // 4. Agent
  await sendReq("post", "/agents", params.who, {
    body: {
      slug: params.agentSlug,
      name: params.agentName,
      providerAccountSlug: params.providerAccountSlug,
    },
  }).expect(201);
  const agentId = (
    await pool.query<{ id: string }>("SELECT id FROM agents WHERE org_id = $1 AND slug = $2", [
      params.orgId,
      params.agentSlug,
    ])
  ).rows[0]!.id;

  // 5. Milestone, Epic, Sprint
  await sendReq("post", `/projects/${params.projectSlug}/milestones`, params.who, {
    body: { slug: params.milestoneSlug, title: params.milestoneTitle, dueDate: "2026-12-30" },
  }).expect(201);
  const milestoneId = (
    await pool.query<{ id: string }>(
      "SELECT id FROM milestones WHERE org_id = $1 AND project_id = $2 AND slug = $3",
      [params.orgId, projectId, params.milestoneSlug],
    )
  ).rows[0]!.id;

  await sendReq("post", `/projects/${params.projectSlug}/epics`, params.who, {
    body: {
      slug: params.epicSlug,
      title: params.epicTitle,
      milestoneSlug: params.milestoneSlug,
    },
  }).expect(201);
  const epicId = (
    await pool.query<{ id: string }>(
      "SELECT id FROM epics WHERE org_id = $1 AND project_id = $2 AND slug = $3",
      [params.orgId, projectId, params.epicSlug],
    )
  ).rows[0]!.id;

  const sprintRes = await sendReq("post", `/projects/${params.projectSlug}/sprints`, params.who, {
    body: { name: params.sprintName, startDate: "2026-12-01", endDate: "2026-12-14" },
  }).expect(201);
  const sprintNumber = sprintRes.body.number as number;
  const sprintId = (
    await pool.query<{ id: string }>(
      "SELECT id FROM sprints WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [params.orgId, projectId, sprintNumber],
    )
  ).rows[0]!.id;

  // 6. Tasks + dependency + contract + comment + dispatch run
  const t1Res = await sendReq("post", `/projects/${params.projectSlug}/tasks`, params.who, {
    body: {
      title: params.taskTitle,
      agentSlug: params.agentSlug,
      epicSlug: params.epicSlug,
      sprintNumber,
    },
  }).expect(201);
  const taskNumber = t1Res.body.number as number;
  const task1Id = (
    await pool.query<{ id: string }>(
      "SELECT id FROM tasks WHERE org_id = $1 AND project_id = $2 AND number = $3",
      [params.orgId, projectId, taskNumber],
    )
  ).rows[0]!.id;

  const t2Res = await sendReq("post", `/projects/${params.projectSlug}/tasks`, params.who, {
    body: {
      title: params.task2Title,
      agentSlug: params.agentSlug,
    },
  }).expect(201);
  const task2Number = t2Res.body.number as number;

  await sendReq(
    "post",
    `/projects/${params.projectSlug}/tasks/${task2Number}/dependencies`,
    params.who,
    { body: { dependsOn: taskNumber } },
  ).expect(200);

  await sendReq(
    "put",
    `/projects/${params.projectSlug}/tasks/${taskNumber}/contract`,
    params.who,
    {
      body: {
        version: 1,
        objective: `${params.prefix} objective`,
        acceptanceCriteria: [{ id: "AC-1", text: `${params.prefix} acceptance` }],
        allowedPaths: ["apps/api/**"],
        forbiddenPaths: [],
        testCommands: [["pnpm", "test"]],
        outOfScope: [],
      },
    },
  ).expect(200);

  await sendReq(
    "post",
    `/projects/${params.projectSlug}/tasks/${taskNumber}/comments`,
    params.who,
    { body: { body: `${params.prefix} secret comment` } },
  ).expect(201);

  await sendReq(
    "post",
    `/projects/${params.projectSlug}/tasks/${taskNumber}/transitions`,
    params.who,
    { body: { expectedFrom: "BACKLOG", to: "TODO" } },
  ).expect(200);

  const runRes = await sendReq(
    "post",
    `/projects/${params.projectSlug}/tasks/${taskNumber}/dispatch`,
    params.who,
    { body: { workerSlug: params.workerSlug } },
  ).expect(201);
  const runId = runRes.body.id as string;

  // 7. GitHub repo, PR, task_pull_requests, pr_review, fix_loop_escalation
  await pool.query(
    `INSERT INTO github_repositories (id, full_name, private, archived, default_branch)
     VALUES ($1, $2, true, false, 'main')
     ON CONFLICT (id) DO NOTHING`,
    [params.repoId, params.repoFullName],
  );
  await pool.query(
    `INSERT INTO project_repositories (org_id, project_id, repo_id)
     VALUES ($1, $2, $3)`,
    [params.orgId, projectId, params.repoId],
  );
  await pool.query(
    `INSERT INTO github_pull_requests (
       repo_id, number, gh_id, title, state, merged, draft,
       head_ref, head_sha, base_ref, base_sha, author_login, html_url, gh_updated_at
     ) VALUES (
       $1, $2, $3, $4, 'open', false, false,
       $5, $6, 'main', $7, $8, $9, now()
     )`,
    [
      params.repoId,
      params.prNumber,
      params.repoId * 10 + params.prNumber,
      params.prTitle,
      `feat/${params.prefix}-pr`,
      params.prHeadSha,
      "0".repeat(40),
      `test-user-${params.adminGithubUserId}`,
      `https://github.com/${params.repoFullName}/pull/${params.prNumber}`,
    ],
  );
  await pool.query(
    `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by)
     VALUES ($1, $2, $3, $4, $5, 'branch')`,
    [params.orgId, projectId, task1Id, params.repoId, params.prNumber],
  );
  const reviewId = (
    await pool.query<{ id: string }>(
      `INSERT INTO pr_reviews (
         org_id, project_id, task_id, repo_id, pr_number, head_sha, base_sha,
         status, verdict, summary, requested_by, completed_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         'completed', 'CHANGES_REQUIRED', $8, $9, now()
       ) RETURNING id`,
      [
        params.orgId,
        projectId,
        task1Id,
        params.repoId,
        params.prNumber,
        params.prHeadSha,
        "0".repeat(40),
        `${params.prefix} PR review summary`,
        adminUserId,
      ],
    )
  ).rows[0]!.id;

  const escalationId = (
    await pool.query<{ id: string }>(
      `INSERT INTO fix_loop_escalations (org_id, task_id, repo_id, pr_number, review_id, reason)
       VALUES ($1, $2, $3, $4, $5, 'max_attempts') RETURNING id`,
      [params.orgId, task1Id, params.repoId, params.prNumber, reviewId],
    )
  ).rows[0]!.id;

  // 8. Provider usage (current month)
  await pool.query(
    `INSERT INTO provider_usage (
       org_id, provider, model, purpose, status, reserved_usd_micros, cost_usd_micros,
       input_tokens, output_tokens, finished_at
     ) VALUES ($1, 'anthropic', $2, 'coding_patch', 'completed', 1000, 777, 123, 456, now())`,
    [params.orgId, `claude-${params.prefix}-model`],
  );

  // 9. Release manifest, release train, hotfix, release approval
  const manifestId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, $3, $4, '1.0.0', 'release_train', $5, $6) RETURNING id`,
      [
        params.orgId,
        projectId,
        params.manifestDigest,
        params.targetSha,
        JSON.stringify({
          manifest_version: 1,
          project_slug: params.projectSlug,
          release_version: "1.0.0",
          kind: "release_train",
          target_sha: params.targetSha,
          images: [{ name: "api", ref: `ghcr.io/example-org/${params.prefix}@${params.manifestDigest}` }],
          pipeline_runs: [{ workflow: "ci", run_id: `${params.prefix}-run-1` }],
          pull_requests: [params.prNumber],
          migrations: [],
          rollback_plan: `Rollback ${params.prefix}`,
          policy_version: "1.0.4",
        }),
        params.adminGithubUserId,
      ],
    )
  ).rows[0]!.id;

  const trainId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
       VALUES ($1, $2, CURRENT_DATE, 'open', $3) RETURNING id`,
      [params.orgId, projectId, params.adminGithubUserId],
    )
  ).rows[0]!.id;
  await pool.query(
    `UPDATE release_trains SET state = 'manifest_attached', manifest_id = $2 WHERE id = $1`,
    [trainId, manifestId],
  );

  await pool.query(
    `INSERT INTO hotfixes (
       org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
     ) VALUES (
       $1, $2, $3, 'SEV1', 'Fake emergency justification at least 20 chars long.', 'INCIDENT_CONFIRMED', $4
     )`,
    [params.orgId, projectId, params.hotfixIncidentId, params.adminGithubUserId],
  );

  const approvalId = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_approvals (
         org_id, project_id, manifest_id, environment, decision, target_sha,
         release_manifest_digest, pipeline_run_id, approver_github_user_id,
         source_comment_id, source_repo_id, source_comment_url, decided_at
       ) VALUES (
         $1, $2, $3, 'uat', 'approved', $4, $5, $6, $7, $8, $9, $10, now()
       ) RETURNING id`,
      [
        params.orgId,
        projectId,
        manifestId,
        params.targetSha,
        params.manifestDigest,
        `${params.prefix}-pipe-1`,
        params.adminGithubUserId,
        params.sourceCommentId,
        params.repoId,
        `https://github.com/${params.repoFullName}/pull/${params.prNumber}#issuecomment-${params.sourceCommentId}`,
      ],
    )
  ).rows[0]!.id;

  // 10. Support Product, Environment, Release, KB Document
  const spRes = await sendReq("post", `/projects/${params.projectSlug}/support-product`, params.who, {
    body: { product_slug: params.supportProductSlug, display_name: params.supportProductName },
  }).expect(201);
  const supportProductId = spRes.body.id as string;

  const envRes = await sendReq(
    "post",
    `/projects/${params.projectSlug}/support-product/environments`,
    params.who,
    {
      body: {
        environment: "staging",
        allowed_origins: [`https://${params.projectSlug}.example.com`],
        identity_verification_secret_ref: `env:AIDEV_SECRET_SUPPORT_${params.prefix.toUpperCase()}_STG`,
      },
    },
  ).expect(201);
  const supportEnvId = envRes.body.id as string;

  await sendReq(
    "post",
    `/projects/${params.projectSlug}/support-product/environments/staging/releases`,
    params.who,
    {
      body: {
        release_version: "1.0.0",
        target_sha: params.targetSha,
        deployed_at: "2026-12-07T09:00:00Z",
      },
    },
  ).expect(201);

  const kbRes = await sendReq("post", `/support/products/${supportProductId}/kb/documents`, params.who, {
    body: {
      doc_key: params.kbDocKey,
      title: params.kbDocTitle,
      body_markdown: `Confidential ${params.prefix} knowledge base article.`,
    },
  }).expect(201);
  const kbDocId = kbRes.body.id as string;

  // 11. Grab latest audit event for this org
  const auditEventId = Number(
    (
      await pool.query<{ id: string }>(
        "SELECT id::text FROM audit_events WHERE org_id = $1 ORDER BY id DESC LIMIT 1",
        [params.orgId],
      )
    ).rows[0]!.id,
  );

  return {
    orgId: params.orgId,
    orgSlug: params.orgSlug,
    orgName: params.orgName,
    projectId,
    projectSlug: params.projectSlug,
    projectName: params.projectName,
    providerAccountId,
    providerAccountSlug: params.providerAccountSlug,
    providerAccountName: params.providerAccountName,
    workerId,
    workerSlug: params.workerSlug,
    workerName: params.workerName,
    agentId,
    agentSlug: params.agentSlug,
    agentName: params.agentName,
    milestoneId,
    milestoneSlug: params.milestoneSlug,
    milestoneTitle: params.milestoneTitle,
    epicId,
    epicSlug: params.epicSlug,
    epicTitle: params.epicTitle,
    sprintId,
    sprintNumber,
    sprintName: params.sprintName,
    taskNumber,
    task2Number,
    taskTitle: params.taskTitle,
    task2Title: params.task2Title,
    runId,
    repoId: params.repoId,
    repoFullName: params.repoFullName,
    prNumber: params.prNumber,
    prTitle: params.prTitle,
    reviewId,
    escalationId,
    manifestId,
    manifestDigest: params.manifestDigest,
    approvalId,
    hotfixIncidentId: params.hotfixIncidentId,
    supportProductId,
    supportProductSlug: params.supportProductSlug,
    supportProductName: params.supportProductName,
    supportEnv: "staging",
    supportEnvId,
    kbDocId,
    kbDocKey: params.kbDocKey,
    kbDocTitle: params.kbDocTitle,
    auditEventId,
    adminGithubUserId: params.adminGithubUserId,
    pmGithubUserId: params.pmGithubUserId,
  };
}

let crossOrgDirectCount = 0;
let crossOrgListCount = 0;
let crossOrgWriteCount = 0;
let projectScopedCount = 0;

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required for integration tests");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000001, 900000004, 900000005, 900000006, 900000008]) {
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-isolation-test') ON CONFLICT DO NOTHING",
      [id],
    );
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000004, "org-test-a", "project_member");
  await grantRole(pool, 900000005, "org-test-b", "org_admin");
  await grantRole(pool, 900000006, "org-test-b", "project_member");

  tokens.admin_a = await sessionFor(900000001, "org-test-a", true);
  tokens.pm_a = await sessionFor(900000004, "org-test-a");
  tokens.admin_b = await sessionFor(900000005, "org-test-b");

  app = await createApp({
    config: testConfig({ databaseUrl: url }),
    pool,
    githubClient: noGithub,
  });
  await app.init();

  const orgRows = (await pool.query<{ id: string; slug: string; name: string }>("SELECT id, slug, name FROM orgs")).rows;
  const orgARow = orgRows.find((r) => r.slug === "org-test-a")!;
  const orgBRow = orgRows.find((r) => r.slug === "org-test-b")!;

  // Org A: assigned project for pm_a (with task + run so pm_a lists are non-empty)
  await sendReq("post", "/projects", "admin_a", {
    body: { slug: orgAAssignedSlug, name: "OrgA Assigned Project" },
  }).expect(201);
  await sendReq("post", `/projects/${orgAAssignedSlug}/members`, "admin_a", {
    body: { githubUserId: 900000004, access: "write" },
  }).expect(200);
  await sendReq("post", "/workers", "admin_a", {
    body: {
      slug: "worker-a-assigned",
      name: "Worker A Assigned",
      type: "mock",
      workspacePath: "/srv/workspaces/worker-a-assigned",
      projectSlug: orgAAssignedSlug,
    },
  }).expect(201);
  const tAssigned = await sendReq("post", `/projects/${orgAAssignedSlug}/tasks`, "admin_a", {
    body: { title: "Assigned Project Task" },
  }).expect(201);
  await sendReq("post", `/projects/${orgAAssignedSlug}/tasks/${tAssigned.body.number}/transitions`, "admin_a", {
    body: { expectedFrom: "BACKLOG", to: "TODO" },
  }).expect(200);
  await sendReq("post", `/projects/${orgAAssignedSlug}/tasks/${tAssigned.body.number}/dispatch`, "admin_a", {
    body: { workerSlug: "worker-a-assigned" },
  }).expect(201);

  // Org A (unassigned project X) and Org B (full resources) seeded in parallel on disjoint tenants
  [orgAUnassigned, orgB] = await Promise.all([
    seedFullProjectResources({
      who: "admin_a",
      orgId: orgARow.id,
      orgSlug: orgARow.slug,
      orgName: orgARow.name,
      prefix: "orga_unassigned",
      projectSlug: "proj-a-unassigned",
      projectName: "OrgA Unassigned Secret Project",
      providerAccountSlug: "pa-a-iso",
      providerAccountName: "OrgA Secret PA",
      workerSlug: "worker-a-iso",
      workerName: "OrgA Secret Worker",
      agentSlug: "agent-a-iso",
      agentName: "OrgA Secret Agent",
      milestoneSlug: "ms-a-unassigned",
      milestoneTitle: "OrgA Unassigned Secret Milestone",
      epicSlug: "epic-a-unassigned",
      epicTitle: "OrgA Unassigned Secret Epic",
      sprintName: "OrgA Unassigned Secret Sprint",
      taskTitle: "OrgA Unassigned Secret Task One",
      task2Title: "OrgA Unassigned Secret Task Two",
      repoId: 9000000902,
      repoFullName: "example-org/orga-unassigned-repo",
      prNumber: 101,
      prTitle: "OrgA Unassigned Secret PR",
      prHeadSha: "3".repeat(40),
      supportProductSlug: "prod-a-unassigned",
      supportProductName: "OrgA Unassigned Support Product",
      kbDocKey: "kb-a-unassigned",
      kbDocTitle: "OrgA Unassigned Secret KB",
      manifestDigest: `sha256:${"3".repeat(64)}`,
      targetSha: "3".repeat(40),
      hotfixIncidentId: "INC-20261207-101",
      sourceCommentId: 900000201,
      adminGithubUserId: 900000001,
      pmGithubUserId: 900000004,
    }),
    seedFullProjectResources({
      who: "admin_b",
      orgId: orgBRow.id,
      orgSlug: orgBRow.slug,
      orgName: orgBRow.name,
      prefix: "orgb_iso",
      projectSlug: "proj-b-iso",
      projectName: "OrgB Secret Project Iso",
      providerAccountSlug: "pa-b-iso",
      providerAccountName: "OrgB Secret PA Iso",
      workerSlug: "worker-b-iso",
      workerName: "OrgB Secret Worker Iso",
      agentSlug: "agent-b-iso",
      agentName: "OrgB Secret Agent Iso",
      milestoneSlug: "ms-b-iso",
      milestoneTitle: "OrgB Secret Milestone Iso",
      epicSlug: "epic-b-iso",
      epicTitle: "OrgB Secret Epic Iso",
      sprintName: "OrgB Secret Sprint Iso",
      taskTitle: "OrgB Secret Task One Iso",
      task2Title: "OrgB Secret Task Two Iso",
      repoId: 9000000903,
      repoFullName: "example-org/orgb-iso-repo",
      prNumber: 202,
      prTitle: "OrgB Secret PR Iso",
      prHeadSha: "4".repeat(40),
      supportProductSlug: "prod-b-iso",
      supportProductName: "OrgB Secret Support Product Iso",
      kbDocKey: "kb-b-iso",
      kbDocTitle: "OrgB Secret KB Iso",
      manifestDigest: `sha256:${"4".repeat(64)}`,
      targetSha: "4".repeat(40),
      hotfixIncidentId: "INC-20261207-202",
      sourceCommentId: 900000202,
      adminGithubUserId: 900000005,
      pmGithubUserId: 900000006,
    }),
  ]);

  // Assign pm_b in Org B so Org B also has project_assignments rows
  await sendReq("post", `/projects/${orgB.projectSlug}/members`, "admin_b", {
    body: { githubUserId: 900000006, access: "read" },
  }).expect(200);

  orgBMarkers = [
    orgB.orgId,
    orgB.orgSlug,
    orgB.orgName,
    orgB.projectId,
    orgB.projectSlug,
    orgB.projectName,
    orgB.providerAccountId,
    orgB.providerAccountSlug,
    orgB.providerAccountName,
    orgB.workerId,
    orgB.workerSlug,
    orgB.workerName,
    orgB.agentId,
    orgB.agentSlug,
    orgB.agentName,
    orgB.milestoneId,
    orgB.milestoneSlug,
    orgB.milestoneTitle,
    orgB.epicId,
    orgB.epicSlug,
    orgB.epicTitle,
    orgB.sprintName,
    orgB.taskTitle,
    orgB.task2Title,
    orgB.runId,
    orgB.repoFullName,
    orgB.prTitle,
    orgB.reviewId,
    orgB.escalationId,
    orgB.manifestId,
    orgB.manifestDigest,
    orgB.approvalId,
    orgB.hotfixIncidentId,
    orgB.supportProductId,
    orgB.supportProductSlug,
    orgB.supportProductName,
    orgB.kbDocId,
    orgB.kbDocKey,
    orgB.kbDocTitle,
    `claude-orgb_iso-model`,
    String(orgB.adminGithubUserId),
    String(orgB.pmGithubUserId),
  ];

  orgAUnassignedMarkers = [
    orgAUnassigned.projectId,
    orgAUnassigned.projectSlug,
    orgAUnassigned.projectName,
    orgAUnassigned.milestoneSlug,
    orgAUnassigned.milestoneTitle,
    orgAUnassigned.epicSlug,
    orgAUnassigned.epicTitle,
    orgAUnassigned.sprintName,
    orgAUnassigned.taskTitle,
    orgAUnassigned.task2Title,
    orgAUnassigned.runId,
    orgAUnassigned.repoFullName,
    orgAUnassigned.prTitle,
    orgAUnassigned.reviewId,
  ];

  initialOrgBSnapshot = await snapshotOrgDb(orgB.orgId);
}, 120_000);

afterAll(async () => {
  console.warn(`
============================================================
         ISOLATION REGRESSION REPORT SUMMARY (P10-02A)
============================================================
  API_OPERATIONS total:          ${API_OPERATIONS.length}
  Exempt operations:             ${Object.keys(EXEMPT_OPERATIONS).length}
  Cross-org direct_param cases:  ${crossOrgDirectCount}
  Cross-org list_no_leak cases:  ${crossOrgListCount}
  Cross-org session_write cases: ${crossOrgWriteCount}
  Project-member scope cases:    ${projectScopedCount}
============================================================
`);
  if (app) await app.close();
  if (pool) await pool.end();
});

describe("Meta: API_OPERATIONS exhaustive isolation coverage", () => {
  it("every operation in API_OPERATIONS is covered in CROSS_ORG_CASES or EXEMPT_OPERATIONS with no gaps", () => {
    const allKeys = getAllOperationKeys();
    const caseKeys = Object.keys(CROSS_ORG_CASES);
    const exemptKeys = Object.keys(EXEMPT_OPERATIONS);

    // 1. No missing operations
    const missing = allKeys.filter((k) => !CROSS_ORG_CASES[k] && !EXEMPT_OPERATIONS[k]);
    expect(missing, `Missing cross-org cases for API_OPERATIONS: ${missing.join(", ")}`).toEqual([]);

    // 2. No overlap between CROSS_ORG_CASES and EXEMPT_OPERATIONS
    const overlap = caseKeys.filter((k) => Boolean(EXEMPT_OPERATIONS[k]));
    expect(overlap, `Operations present in both CROSS_ORG_CASES and EXEMPT_OPERATIONS: ${overlap.join(", ")}`).toEqual([]);

    // 3. No stale keys absent from API_OPERATIONS
    const allSet = new Set<string>(allKeys);
    const staleCases = caseKeys.filter((k) => !allSet.has(k));
    const staleExempt = exemptKeys.filter((k) => !allSet.has(k));
    expect(staleCases, `Stale CROSS_ORG_CASES keys: ${staleCases.join(", ")}`).toEqual([]);
    expect(staleExempt, `Stale EXEMPT_OPERATIONS keys: ${staleExempt.join(", ")}`).toEqual([]);

    // 4. Every non-exempt parameterized operation uses direct_param
    for (const op of API_OPERATIONS) {
      const k = opKey(op);
      if (EXEMPT_OPERATIONS[k]) continue;
      const tc = CROSS_ORG_CASES[k]!;
      if (/\{[^}]+\}/.test(op.path)) {
        expect(tc.mode, `Parameterized operation ${k} must use mode "direct_param"`).toBe("direct_param");
      }
    }
  });

  it("every project-scoped operation in API_OPERATIONS is covered in PROJECT_SCOPED_CASES", () => {
    const projectOps = API_OPERATIONS.filter((op) => isProjectScopedPath(op.path)).map(opKey);
    const missing = projectOps.filter((k) => !PROJECT_SCOPED_CASES[k]);
    expect(missing, `Missing PROJECT_SCOPED_CASES for: ${missing.join(", ")}`).toEqual([]);

    const projectSet = new Set<string>(projectOps);
    const stale = Object.keys(PROJECT_SCOPED_CASES).filter((k) => !projectSet.has(k));
    expect(stale, `Stale PROJECT_SCOPED_CASES keys: ${stale.join(", ")}`).toEqual([]);
  });
});

describe("Meta: ORG_SCOPED_TABLES exhaustive database coverage", () => {
  it("every base table in public schema with org_id is covered in ORG_SCOPED_TABLES or EXEMPT_ORG_ID_TABLES", async () => {
    const res = await pool.query<{ table_name: string; has_updated_at: boolean }>(
      `SELECT c.table_name,
              EXISTS (
                SELECT 1
                FROM information_schema.columns u
                WHERE u.table_schema = 'public'
                  AND u.table_name = c.table_name
                  AND u.column_name = 'updated_at'
              ) AS has_updated_at
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema
        AND t.table_name = c.table_name
       WHERE c.table_schema = 'public'
         AND t.table_type = 'BASE TABLE'
         AND c.column_name = 'org_id'
       ORDER BY c.table_name`,
    );

    const dbTables = new Map(res.rows.map((r) => [r.table_name, r.has_updated_at]));
    const coveredByName = new Map(ORG_SCOPED_TABLES.map((t) => [t.table, t]));
    const exemptNames = new Set(Object.keys(EXEMPT_ORG_ID_TABLES));

    // 1. Every public base table with org_id must be tracked or explicitly exempt
    const missing = res.rows
      .map((r) => r.table_name)
      .filter((name) => !coveredByName.has(name) && !exemptNames.has(name));
    expect(
      missing,
      `Tables with org_id missing from ORG_SCOPED_TABLES or EXEMPT_ORG_ID_TABLES: ${missing.join(", ")}`,
    ).toEqual([]);

    // 2. No overlap between ORG_SCOPED_TABLES and EXEMPT_ORG_ID_TABLES
    const overlap = ORG_SCOPED_TABLES.map((t) => t.table).filter((name) => exemptNames.has(name));
    expect(overlap, `Tables present in both ORG_SCOPED_TABLES and EXEMPT_ORG_ID_TABLES: ${overlap.join(", ")}`).toEqual([]);

    // 3. Every exempt table must still exist with org_id and have a non-empty reason
    for (const [table, reason] of Object.entries(EXEMPT_ORG_ID_TABLES)) {
      expect(reason.trim().length, `EXEMPT_ORG_ID_TABLES["${table}"] must include a non-empty reason`).toBeGreaterThan(0);
      expect(dbTables.has(table), `Stale EXEMPT_ORG_ID_TABLES entry (not found with org_id): ${table}`).toBe(true);
    }

    // 4. Every org_id table in ORG_SCOPED_TABLES must exist in DB and match hasUpdatedAt
    for (const entry of ORG_SCOPED_TABLES) {
      if (entry.orgCol !== "org_id") continue;
      expect(dbTables.has(entry.table), `Stale ORG_SCOPED_TABLES entry (not found with org_id): ${entry.table}`).toBe(true);
      expect(
        entry.hasUpdatedAt,
        `hasUpdatedAt mismatch for ${entry.table}: expected ${dbTables.get(entry.table)}`,
      ).toBe(dbTables.get(entry.table));
    }
  });
});

describe("Cross-org isolation: direct parameterized routes (admin_a -> real Org B resources)", () => {
  const directOps = API_OPERATIONS.filter((op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    return tc?.mode === "direct_param";
  });

  it.each(directOps)("$method $path rejects admin_a targeting Org B resource without leak", async (op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    if (!tc || tc.mode !== "direct_param") throw new Error("unexpected case");

    const path = tc.resolvePath(orgB);
    const method = op.method.toLowerCase() as "get" | "post" | "patch" | "put" | "delete";
    const res = await sendReq(method, path, "admin_a", {
      query: tc.query?.(orgB),
      body: tc.body?.(orgB),
    });

    expect(
      res.status,
      `Expected ${tc.expectedStatus} for admin_a on ${op.method} ${path}, got ${res.status} (${serializeResponse(res)})`,
    ).toBe(tc.expectedStatus);
    assertNoLeakMarkers(serializeResponse(res), orgBMarkers, `${op.method} ${path}`);
    crossOrgDirectCount++;
  });
});

describe("Cross-org isolation: list, search, export, dashboard & analytics (admin_a)", () => {
  const listOps = API_OPERATIONS.filter((op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    return tc?.mode === "list_no_leak";
  });

  it.each(listOps)("$method $path returns 200 for admin_a and leaks zero Org B data", async (op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    if (!tc || tc.mode !== "list_no_leak") throw new Error("unexpected case");

    const res = await sendReq("get", tc.path, "admin_a", {
      query: tc.query?.(orgB),
    });

    expect(
      res.status,
      `Expected 200 for admin_a on ${op.method} ${tc.path}, got ${res.status} (${serializeResponse(res)})`,
    ).toBe(200);
    assertNoLeakMarkers(serializeResponse(res), orgBMarkers, `${op.method} ${tc.path}`);
    crossOrgListCount++;
  });

  it("GET /approvals/receipts/export in CSV format and filtered by Org B project never leaks Org B receipts", async () => {
    const now = new Date();
    const from = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const to = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();

    const csvRes = await sendReq("get", "/approvals/receipts/export", "admin_a", {
      query: { format: "csv", from, to },
    }).expect(200);
    assertNoLeakMarkers(csvRes.text, orgBMarkers, "GET /approvals/receipts/export (csv)");

    const filteredRes = await sendReq("get", "/approvals/receipts/export", "admin_a", {
      query: { format: "json", from, to, project: orgB.projectSlug },
    }).expect(200);
    expect(filteredRes.body.export_meta.row_count).toBe(0);
    expect(filteredRes.body.rows).toEqual([]);

    const nowMonth = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
    }).format(new Date()).slice(0, 7);
    const calRes = await sendReq("get", "/releases/calendar", "admin_a", {
      query: { month: nowMonth, project: orgB.projectSlug },
    }).expect(200);
    expect(Array.isArray(calRes.body.days)).toBe(true);
    for (const day of calRes.body.days as Array<{
      trains: unknown[];
      manifests: unknown[];
      approvals: unknown[];
      hotfixes: unknown[];
    }>) {
      expect(day.trains).toEqual([]);
      expect(day.manifests).toEqual([]);
      expect(day.approvals).toEqual([]);
      expect(day.hotfixes).toEqual([]);
    }
  });

  it("exempt auth and platform routes cannot cross org boundaries for admin_a", async () => {
    const meRes = await sendReq("get", "/auth/me", "admin_a").expect(200);
    assertNoLeakMarkers(serializeResponse(meRes), [orgB.orgSlug, orgB.orgName], "GET /auth/me");

    const switchRes = await sendReq("post", "/auth/active-org", "admin_a", {
      body: { orgSlug: orgB.orgSlug },
    });
    expect(switchRes.status).toBe(403);

    const platListRes = await sendReq("get", "/platform/orgs", "admin_a");
    expect(platListRes.status).toBe(403);

    const platGetRes = await sendReq("get", `/platform/orgs/${orgB.orgSlug}`, "admin_a");
    expect(platGetRes.status).toBe(403);

    const platSecretPutRes = await sendReq(
      "put",
      `/platform/orgs/${orgB.orgSlug}/provider-accounts/${orgB.providerAccountId}/secret`,
      "admin_a",
      { body: { apiKey: ["sk", "ant", "iso", "test", "0123456789abcdef"].join("-") } },
    );
    expect(platSecretPutRes.status).toBe(403);

    const platSecretDelRes = await sendReq(
      "delete",
      `/platform/orgs/${orgB.orgSlug}/provider-accounts/${orgB.providerAccountId}/secret`,
      "admin_a",
    );
    expect(platSecretDelRes.status).toBe(403);
  });
});

describe("Cross-org isolation: session-scoped writes & cross-org reference rejection", () => {
  const writeOps = API_OPERATIONS.filter((op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    return tc?.mode === "session_write";
  });

  it.each(writeOps)("$method $path stays scoped to Org A and never mutates Org B", async (op) => {
    const tc = CROSS_ORG_CASES[opKey(op)];
    if (!tc || tc.mode !== "session_write") throw new Error("unexpected case");

    const method = op.method.toLowerCase() as "post" | "delete";
    const res = await sendReq(method, tc.path, "admin_a", {
      body: tc.body(orgB),
    });

    expect(
      tc.expectedStatuses,
      `Unexpected status ${res.status} for ${op.method} ${tc.path}: ${serializeResponse(res)}`,
    ).toContain(res.status);
    assertNoLeakMarkers(serializeResponse(res), orgBMarkers, `${op.method} ${tc.path}`);
    crossOrgWriteCount++;
  });

  it("Org A task creation and run dispatch reject Org B agentSlug and workerSlug", async () => {
    const taskRes = await sendReq("post", `/projects/${orgAAssignedSlug}/tasks`, "admin_a", {
      body: { title: "Cross Org Agent Ref", agentSlug: orgB.agentSlug },
    });
    expect([404, 422]).toContain(taskRes.status);

    const tOk = await sendReq("post", `/projects/${orgAAssignedSlug}/tasks`, "admin_a", {
      body: { title: "Cross Org Worker Dispatch Target" },
    }).expect(201);
    await sendReq("post", `/projects/${orgAAssignedSlug}/tasks/${tOk.body.number}/transitions`, "admin_a", {
      body: { expectedFrom: "BACKLOG", to: "TODO" },
    }).expect(200);

    const dispatchRes = await sendReq(
      "post",
      `/projects/${orgAAssignedSlug}/tasks/${tOk.body.number}/dispatch`,
      "admin_a",
      { body: { workerSlug: orgB.workerSlug } },
    );
    expect([404, 422]).toContain(dispatchRes.status);
  });

  it(`Org B database row counts and updated_at timestamps across all ${ORG_SCOPED_TABLES.length} org-scoped tables are unchanged`, async () => {
    const currentSnapshot = await snapshotOrgDb(orgB.orgId);
    expect(currentSnapshot).toEqual(initialOrgBSnapshot);
  });
});

describe("Cross-project isolation: project_member (pm_a) vs unassigned project X", () => {
  const projectOps = API_OPERATIONS.filter((op) => Boolean(PROJECT_SCOPED_CASES[opKey(op)]));

  it.each(projectOps)(
    "$method $path denies pm_a on unassigned project without leaking project data",
    async (op) => {
      const tc = PROJECT_SCOPED_CASES[opKey(op)]!;
      const path = tc.resolvePath(orgAUnassigned);
      const method = op.method.toLowerCase() as "get" | "post" | "patch" | "put" | "delete";

      const res = await sendReq(method, path, "pm_a", {
        query: tc.query?.(orgAUnassigned),
        body: tc.body?.(orgAUnassigned),
      });

      expect(
        res.status,
        `Expected ${tc.expectedStatus} for pm_a on ${op.method} ${path} (${tc.reason}), got ${res.status}`,
      ).toBe(tc.expectedStatus);
      assertNoLeakMarkers(serializeResponse(res), orgAUnassignedMarkers, `pm_a ${op.method} ${path}`);
      assertNoLeakMarkers(serializeResponse(res), orgBMarkers, `pm_a ${op.method} ${path} (orgB)`);
      projectScopedCount++;
    },
  );

  it("pm_a list and search endpoints return assigned project only and exclude unassigned project X and Org B", async () => {
    const projRes = await sendReq("get", "/projects", "pm_a").expect(200);
    const slugs = (projRes.body.items as Array<{ slug: string }>).map((p) => p.slug);
    expect(slugs).toEqual([orgAAssignedSlug]);
    assertNoLeakMarkers(serializeResponse(projRes), [...orgAUnassignedMarkers, ...orgBMarkers], "pm_a GET /projects");

    const statsRes = await sendReq("get", "/stats/projects", "pm_a").expect(200);
    const statSlugs = (statsRes.body.items as Array<{ projectSlug: string }>).map((s) => s.projectSlug);
    expect(statSlugs).toEqual([orgAAssignedSlug]);
    assertNoLeakMarkers(serializeResponse(statsRes), [...orgAUnassignedMarkers, ...orgBMarkers], "pm_a GET /stats/projects");

    const searchAllRes = await sendReq("get", "/tasks/search", "pm_a").expect(200);
    expect(searchAllRes.body.items.length).toBeGreaterThan(0);
    assertNoLeakMarkers(serializeResponse(searchAllRes), [...orgAUnassignedMarkers, ...orgBMarkers], "pm_a GET /tasks/search");

    const searchXRes = await sendReq("get", "/tasks/search", "pm_a", {
      query: { project: orgAUnassigned.projectSlug },
    }).expect(200);
    expect(searchXRes.body.items).toEqual([]);
    expect(searchXRes.body.total).toBe(0);

    const runsAllRes = await sendReq("get", "/runs", "pm_a").expect(200);
    expect(runsAllRes.body.items.length).toBeGreaterThan(0);
    assertNoLeakMarkers(serializeResponse(runsAllRes), [...orgAUnassignedMarkers, ...orgBMarkers], "pm_a GET /runs");

    const runsXRes = await sendReq("get", "/runs", "pm_a", {
      query: { project: orgAUnassigned.projectSlug },
    }).expect(200);
    expect(runsXRes.body.items).toEqual([]);
    expect(runsXRes.body.total).toBe(0);
  });

  it("pm_a is denied (403) on org-wide analytics, approvals, audit, and member management routes", async () => {
    for (const path of [
      "/dashboard",
      "/portfolio",
      "/metrics/runs",
      "/releases/calendar",
      "/approvals",
      "/approvals/pending-releases",
      "/approvals/queues",
      "/owner-inbox",
      "/audit/events",
      "/org/members",
      "/support/products",
    ]) {
      const res = await sendReq("get", path, "pm_a");
      expect(res.status, `Expected 403 for pm_a on GET ${path}, got ${res.status}`).toBe(403);
    }
  });
});

describe("Cross-org isolation: aggregate values", () => {
  // Pattern: each "current:" test runs the setup and asserts today's leaking value, so a broken
  // fixture fails loudly. The it.fails test only checks the desired value on the captured response.
  // When MO-04 / MO-07 land, the "current:" test fails and the it.fails test passes unexpectedly:
  // flip the "current:" assertion and turn it.fails into it.

  let monitorRes: request.Response | null = null;

  it("current: Org A agent monitor counts Org B's live worker instance (MO-04 fixes)", async () => {
    const runMeta = await pool.query<{ project_id: string; worker_id: string }>(
      `SELECT t.project_id, r.worker_id
         FROM agent_runs r JOIN tasks t ON t.id = r.task_id AND t.org_id = r.org_id
        WHERE r.id = $1 AND r.org_id = $2`,
      [orgB.runId, orgB.orgId],
    );
    const { project_id: projectId, worker_id: workerId } = runMeta.rows[0]!;

    // Own task, so the run below never collides with migration 0050 (one active run per task).
    const taskRes = await pool.query<{ id: string }>(
      `INSERT INTO tasks (org_id, project_id, number, title, status)
       VALUES ($1, $2, (SELECT COALESCE(max(number), 0) + 1 FROM tasks WHERE project_id = $2), 'Aggregate leak task', 'BACKLOG')
       RETURNING id`,
      [orgB.orgId, projectId],
    );
    const taskId = taskRes.rows[0]!.id;
    await pool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1 AND org_id = $2", [taskId, orgB.orgId]);

    const instRes = await pool.query<{ id: string }>(
      `INSERT INTO worker_instances (label, last_heartbeat_at)
       VALUES ('orgb-aggregate-leak-worker', now())
       RETURNING id`,
    );
    const instId = instRes.rows[0]!.id;
    const runRes = await pool.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, task_id, worker_id, status)
       VALUES ($1, $2, $3, 'QUEUED')
       RETURNING id`,
      [orgB.orgId, taskId, workerId],
    );
    const tempRunId = runRes.rows[0]!.id;
    await pool.query(
      `UPDATE agent_runs
          SET status = 'RUNNING', started_at = now(), lease_owner = $2,
              lease_expires_at = now() + interval '60 seconds'
        WHERE id = $1 AND org_id = $3`,
      [tempRunId, instId, orgB.orgId],
    );

    try {
      monitorRes = await sendReq("get", "/agents/monitor", "admin_a").expect(200);
      expect(monitorRes.body.live_instance_count).toBeGreaterThan(0);
    } finally {
      await pool.query("DELETE FROM agent_runs WHERE id = $1 AND org_id = $2", [tempRunId, orgB.orgId]);
      await pool.query("DELETE FROM worker_instances WHERE id = $1", [instId]);
    }
  });

  // FIXED BY MO-04
  it.fails("reports 0 live instances for Org A when only Org B has a heartbeating worker instance", () => {
    expect(monitorRes?.body.live_instance_count).toBe(0);
  });

  let statusRes: request.Response | null = null;

  it("Org A project GitHub status does not show Org B's webhook time (fixed by MO-07)", async () => {
    const deliveryId = `agg-leak-${randomBytes(8).toString("hex")}`;
    const bodySha256 = createHash("sha256").update(deliveryId).digest("hex");
    const payload = {
      action: "opened",
      installation: { id: 900187716 },
      repository: { id: orgB.repoId, full_name: orgB.repoFullName },
    };
    await pool.query(
      `INSERT INTO github_webhook_deliveries (
         org_id, delivery_id, body_sha256, event, action, installation_id, status, payload, received_at
       )
       VALUES ($1, $2, $3, 'pull_request', 'opened', $4, 'received', $5::jsonb, now())`,
      [orgB.orgId, deliveryId, bodySha256, 900187716, JSON.stringify(payload)],
    );
    try {
      statusRes = await sendReq("get", `/projects/${orgAUnassigned.projectSlug}/github/status`, "admin_a").expect(200);
      expect(statusRes.body.lastWebhookAt).toBeNull();
    } finally {
      await pool.query("DELETE FROM github_webhook_deliveries WHERE delivery_id = $1", [deliveryId]);
    }
  });

  it("returns lastWebhookAt = null for Org A project when only Org B repo has a webhook delivery", () => {
    expect(statusRes?.body.lastWebhookAt).toBeNull();
  });

  let syncStatusA: number | null = null;

  it("Org B repo sync does not put Org A into 429 sync_cooldown (fixed by MO-07)", async () => {
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, 900187715, 'alpha-test', 900000001), ($2, 900187716, 'beta-test', 900000001)
       ON CONFLICT (installation_id) DO NOTHING`,
      [orgAUnassigned.orgId, orgB.orgId],
    );
    const stubSyncClient: InstallationRepoSyncClient = {
      installationId: 900187716,
      tokenProvider: {
        // Fake value for an in-memory stub; never sent anywhere.
        getToken: async () => "fake-installation-token-for-stub",
      },
      github: {
        listInstallationRepositories: async () => [],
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
        .post(`/projects/${orgB.projectSlug}/github/linkable-repos/sync`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({})
        .expect(200);
      const resA = await request(syncApp.getHttpServer())
        .post(`/projects/${orgAAssignedSlug}/github/linkable-repos/sync`)
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({});
      syncStatusA = resA.status;
      expect(resA.status).toBe(200);
    } finally {
      await syncApp.close();
      await pool.query("DELETE FROM org_github_installations WHERE installation_id IN (900187715, 900187716)");
    }
  });

  it("does not return 429 sync_cooldown to Org A immediately after Org B syncs repos", () => {
    expect(syncStatusA).toBe(200);
  });
});
