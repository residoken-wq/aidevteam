import {
  type ApprovalCommandEnvironment,
  type ApprovalReceiptRow,
  canonicalizeReleaseManifest,
  computeReleaseManifestDigest,
  evaluateApprovalEligibility,
  type EvaluateApprovalEligibilityResult,
  isRoleKey,
  parseReleaseManifest,
  planReleaseTrain,
  RELEASE_MANIFEST_MAX_BYTES,
  type ReleasePolicyFailureReason,
  type ReleaseTrainPlanFailureReason,
  type ReleaseTrainState,
  resolveTaskRefFromPullRequest,
  ROLE_KEYS,
  sha256Hex,
} from "@aidevteam/contracts";
import { readFileSync, statSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { loadReleasePolicy } from "./policy-loader";

/**
 * Operator-only administration (Release 0.1 has no role editor UI — P2-04).
 * Every change is written to audit_events in the same transaction.
 */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const REPO_FULL_NAME_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SHA_40_RE = /^[0-9a-f]{40}$/;

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

async function audit(
  c: PoolClient,
  action: string,
  orgId: string | null,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown>,
  actorGithubUserId?: number,
): Promise<void> {
  await c.query(
    "INSERT INTO audit_events (org_id, actor_github_user_id, action, target_type, target_id, metadata) VALUES ($1, $2, $3, $4, $5, $6)",
    [orgId, actorGithubUserId ?? null, action, targetType, targetId, JSON.stringify({ source: "cli", ...metadata })],
  );
}

export async function createOrg(pool: Pool, slug: string, name: string): Promise<string> {
  if (!SLUG_RE.test(slug)) throw new Error("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  if (!name || name.length > 200) throw new Error("org name must be 1-200 characters");
  return tx(pool, async (c) => {
    const r = await c.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ($1, $2) RETURNING id", [slug, name]);
    const id = r.rows[0]!.id;
    await audit(c, "admin.org_created", id, "org", id, { slug });
    return id;
  });
}

/**
 * Grant a role in an org to an allowlisted user (identified by numeric GitHub id).
 * The user row is created if they have not signed in yet. Returns false if already granted.
 */
export async function grantRole(pool: Pool, githubUserId: number, orgSlug: string, roleKey: string): Promise<boolean> {
  if (!isRoleKey(roleKey)) throw new Error(`unknown role '${roleKey}'; allowed: ${ROLE_KEYS.join(", ")}`);
  return tx(pool, async (c) => {
    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [orgSlug]);
    if (!org.rows[0]) throw new Error("org not found");
    const orgId = org.rows[0].id;
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [githubUserId]);
    if (allowed.rowCount === 0) throw new Error("user is not on the sign-in allowlist; add them first");
    const user = await c.query<{ id: string }>(
      `INSERT INTO users (github_user_id) VALUES ($1)
       ON CONFLICT (github_user_id) DO UPDATE SET github_user_id = EXCLUDED.github_user_id RETURNING id`,
      [githubUserId],
    );
    const role = await c.query<{ id: string }>(
      `INSERT INTO roles (org_id, key, name) VALUES ($1, $2, $2)
       ON CONFLICT (org_id, key) DO UPDATE SET key = EXCLUDED.key RETURNING id`,
      [orgId, roleKey],
    );
    const bind = await c.query("INSERT INTO role_bindings (org_id, user_id, role_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [
      orgId,
      user.rows[0]!.id,
      role.rows[0]!.id,
    ]);
    if (bind.rowCount === 1) await audit(c, "admin.role_granted", orgId, "github_user", String(githubUserId), { role: roleKey });
    return bind.rowCount === 1;
  });
}

export async function revokeRole(pool: Pool, githubUserId: number, orgSlug: string, roleKey: string): Promise<boolean> {
  if (!isRoleKey(roleKey)) throw new Error(`unknown role '${roleKey}'`);
  return tx(pool, async (c) => {
    const r = await c.query<{ org_id: string }>(
      `DELETE FROM role_bindings rb USING roles r, orgs o, users u
        WHERE rb.role_id = r.id AND rb.org_id = o.id AND rb.user_id = u.id
          AND o.slug = $1 AND r.key = $2 AND u.github_user_id = $3
       RETURNING rb.org_id`,
      [orgSlug, roleKey, githubUserId],
    );
    if (r.rowCount === 1) await audit(c, "admin.role_revoked", r.rows[0]!.org_id, "github_user", String(githubUserId), { role: roleKey });
    return r.rowCount === 1;
  });
}

