import { createHash, randomBytes } from "node:crypto";
import { canonicalContractSha256, type TaskContract } from "@aidevteam/contracts";
import { grantRole, type Pool } from "@aidevteam/db";
import { SESSION_COOKIE } from "../src/cookies";

export const SHARED_PROJECT_SLUG = "shared-proj";
export const SHARED_WORKER_SLUG = "shared-worker";
export const SHARED_WORKER_WORKSPACE = "/srv/workers/shared-remote";

export const ALPHA_ORG = {
  slug: "alpha-test",
  name: "Alpha Test Org",
} as const;

export const BETA_ORG = {
  slug: "beta-test",
  name: "Beta Test Org",
} as const;

export const ALPHA_USER = {
  githubUserId: 900000101,
  githubLogin: "test-hoc-vien-01",
  displayName: "Học viên Test 01",
  email: "hoc-vien-01@example.com",
} as const;

export const BETA_USER = {
  githubUserId: 900000102,
  githubLogin: "test-hoc-vien-02",
  displayName: "Học viên Test 02",
  email: "hoc-vien-02@example.com",
} as const;

export const FAKE_CONTRACT: TaskContract = {
  version: 1,
  objective: "Mục tiêu giả cho kiểm thử cô lập tenant",
  acceptanceCriteria: [{ id: "AC-1", text: "Tiêu chí giả" }],
  allowedPaths: ["src/**"],
  forbiddenPaths: [],
  testCommands: [],
  outOfScope: [],
  notes: null,
};

export interface OrgFixture {
  orgId: string;
  orgSlug: string;
  userId: string;
  githubUserId: number;
  projectId: string;
  projectSlug: string;
  workerId: string;
  workerSlug: string;
  taskId: string;
  taskNumber: number;
}

export interface TwoOrgFixtures {
  alpha: OrgFixture;
  beta: OrgFixture;
}

async function createOrgFixture(
  pool: Pool,
  opts: {
    orgSlug: string;
    orgName: string;
    user: {
      githubUserId: number;
      githubLogin: string;
      displayName: string;
      email: string;
    };
    taskNumber: number;
    taskTitle: string;
  },
): Promise<OrgFixture> {
  const orgRes = await pool.query<{ id: string }>(
    "INSERT INTO orgs (slug, name) VALUES ($1, $2) RETURNING id",
    [opts.orgSlug, opts.orgName],
  );
  const orgId = orgRes.rows[0]!.id;

  const userRes = await pool.query<{ id: string }>(
    `INSERT INTO users (github_user_id, github_login)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO UPDATE SET github_login = EXCLUDED.github_login
     RETURNING id`,
    [opts.user.githubUserId, opts.user.githubLogin],
  );
  const userId = userRes.rows[0]!.id;

  await pool.query(
    `INSERT INTO user_allowlist (github_user_id, note)
     VALUES ($1, $2)
     ON CONFLICT (github_user_id) DO NOTHING`,
    [opts.user.githubUserId, `${opts.user.displayName} <${opts.user.email}>`],
  );

  await grantRole(pool, opts.user.githubUserId, opts.orgSlug, "org_admin");

  const projectRes = await pool.query<{ id: string }>(
    "INSERT INTO projects (org_id, slug, name, description) VALUES ($1, $2, $3, $4) RETURNING id",
    [orgId, SHARED_PROJECT_SLUG, `Project ${opts.orgName}`, `Fake project for ${opts.orgSlug}`],
  );
  const projectId = projectRes.rows[0]!.id;

  const workerRes = await pool.query<{ id: string }>(
    `INSERT INTO workers (org_id, slug, name, type, workspace_path, enabled)
     VALUES ($1, $2, $3, 'remote_coding', $4, true)
     RETURNING id`,
    [orgId, SHARED_WORKER_SLUG, `Worker ${opts.orgName}`, SHARED_WORKER_WORKSPACE],
  );
  const workerId = workerRes.rows[0]!.id;

  const contractSha = canonicalContractSha256(FAKE_CONTRACT);
  const taskRes = await pool.query<{ id: string }>(
    `INSERT INTO tasks (
       org_id, project_id, number, title, description,
       contract, contract_approved_at, contract_approved_by, contract_approved_sha256
     ) VALUES ($1, $2, $3, $4, 'Mô tả giả', $5, now(), $6, $7)
     RETURNING id`,
    [orgId, projectId, opts.taskNumber, opts.taskTitle, JSON.stringify(FAKE_CONTRACT), userId, contractSha],
  );
  const taskId = taskRes.rows[0]!.id;
  await pool.query("UPDATE tasks SET status = 'TODO' WHERE id = $1", [taskId]);

  return {
    orgId,
    orgSlug: opts.orgSlug,
    userId,
    githubUserId: opts.user.githubUserId,
    projectId,
    projectSlug: SHARED_PROJECT_SLUG,
    workerId,
    workerSlug: SHARED_WORKER_SLUG,
    taskId,
    taskNumber: opts.taskNumber,
  };
}

/**
 * Seeds two isolated organizations (`alpha-test` and `beta-test`) with identical
 * project slugs and worker slugs, plus fake test users.
 */
export async function setupTwoOrgFixtures(pool: Pool): Promise<TwoOrgFixtures> {
  const alpha = await createOrgFixture(pool, {
    orgSlug: ALPHA_ORG.slug,
    orgName: ALPHA_ORG.name,
    user: ALPHA_USER,
    taskNumber: 1,
    taskTitle: "Alpha fake task 1",
  });

  const beta = await createOrgFixture(pool, {
    orgSlug: BETA_ORG.slug,
    orgName: BETA_ORG.name,
    user: BETA_USER,
    taskNumber: 2,
    taskTitle: "Beta fake task 2",
  });

  return { alpha, beta };
}

/** Creates an authenticated session cookie for the given user and active org. */
export async function createSessionCookie(
  pool: Pool,
  userId: string,
  orgId: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     VALUES ($1, $2, now() + interval '1 hour', $3)`,
    [userId, createHash("sha256").update(token).digest(), orgId],
  );
  return `${SESSION_COOKIE}=${token}`;
}