export async function listBindings(pool: Pool, orgSlug: string): Promise<Array<{ githubUserId: number; githubLogin: string | null; role: string }>> {
  const r = await pool.query<{ github_user_id: string; github_login: string | null; key: string }>(
    `SELECT u.github_user_id, u.github_login, r.key
       FROM role_bindings rb JOIN roles r ON r.id = rb.role_id JOIN users u ON u.id = rb.user_id JOIN orgs o ON o.id = rb.org_id
      WHERE o.slug = $1 ORDER BY u.github_user_id, r.key`,
    [orgSlug],
  );
  return r.rows.map((x) => ({ githubUserId: Number(x.github_user_id), githubLogin: x.github_login, role: x.key }));
}

/**
 * Platform administrators (P2-03) manage orgs across tenants but get no access to data inside an org.
 * Operator-only: there is deliberately no API/UI path to grant this. The user must be on the allowlist.
 */
export async function grantPlatformAdmin(pool: Pool, githubUserId: number, note?: string): Promise<boolean> {
  if (note !== undefined && note.length > 200) throw new Error("note must be at most 200 characters");
  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [githubUserId]);
    if (allowed.rowCount === 0) throw new Error("user is not on the sign-in allowlist; add them first");
    const user = await c.query<{ id: string }>(
      `INSERT INTO users (github_user_id) VALUES ($1)
       ON CONFLICT (github_user_id) DO UPDATE SET github_user_id = EXCLUDED.github_user_id RETURNING id`,
      [githubUserId],
    );
    const r = await c.query("INSERT INTO platform_admins (user_id, note) VALUES ($1, $2) ON CONFLICT DO NOTHING", [user.rows[0]!.id, note ?? null]);
    if (r.rowCount === 1) await audit(c, "admin.platform_admin_granted", null, "github_user", String(githubUserId), {});
    return r.rowCount === 1;
  });
}

export async function revokePlatformAdmin(pool: Pool, githubUserId: number): Promise<boolean> {
  return tx(pool, async (c) => {
    const r = await c.query("DELETE FROM platform_admins pa USING users u WHERE pa.user_id = u.id AND u.github_user_id = $1", [githubUserId]);
    if (r.rowCount === 1) await audit(c, "admin.platform_admin_revoked", null, "github_user", String(githubUserId), {});
    return r.rowCount === 1;
  });
}

export async function listPlatformAdmins(pool: Pool): Promise<Array<{ githubUserId: number; note: string | null }>> {
  const r = await pool.query<{ github_user_id: string; note: string | null }>(
    "SELECT u.github_user_id, pa.note FROM platform_admins pa JOIN users u ON u.id = pa.user_id ORDER BY u.github_user_id",
  );
  return r.rows.map((x) => ({ githubUserId: Number(x.github_user_id), note: x.note }));
}

export interface ProjectRepoBinding {
  projectSlug: string;
  repoId: number;
  fullName: string;
  removedAt: Date | null;
  createdAt: Date;
}

async function resolveOrgAndProject(
  c: PoolClient | Pool,
  orgSlug: string,
  projectSlug: string,
): Promise<{ orgId: string; projectId: string }> {
  if (!SLUG_RE.test(orgSlug)) throw new Error("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  if (!SLUG_RE.test(projectSlug)) throw new Error("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");

  const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [orgSlug]);
  if (!org.rows[0]) throw new Error("org not found");
  const orgId = org.rows[0].id;

  const proj = await c.query<{ id: string }>(
    "SELECT id FROM projects WHERE org_id = $1 AND slug = $2 AND archived_at IS NULL",
    [orgId, projectSlug],
  );
  if (!proj.rows[0]) throw new Error("project not found in org");
  const projectId = proj.rows[0].id;

  return { orgId, projectId };
}

async function resolveOrgProjectAndRepo(
  c: PoolClient,
  orgSlug: string,
  projectSlug: string,
  repoFullName: string,
): Promise<{ orgId: string; projectId: string; repoId: number }> {
  if (!REPO_FULL_NAME_RE.test(repoFullName)) throw new Error("repository must be in owner/name format");
  const { orgId, projectId } = await resolveOrgAndProject(c, orgSlug, projectSlug);

  const repo = await c.query<{ id: string }>(
    "SELECT id::text AS id FROM github_repositories WHERE full_name = $1",
    [repoFullName],
  );
  if (!repo.rows[0]) throw new Error("repository not found in github_repositories");
  const repoId = Number(repo.rows[0].id);

  return { orgId, projectId, repoId };
}

/**
 * Link a synced GitHub repository to a project within an org (P5-03).
 * Enforces one-project-per-repo-per-org via UNIQUE(org_id, repo_id) and writes an audit event.
 */
export async function linkProjectRepo(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  repoFullName: string,
): Promise<boolean> {
  return tx(pool, async (c) => {
    const { orgId, projectId, repoId } = await resolveOrgProjectAndRepo(c, orgSlug, projectSlug, repoFullName);
    const existing = await c.query<{ project_id: string }>(
      "SELECT project_id FROM project_repositories WHERE org_id = $1 AND repo_id = $2",
      [orgId, repoId],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].project_id !== projectId) {
        throw new Error("repository is already linked to another project in this org");
      }
      return false;
    }

    await c.query(
      "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)",
      [orgId, projectId, repoId],
    );
    await audit(c, "admin.repo_linked", orgId, "project_repository", `${projectId}:${repoId}`, {
      orgSlug,
      projectSlug,
      repoFullName,
      repoId: String(repoId),
    });
    await relinkSyncedPullRequests(c, { orgId, projectId, projectSlug, repoId });
    return true;
  });
}

async function relinkSyncedPullRequests(
  c: PoolClient,
  opts: { orgId: string; projectId: string; projectSlug: string; repoId: number },
): Promise<void> {
  const prs = await c.query<{ number: number; title: string; head_ref: string }>(
    `SELECT number, title, head_ref
       FROM github_pull_requests
      WHERE repo_id = $1 AND head_repo_id = $1`,
    [opts.repoId],
  );
  if (prs.rows.length === 0) return;

  const resolved: Array<{ prNumber: number; taskNumber: number; matchedBy: "branch" | "title" }> = [];
  const taskNumbers = new Set<number>();
  for (const pr of prs.rows) {
    const match = resolveTaskRefFromPullRequest({
      headRef: pr.head_ref,
      title: pr.title,
      projectSlug: opts.projectSlug,
    });
    if (match) {
      resolved.push({ prNumber: pr.number, taskNumber: match.taskNumber, matchedBy: match.matchedBy });
      taskNumbers.add(match.taskNumber);
    }
  }
  if (resolved.length === 0) return;

  const taskRows = await c.query<{ id: string; number: number }>(
    `SELECT id, number
       FROM tasks
      WHERE org_id = $1 AND project_id = $2 AND number = ANY($3::int[])`,
    [opts.orgId, opts.projectId, Array.from(taskNumbers)],
  );
  const taskIdByNumber = new Map(taskRows.rows.map((t) => [t.number, t.id]));

  for (const item of resolved) {
    const taskId = taskIdByNumber.get(item.taskNumber);
    if (!taskId) continue;
    await c.query(
      `INSERT INTO task_pull_requests (org_id, project_id, task_id, repo_id, pr_number, matched_by, linked_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (repo_id, pr_number, org_id) DO UPDATE SET
         project_id = EXCLUDED.project_id,
         task_id = EXCLUDED.task_id,
         matched_by = EXCLUDED.matched_by,
         linked_at = now()`,
      [opts.orgId, opts.projectId, taskId, opts.repoId, item.prNumber, item.matchedBy],
    );
  }
}

/**
 * Unlink a GitHub repository from a project within an org (P5-03).
 */
export async function unlinkProjectRepo(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  repoFullName: string,
): Promise<boolean> {
  return tx(pool, async (c) => {
    const { orgId, projectId, repoId } = await resolveOrgProjectAndRepo(c, orgSlug, projectSlug, repoFullName);
    const del = await c.query(
      "DELETE FROM project_repositories WHERE org_id = $1 AND project_id = $2 AND repo_id = $3",
      [orgId, projectId, repoId],
    );
    if (del.rowCount === 1) {
      await audit(c, "admin.repo_unlinked", orgId, "project_repository", `${projectId}:${repoId}`, {
        orgSlug,
        projectSlug,
        repoFullName,
        repoId: String(repoId),
      });
    }
    return del.rowCount === 1;
  });
}

/**
 * List GitHub repositories linked to projects in an org (P5-03), recording an audit event.
 */
export async function listProjectRepos(pool: Pool, orgSlug: string): Promise<ProjectRepoBinding[]> {
  if (!SLUG_RE.test(orgSlug)) throw new Error("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  return tx(pool, async (c) => {
    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [orgSlug]);
    if (!org.rows[0]) throw new Error("org not found");
    const orgId = org.rows[0].id;

    const r = await c.query<{
      project_slug: string;
      repo_id: string;
      full_name: string;
      removed_at: Date | null;
      created_at: Date;
    }>(
      `SELECT p.slug AS project_slug, gr.id::text AS repo_id, gr.full_name, gr.removed_at, pr.created_at
         FROM project_repositories pr
         JOIN projects p ON p.id = pr.project_id AND p.org_id = pr.org_id
         JOIN github_repositories gr ON gr.id = pr.repo_id
        WHERE pr.org_id = $1
        ORDER BY p.slug, gr.full_name`,
      [orgId],
    );
    await audit(c, "admin.repo_listed", orgId, "org", orgId, {
      orgSlug,
      count: String(r.rows.length),
    });
    return r.rows.map((x) => ({
      projectSlug: x.project_slug,
      repoId: Number(x.repo_id),
      fullName: x.full_name,
      removedAt: x.removed_at,
      createdAt: x.created_at,
    }));
  });
}

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

export interface CreateReleaseManifestResult {
  id: string;
  digest: string;
  targetSha: string;
  status: "created" | "exists";
}

export interface ShowReleaseManifestResult {
  id: string;
  digest: string;
  targetSha: string;
  releaseVersion: string;
  kind: "release_train" | "emergency_hotfix";
  canonicalJson: string;
  verified: boolean;
  createdByGithubUserId: number;
  createdAt: Date;
}

export interface ReleaseManifestSummary {
  digest: string;
  releaseVersion: string;
  kind: "release_train" | "emergency_hotfix";
  targetSha: string;
  createdAt: Date;
}

function verifyCanonicalManifest(canonicalJson: string, expectedDigest: string): boolean {
  if (`sha256:${sha256Hex(canonicalJson)}` !== expectedDigest) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(canonicalJson);
  } catch {
    return false;
  }
  const parsed = parseReleaseManifest(raw);
  if (!parsed.ok) return false;
  return (
    canonicalizeReleaseManifest(parsed.manifest) === canonicalJson &&
    computeReleaseManifestDigest(parsed.manifest) === expectedDigest
  );
}

/**
 * Persist an immutable ReleaseManifestV1 record for a project (P6-02).
 * Idempotent on `(project_id, digest)`; writes an audit event only when newly created.
 */
export async function createReleaseManifest(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  rawManifest: unknown,
  githubUserId: number,
): Promise<CreateReleaseManifestResult> {
  if (!Number.isSafeInteger(githubUserId) || githubUserId <= 0) {
    throw new Error("github user id must be a positive integer");
  }

  const parsed = parseReleaseManifest(rawManifest);
  if (!parsed.ok) {
    throw new Error(`invalid release manifest: ${parsed.issues.join(", ")}`);
  }
  if (parsed.manifest.project_slug !== projectSlug) {
    throw new Error("manifest project_slug does not match project_slug argument");
  }

  const canonicalJson = canonicalizeReleaseManifest(parsed.manifest);
  if (Buffer.byteLength(canonicalJson, "utf8") > RELEASE_MANIFEST_MAX_BYTES) {
    throw new Error("canonical manifest exceeds 256 KiB limit");
  }
  const digest = computeReleaseManifestDigest(parsed.manifest);

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, orgSlug, projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const ins = await c.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (project_id, digest) DO NOTHING
       RETURNING id`,
      [
        orgId,
        projectId,
        digest,
        parsed.manifest.target_sha,
        parsed.manifest.release_version,
        parsed.manifest.kind,
        canonicalJson,
        githubUserId,
      ],
    );

    if (ins.rowCount === 1) {
      const id = ins.rows[0]!.id;
      await audit(
        c,
        "admin.release_manifest_created",
        orgId,
        "release_manifest",
        id,
        {
          digest,
          target_sha: parsed.manifest.target_sha,
          release_version: parsed.manifest.release_version,
          kind: parsed.manifest.kind,
        },
        githubUserId,
      );
      return { id, digest, targetSha: parsed.manifest.target_sha, status: "created" };
    }

    const existing = await c.query<{ id: string; target_sha: string }>(
      "SELECT id, target_sha FROM release_manifests WHERE project_id = $1 AND digest = $2",
      [projectId, digest],
    );
    if (!existing.rows[0]) {
      throw new Error("release manifest conflict could not be resolved");
    }
    return { id: existing.rows[0].id, digest, targetSha: existing.rows[0].target_sha, status: "exists" };
  });
}

/**
 * Read a JSON manifest file (max 256 KiB) and register it for a project (P6-02).
 */
export async function createReleaseManifestFromFile(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  filePath: string,
  githubUserId: number,
): Promise<CreateReleaseManifestResult> {
  if (!filePath) throw new Error("manifest file path is required");
  const st = statSync(filePath);
  if (!st.isFile()) throw new Error("manifest path must be a regular file");
  if (st.size > RELEASE_MANIFEST_MAX_BYTES) {
    throw new Error("manifest file exceeds 256 KiB limit");
  }
  const rawText = readFileSync(filePath, "utf8");
  if (Buffer.byteLength(rawText, "utf8") > RELEASE_MANIFEST_MAX_BYTES) {
    throw new Error("manifest file exceeds 256 KiB limit");
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    throw new Error("manifest file is not valid JSON");
  }
  return createReleaseManifest(pool, orgSlug, projectSlug, rawJson, githubUserId);
}

/**
 * Show an immutable release manifest by digest and verify its stored canonical JSON (P6-02).
 */
export async function showReleaseManifest(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  digest: string,
): Promise<ShowReleaseManifestResult> {
  if (!DIGEST_RE.test(digest)) {
    throw new Error("invalid digest format; expected sha256:<64 lowercase hex chars>");
  }
  const { orgId, projectId } = await resolveOrgAndProject(pool, orgSlug, projectSlug);
  const r = await pool.query<{
    id: string;
    digest: string;
    target_sha: string;
    release_version: string;
    kind: "release_train" | "emergency_hotfix";
    canonical_json: string;
    created_by_github_user_id: string;
    created_at: Date;
  }>(
    `SELECT id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id::text, created_at
       FROM release_manifests
      WHERE org_id = $1 AND project_id = $2 AND digest = $3`,
    [orgId, projectId, digest],
  );
  const row = r.rows[0];
  if (!row) throw new Error("release manifest not found");

  return {
    id: row.id,
    digest: row.digest,
    targetSha: row.target_sha,
    releaseVersion: row.release_version,
    kind: row.kind,
    canonicalJson: row.canonical_json,
    verified: verifyCanonicalManifest(row.canonical_json, row.digest),
    createdByGithubUserId: Number(row.created_by_github_user_id),
    createdAt: row.created_at,
  };
}

/**
 * List release manifests for a project, newest first (P6-02).
 */
export async function listReleaseManifests(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
): Promise<ReleaseManifestSummary[]> {
  const { orgId, projectId } = await resolveOrgAndProject(pool, orgSlug, projectSlug);
  const r = await pool.query<{
    digest: string;
    release_version: string;
    kind: "release_train" | "emergency_hotfix";
    target_sha: string;
    created_at: Date;
  }>(
    `SELECT digest, release_version, kind, target_sha, created_at
       FROM release_manifests
      WHERE org_id = $1 AND project_id = $2
      ORDER BY created_at DESC, id DESC`,
    [orgId, projectId],
  );
  return r.rows.map((x) => ({
    digest: x.digest,
    releaseVersion: x.release_version,
    kind: x.kind,
    targetSha: x.target_sha,
    createdAt: x.created_at,
  }));
}

export interface CheckReleaseEligibilityInput {
  orgSlug: string;
  projectSlug: string;
  environment: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
  policyFilePath?: string | null;
  now?: Date;
}

export type CheckReleaseEligibilityOutcome =
  | {
      readonly status: "policy_error";
      readonly reason: ReleasePolicyFailureReason;
    }
  | {
      readonly status: "checked";
      readonly result: EvaluateApprovalEligibilityResult;
    };

export interface ValidatedEligibilityArgs {
  orgSlug: string;
  projectSlug: string;
  environment: ApprovalCommandEnvironment;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
}

/**
 * Validate CLI arguments for `release eligibility` before loading policy or connecting to DB.
 */
export function validateReleaseEligibilityArgs(input: {
  orgSlug: string;
  projectSlug: string;
  environment: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
}): ValidatedEligibilityArgs {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (input.environment !== "uat" && input.environment !== "production") {
    throw new CliUsageError("environment must be uat or production");
  }
  if (!DIGEST_RE.test(input.manifestDigest)) {
    throw new CliUsageError("invalid digest format; expected sha256:<64 lowercase hex chars>");
  }
  if (!SHA_40_RE.test(input.targetSha)) {
    throw new CliUsageError("invalid target_sha; expected 40 lowercase hex chars");
  }
  if (
    !input.pipelineRunId ||
    input.pipelineRunId.length > 64 ||
    /[\r\n\0]/.test(input.pipelineRunId)
  ) {
    throw new CliUsageError("pipeline_run_id must be 1-64 characters without control characters");
  }
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    environment: input.environment,
    manifestDigest: input.manifestDigest,
    targetSha: input.targetSha,
    pipelineRunId: input.pipelineRunId,
  };
}

/**
 * Evaluate release approval eligibility (read-only on receipts, writes release.eligibility_checked audit).
 * Reads policy from `policyFilePath` (or `APPROVAL_POLICY_FILE` env var) via P6-01 loader.
 */
export async function checkReleaseEligibility(
  pool: Pool,
  input: CheckReleaseEligibilityInput,
): Promise<CheckReleaseEligibilityOutcome> {
  const args = validateReleaseEligibilityArgs(input);
  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);

  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "policy_error", reason: policyRes.reason };
  }

  return tx(pool, async (c) => {
    const org = await c.query<{ id: string }>(
      "SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL",
      [args.orgSlug],
    );
    if (!org.rows[0]) throw new CliUsageError("org not found");
    const orgId = org.rows[0].id;

    const proj = await c.query<{ id: string }>(
      "SELECT id FROM projects WHERE org_id = $1 AND slug = $2 AND archived_at IS NULL",
      [orgId, args.projectSlug],
    );
    if (!proj.rows[0]) throw new CliUsageError("project not found in org");
    const projectId = proj.rows[0].id;

    const manifestRes = await c.query<{ id: string; canonical_json: string }>(
      `SELECT id, canonical_json
         FROM release_manifests
        WHERE org_id = $1 AND project_id = $2 AND digest = $3`,
      [orgId, projectId, args.manifestDigest],
    );
    const manifestRow = manifestRes.rows[0];
    if (!manifestRow) {
      throw new CliUsageError("release manifest not found");
    }

    if (!verifyCanonicalManifest(manifestRow.canonical_json, args.manifestDigest)) {
      throw new Error("stored release manifest failed canonical digest verification");
    }

    const parsedManifest = parseReleaseManifest(JSON.parse(manifestRow.canonical_json));
    if (!parsedManifest.ok) {
      throw new Error("stored release manifest failed schema validation");
    }

    const receiptsRes = await c.query<{
      id: string;
      project_id: string;
      manifest_id: string;
      environment: string;
      decision: string;
      target_sha: string;
      release_manifest_digest: string;
      pipeline_run_id: string;
      approver_github_user_id: string;
      decided_at: Date;
    }>(
      `SELECT id, project_id, manifest_id, environment, decision, target_sha,
              release_manifest_digest, pipeline_run_id, approver_github_user_id::text, decided_at
         FROM release_approvals
        WHERE org_id = $1
          AND project_id = $2
          AND (release_manifest_digest = $3 OR manifest_id = $4)
        ORDER BY decided_at DESC, id DESC`,
      [orgId, projectId, args.manifestDigest, manifestRow.id],
    );

    const receipts: ApprovalReceiptRow[] = receiptsRes.rows.map((r) => ({
      id: r.id,
      project_id: r.project_id,
      manifest_id: r.manifest_id,
      environment: r.environment,
      decision: r.decision,
      target_sha: r.target_sha,
      release_manifest_digest: r.release_manifest_digest,
      pipeline_run_id: r.pipeline_run_id,
      approver_github_user_id: Number(r.approver_github_user_id),
      decided_at: r.decided_at,
    }));

    const result = evaluateApprovalEligibility({
      policy: policyRes.policy,
      manifest: parsedManifest.manifest,
      environment: args.environment,
      deployRequest: {
        targetSha: args.targetSha,
        manifestDigest: args.manifestDigest,
        pipelineRunId: args.pipelineRunId,
        projectId,
      },
      receipts,
      now: input.now ?? new Date(),
    });

    await audit(c, "release.eligibility_checked", orgId, "release_manifest", manifestRow.id, {
      environment: args.environment,
      digest: args.manifestDigest,
      target_sha: args.targetSha,
      pipeline_run_id: args.pipelineRunId,
      eligible: result.eligible,
      reasons: result.eligible ? [] : result.reasons,
    });

    return { status: "checked", result };
  });
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === mo && dt.getUTCDate() === d;
}

function parsePositiveGithubUserIdForCli(raw: string | number): number {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw new CliUsageError("github user id must be a positive integer");
    }
    return raw;
  }
  if (!/^[1-9]\d{0,15}$/.test(raw)) {
    throw new CliUsageError("github user id must be a positive integer (numeric id, not the login)");
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) {
    throw new CliUsageError("github user id is out of range");
  }
  return id;
}

export interface OpenReleaseTrainInput {
  orgSlug: string;
  projectSlug: string;
  githubUserId: number;
  policyFilePath?: string | null;
  now?: Date;
}

export type OpenReleaseTrainResult =
  | {
      readonly status: "refused";
      readonly reason: ReleasePolicyFailureReason | ReleaseTrainPlanFailureReason;
    }
  | {
      readonly status: "opened";
      readonly id: string;
      readonly trainDate: string;
      readonly state: ReleaseTrainState;
      readonly cutoffAt: Date;
      readonly isBeforeCutoff: boolean;
    }
  | {
      readonly status: "exists";
      readonly id: string;
      readonly trainDate: string;
      readonly state: ReleaseTrainState;
      readonly manifestId: string | null;
    };

export interface AttachReleaseTrainManifestInput {
  orgSlug: string;
  projectSlug: string;
  trainDate: string;
  manifestDigest: string;
  githubUserId: number;
}

export interface AttachReleaseTrainManifestResult {
  id: string;
  trainDate: string;
  state: ReleaseTrainState;
  manifestId: string;
  manifestDigest: string;
}

export interface ReleaseTrainSummary {
  id: string;
  trainDate: string;
  state: ReleaseTrainState;
  manifestId: string | null;
  manifestDigest: string | null;
  openedByGithubUserId: number;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Validate CLI arguments for `release train open`.
 */
export function validateOpenReleaseTrainArgs(input: {
  orgSlug: string;
  projectSlug: string;
  githubUserId: string | number;
}): { orgSlug: string; projectSlug: string; githubUserId: number } {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return { orgSlug: input.orgSlug, projectSlug: input.projectSlug, githubUserId };
}

/**
 * Validate CLI arguments for `release train attach`.
 */
export function validateAttachReleaseTrainArgs(input: {
  orgSlug: string;
  projectSlug: string;
  trainDate: string;
  manifestDigest: string;
  githubUserId: string | number;
}): AttachReleaseTrainManifestInput {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!isValidIsoDate(input.trainDate)) {
    throw new CliUsageError("train_date must be a valid YYYY-MM-DD calendar date");
  }
  if (!DIGEST_RE.test(input.manifestDigest)) {
    throw new CliUsageError("invalid digest format; expected sha256:<64 lowercase hex chars>");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    trainDate: input.trainDate,
    manifestDigest: input.manifestDigest,
    githubUserId,
  };
}

/**
 * Open (or report existing) daily release train for a project (P6-03).
 * Refuses fail-closed if policy cannot be loaded, release_train is disabled, or execution_time_local is null.
 */
export async function openReleaseTrain(
  pool: Pool,
  input: OpenReleaseTrainInput,
): Promise<OpenReleaseTrainResult> {
  const args = validateOpenReleaseTrainArgs(input);
  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);

  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "refused", reason: policyRes.reason };
  }

  const plan = planReleaseTrain({
    policy: policyRes.policy,
    now: input.now,
  });

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, args.orgSlug, args.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      args.githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    if (!plan.ok) {
      await audit(
        c,
        "release.train_open_refused",
        orgId,
        "project",
        projectId,
        {
          project_slug: args.projectSlug,
          reason: plan.reason,
        },
        args.githubUserId,
      );
      return { status: "refused", reason: plan.reason };
    }

    const ins = await c.query<{ id: string; train_date: string; state: ReleaseTrainState }>(
      `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
       VALUES ($1, $2, $3::date, 'open', $4)
       ON CONFLICT (project_id, train_date) DO NOTHING
       RETURNING id, train_date::text, state`,
      [orgId, projectId, plan.trainDate, args.githubUserId],
    );

    if (ins.rowCount === 1) {
      const row = ins.rows[0]!;
      await audit(
        c,
        "release.train_opened",
        orgId,
        "release_train",
        row.id,
        {
          project_slug: args.projectSlug,
          train_date: row.train_date,
          state: row.state,
          timezone: plan.timezone,
          cutoff_at: plan.cutoffAt.toISOString(),
          is_before_cutoff: plan.isBeforeCutoff,
        },
        args.githubUserId,
      );
      return {
        status: "opened",
        id: row.id,
        trainDate: row.train_date,
        state: row.state,
        cutoffAt: plan.cutoffAt,
        isBeforeCutoff: plan.isBeforeCutoff,
      };
    }

    const existing = await c.query<{
      id: string;
      train_date: string;
      state: ReleaseTrainState;
      manifest_id: string | null;
    }>(
      `SELECT id, train_date::text, state, manifest_id
         FROM release_trains
        WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date`,
      [orgId, projectId, plan.trainDate],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new Error("release train conflict could not be resolved");
    }
    return {
      status: "exists",
      id: row.id,
      trainDate: row.train_date,
      state: row.state,
      manifestId: row.manifest_id,
    };
  });
}

/**
 * Attach an immutable `release_train` manifest to an `open` release train (P6-03).
 */
export async function attachReleaseTrainManifest(
  pool: Pool,
  input: AttachReleaseTrainManifestInput,
): Promise<AttachReleaseTrainManifestResult> {
  const args = validateAttachReleaseTrainArgs(input);

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, args.orgSlug, args.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      args.githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const trainRes = await c.query<{ id: string; state: ReleaseTrainState }>(
      `SELECT id, state
         FROM release_trains
        WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date
        FOR UPDATE`,
      [orgId, projectId, args.trainDate],
    );
    const train = trainRes.rows[0];
    if (!train) {
      throw new Error("release train not found");
    }
    if (train.state !== "open") {
      throw new Error(`release train is not open (state=${train.state})`);
    }

    const manifestRes = await c.query<{
      id: string;
      kind: "release_train" | "emergency_hotfix";
      release_version: string;
      target_sha: string;
    }>(
      `SELECT id, kind, release_version, target_sha
         FROM release_manifests
        WHERE org_id = $1 AND project_id = $2 AND digest = $3`,
      [orgId, projectId, args.manifestDigest],
    );
    const manifest = manifestRes.rows[0];
    if (!manifest) {
      throw new Error("release manifest not found in project");
    }
    if (manifest.kind !== "release_train") {
      throw new Error("only release_train manifests can be attached to a release train");
    }

    const upd = await c.query<{
      id: string;
      train_date: string;
      state: ReleaseTrainState;
      manifest_id: string;
    }>(
      `UPDATE release_trains
          SET state = 'manifest_attached',
              manifest_id = $1,
              updated_at = now()
        WHERE id = $2
          AND org_id = $3
          AND project_id = $4
          AND state = 'open'
        RETURNING id, train_date::text, state, manifest_id`,
      [manifest.id, train.id, orgId, projectId],
    );
    if (upd.rowCount !== 1) {
      throw new Error("release train could not be updated");
    }
    const updated = upd.rows[0]!;

    await audit(
      c,
      "release.train_manifest_attached",
      orgId,
      "release_train",
      updated.id,
      {
        project_slug: args.projectSlug,
        train_date: updated.train_date,
        manifest_id: manifest.id,
        manifest_digest: args.manifestDigest,
        release_version: manifest.release_version,
        target_sha: manifest.target_sha,
      },
      args.githubUserId,
    );

    return {
      id: updated.id,
      trainDate: updated.train_date,
      state: updated.state,
      manifestId: updated.manifest_id,
      manifestDigest: args.manifestDigest,
    };
  });
}

/**
 * List release trains for a project, newest first (P6-03).
 */
export async function listReleaseTrains(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
): Promise<ReleaseTrainSummary[]> {
  if (!SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }

  const { orgId, projectId } = await resolveOrgAndProject(pool, orgSlug, projectSlug);
  const r = await pool.query<{
    id: string;
    train_date: string;
    state: ReleaseTrainState;
    manifest_id: string | null;
    manifest_digest: string | null;
    opened_by_github_user_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT rt.id,
            rt.train_date::text,
            rt.state,
            rt.manifest_id,
            rm.digest AS manifest_digest,
            rt.opened_by_github_user_id::text,
            rt.created_at,
            rt.updated_at
       FROM release_trains rt
       LEFT JOIN release_manifests rm
         ON rm.id = rt.manifest_id AND rm.project_id = rt.project_id AND rm.org_id = rt.org_id
      WHERE rt.org_id = $1 AND rt.project_id = $2
      ORDER BY rt.train_date DESC, rt.created_at DESC, rt.id DESC`,
    [orgId, projectId],
  );

  return r.rows.map((row) => ({
    id: row.id,
    trainDate: row.train_date,
    state: row.state,
    manifestId: row.manifest_id,
    manifestDigest: row.manifest_digest,
    openedByGithubUserId: Number(row.opened_by_github_user_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}
