import {
  type ApprovalCommandEnvironment,
  type ApprovalReceiptChecks,
  type ApprovalReceiptRow,
  canonicalizeReleaseManifest,
  computeReleaseManifestDigest,
  type DeployGateHotfixState,
  type DeployGateTrainState,
  evaluateApprovalEligibility,
  type EvaluateApprovalEligibilityResult,
  evaluateDeployGate,
  type EvaluateDeployGateResult,
  HOTFIX_EVIDENCE_MAX_BYTES,
  HOTFIX_STATES,
  type HotfixPriorContext,
  type HotfixState,
  isAnthropicSecretRefAllowed,
  isRoleKey,
  isValidOrgTimezone,
  manifestMatchesEffectivePolicy,
  parseIncidentId,
  parseReleaseManifest,
  planHotfixTransition,
  planReleaseTrain,
  planReleaseTrainWindows,
  PROVIDERS,
  RELEASE_MANIFEST_MAX_BYTES,
  type ReleaseManifestV1,
  type ReleasePolicyFailureReason,
  type ReleaseTrainPlanFailureReason,
  type ReleaseTrainState,
  resolveProjectTrainConfig,
  resolveTaskRefFromPullRequest,
  ROLE_KEYS,
  sanitizeHotfixEvidence,
  SecretRefSchema,
  type SecretRefStatus,
  sha256Hex,
} from "@aidevteam/contracts";
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { parseGithubUserId } from "./allowlist";
import { loadReleasePolicy } from "./policy-loader";
import {
  kekConfigFromEnv,
  loadKekStore,
  rewrapProviderSecret,
  type KekLoaderFs,
  type KekStore,
  type KekStoreConfig,
} from "./provider-secret-envelope";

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

export async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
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

async function resolveDbNow(c: PoolClient, override?: Date): Promise<Date> {
  if (override !== undefined) {
    return override;
  }
  const res = await c.query<{ now: Date }>("SELECT now() AS now");
  return res.rows[0]!.now;
}

export async function audit(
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

export async function setOrgTimezone(
  pool: Pool,
  orgSlug: string,
  timezone: string,
): Promise<{ orgId: string; orgSlug: string; previousTimezone: string; timezone: string }> {
  if (!SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!isValidOrgTimezone(timezone)) {
    throw new CliUsageError(`invalid timezone '${timezone}'`);
  }
  return tx(pool, async (c) => {
    const tzRes = await c.query("SELECT 1 FROM pg_timezone_names WHERE name = $1", [timezone]);
    if (tzRes.rowCount === 0) {
      throw new CliUsageError(`unknown timezone '${timezone}'`);
    }
    const org = await c.query<{ id: string; timezone: string }>(
      "SELECT id, timezone FROM orgs WHERE slug = $1 AND archived_at IS NULL",
      [orgSlug],
    );
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;
    const previousTimezone = org.rows[0].timezone;
    await c.query("UPDATE orgs SET timezone = $1, updated_at = now() WHERE id = $2", [timezone, orgId]);
    await audit(c, "org.timezone_changed", orgId, "org", orgId, {
      orgSlug,
      previousTimezone,
      newTimezone: timezone,
    });
    return { orgId, orgSlug, previousTimezone, timezone };
  });
}

export async function showOrgTimezone(
  pool: Pool,
  orgSlug: string,
): Promise<{ orgId: string; orgSlug: string; timezone: string }> {
  if (!SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  const r = await pool.query<{ id: string; slug: string; timezone: string }>(
    "SELECT id, slug, timezone FROM orgs WHERE slug = $1 AND archived_at IS NULL",
    [orgSlug],
  );
  if (!r.rows[0]) {
    throw new Error("org not found");
  }
  return {
    orgId: r.rows[0].id,
    orgSlug: r.rows[0].slug,
    timezone: r.rows[0].timezone,
  };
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

export type ProjectRepoLinkErrorCode =
  | "repo_not_found"
  | "repo_linked_other_org"
  | "repo_linked_other_project";

export class ProjectRepoLinkError extends Error {
  constructor(
    readonly code: ProjectRepoLinkErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProjectRepoLinkError";
  }
}

export interface ProjectRepoAuditContext {
  action: string;
  actorUserId?: string | null;
  actorGithubUserId?: number | null;
  source?: string;
  orgSlug?: string;
}

export interface ProjectRepoTargetById {
  orgId: string;
  projectId: string;
  projectSlug: string;
  repoFullName: string;
  audit?: ProjectRepoAuditContext;
}

function assertValidRepoFullName(repoFullName: string): void {
  if (!REPO_FULL_NAME_RE.test(repoFullName)) {
    throw new Error("repository must be in owner/name format");
  }
  const [owner, name] = repoFullName.split("/");
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw new Error("repository must be in owner/name format");
  }
}

async function resolveOrgAndProject(
  c: PoolClient | Pool,
  orgSlug: string,
  projectSlug: string,
): Promise<{ orgId: string; projectId: string; orgSlug: string; projectSlug: string }> {
  if (!SLUG_RE.test(orgSlug)) throw new Error("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  if (!SLUG_RE.test(projectSlug)) throw new Error("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");

  const org = await c.query<{ id: string; slug: string }>(
    "SELECT id, slug FROM orgs WHERE slug = $1 AND archived_at IS NULL",
    [orgSlug],
  );
  if (!org.rows[0]) throw new Error("org not found");
  const orgId = org.rows[0].id;

  const proj = await c.query<{ id: string; slug: string }>(
    "SELECT id, slug FROM projects WHERE org_id = $1 AND slug = $2 AND archived_at IS NULL",
    [orgId, projectSlug],
  );
  if (!proj.rows[0]) throw new Error("project not found in org");
  const projectId = proj.rows[0].id;

  return { orgId, projectId, orgSlug: org.rows[0].slug, projectSlug: proj.rows[0].slug };
}

async function resolveRepoInfo(
  c: PoolClient,
  repoFullName: string,
): Promise<{ repoId: number; installationId: number | null }> {
  assertValidRepoFullName(repoFullName);
  const repo = await c.query<{ id: string; installation_id: string | null }>(
    "SELECT id::text AS id, installation_id::text AS installation_id FROM github_repositories WHERE full_name = $1",
    [repoFullName],
  );
  if (!repo.rows[0]) {
    throw new ProjectRepoLinkError("repo_not_found", "repository not found in github_repositories");
  }
  return {
    repoId: Number(repo.rows[0].id),
    installationId: repo.rows[0].installation_id !== null ? Number(repo.rows[0].installation_id) : null,
  };
}

async function writeProjectRepoAudit(
  c: PoolClient,
  target: ProjectRepoTargetById,
  repoId: number,
  defaultAction: string,
): Promise<void> {
  const auditCtx = target.audit ?? { action: defaultAction };
  const metadata: Record<string, unknown> = {
    ...(auditCtx.source ? { source: auditCtx.source } : {}),
    ...(auditCtx.orgSlug ? { orgSlug: auditCtx.orgSlug } : {}),
    projectSlug: target.projectSlug,
    repoFullName: target.repoFullName,
    repoId: String(repoId),
  };
  await c.query(
    `INSERT INTO audit_events (org_id, actor_user_id, actor_github_user_id, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      target.orgId,
      auditCtx.actorUserId ?? null,
      auditCtx.actorGithubUserId ?? null,
      auditCtx.action,
      "project_repository",
      `${target.projectId}:${repoId}`,
      JSON.stringify(metadata),
    ],
  );
}

async function linkProjectRepoInTx(c: PoolClient, target: ProjectRepoTargetById): Promise<boolean> {
  const { repoId, installationId } = await resolveRepoInfo(c, target.repoFullName);
  // Serialize cross-org and cross-project link checks per repository without requiring a schema migration.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('project_repo_link:' || $1::text))", [repoId]);

  if (installationId !== null) {
    const inst = await c.query<{ org_id: string; revoked_at: Date | null }>(
      "SELECT org_id, revoked_at FROM org_github_installations WHERE installation_id = $1",
      [installationId],
    );
    const instRow = inst.rows[0];
    if (instRow) {
      if (instRow.org_id !== target.orgId) {
        throw new ProjectRepoLinkError(
          "repo_linked_other_org",
          "repository installation belongs to another org",
        );
      }
      if (instRow.revoked_at !== null) {
        throw new ProjectRepoLinkError(
          "repo_linked_other_org",
          "repository installation is revoked",
        );
      }
    }
  }

  const existing = await c.query<{ org_id: string; project_id: string }>(
    "SELECT org_id, project_id FROM project_repositories WHERE repo_id = $1",
    [repoId],
  );
  for (const row of existing.rows) {
    if (row.org_id !== target.orgId) {
      throw new ProjectRepoLinkError(
        "repo_linked_other_org",
        "repository is already linked to a project in another org",
      );
    }
    if (row.project_id !== target.projectId) {
      throw new ProjectRepoLinkError(
        "repo_linked_other_project",
        "repository is already linked to another project in this org",
      );
    }
  }
  if (existing.rows.length > 0) {
    return false;
  }

  await c.query(
    "INSERT INTO project_repositories (org_id, project_id, repo_id) VALUES ($1, $2, $3)",
    [target.orgId, target.projectId, repoId],
  );
  await writeProjectRepoAudit(c, target, repoId, "project.repo_linked");
  await relinkSyncedPullRequests(c, {
    orgId: target.orgId,
    projectId: target.projectId,
    projectSlug: target.projectSlug,
    repoId,
  });
  return true;
}

async function unlinkProjectRepoInTx(c: PoolClient, target: ProjectRepoTargetById): Promise<boolean> {
  const { repoId } = await resolveRepoInfo(c, target.repoFullName);
  const del = await c.query(
    "DELETE FROM project_repositories WHERE org_id = $1 AND project_id = $2 AND repo_id = $3",
    [target.orgId, target.projectId, repoId],
  );
  if (del.rowCount === 1) {
    await writeProjectRepoAudit(c, target, repoId, "project.repo_unlinked");
  }
  return del.rowCount === 1;
}

/**
 * Link a synced GitHub repository to a project identified by orgId/projectId (UXR-13).
 * Enforces single-org ownership across installations and writes an audit event in the same transaction.
 */
export async function linkProjectRepoById(pool: Pool, target: ProjectRepoTargetById): Promise<boolean> {
  return tx(pool, (c) => linkProjectRepoInTx(c, target));
}

/**
 * Unlink a GitHub repository from a project identified by orgId/projectId (UXR-13).
 */
export async function unlinkProjectRepoById(pool: Pool, target: ProjectRepoTargetById): Promise<boolean> {
  return tx(pool, (c) => unlinkProjectRepoInTx(c, target));
}

/**
 * Link a synced GitHub repository to a project within an org (P5-03).
 * Enforces one-project-per-repo-per-org, blocks cross-org reuse, and writes an audit event.
 */
export async function linkProjectRepo(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  repoFullName: string,
): Promise<boolean> {
  return tx(pool, async (c) => {
    assertValidRepoFullName(repoFullName);
    const { orgId, projectId } = await resolveOrgAndProject(c, orgSlug, projectSlug);
    return linkProjectRepoInTx(c, {
      orgId,
      projectId,
      projectSlug,
      repoFullName,
      audit: { action: "admin.repo_linked", source: "cli", orgSlug },
    });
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
    assertValidRepoFullName(repoFullName);
    const { orgId, projectId } = await resolveOrgAndProject(c, orgSlug, projectSlug);
    return unlinkProjectRepoInTx(c, {
      orgId,
      projectId,
      projectSlug,
      repoFullName,
      audit: { action: "admin.repo_unlinked", source: "cli", orgSlug },
    });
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
const IMAGE_DIGEST_REF_RE = /^[a-z0-9./-]+@sha256:[0-9a-f]{64}$/;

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

export function verifyCanonicalManifest(canonicalJson: string, expectedDigest: string): boolean {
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
 * Which of these receipts were already used for a completed deployment, and which approvers are still on the
 * sign-in allowlist (GATE-FIX-1). Shared by `release eligibility` and `release gate`.
 */
async function loadReceiptChecks(
  c: PoolClient,
  orgId: string,
  projectId: string,
  receipts: readonly ApprovalReceiptRow[],
): Promise<ApprovalReceiptChecks> {
  const allowed = await c.query<{ github_user_id: string }>(
    "SELECT github_user_id::text FROM user_allowlist WHERE github_user_id = ANY($1::bigint[])",
    [receipts.map((r) => r.approver_github_user_id)],
  );

  // release.sh runs the gate from the new image before it migrates. Before migration 0067 there is no
  // deployment_records table, so no deployment can have been recorded. Any other error must propagate.
  const table = await c.query<{ present: boolean }>(
    "SELECT to_regclass('deployment_records') IS NOT NULL AS present",
  );
  const deployed = table.rows[0]!.present
    ? await c.query<{ approval_receipt_id: string }>(
        `SELECT DISTINCT approval_receipt_id
           FROM deployment_records
          WHERE org_id = $1 AND project_id = $2 AND kind = 'deployed'
            AND approval_receipt_id = ANY($3::uuid[])`,
        [orgId, projectId, receipts.map((r) => r.id)],
      )
    : { rows: [] };

  return {
    deployedReceiptIds: deployed.rows.map((r) => r.approval_receipt_id),
    allowlistedApproverIds: allowed.rows.map((r) => Number(r.github_user_id)),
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

    const now = await resolveDbNow(c, input.now);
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
      receiptChecks: await loadReceiptChecks(c, orgId, projectId, receipts),
      now,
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

export interface CheckReleaseGateInput {
  orgSlug: string;
  projectSlug: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
  apiImage: string;
  webImage: string;
  policyFilePath?: string | null;
  now?: Date;
}

export type CheckReleaseGateOutcome =
  | {
      readonly status: "policy_error";
      readonly reason: ReleasePolicyFailureReason;
    }
  | {
      readonly status: "checked";
      readonly result: EvaluateDeployGateResult;
    };

export interface ValidatedReleaseGateArgs {
  orgSlug: string;
  projectSlug: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
  apiImage: string;
  webImage: string;
}

/**
 * Validate CLI arguments for `release gate` before loading policy or connecting to DB.
 */
export function validateReleaseGateArgs(input: {
  orgSlug: string;
  projectSlug: string;
  manifestDigest: string;
  targetSha: string;
  pipelineRunId: string;
  apiImage: string;
  webImage: string;
}): ValidatedReleaseGateArgs {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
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
    /[\r\n\0\s]/.test(input.pipelineRunId)
  ) {
    throw new CliUsageError(
      "pipeline_run_id must be 1-64 characters without whitespace or control characters",
    );
  }
  if (!IMAGE_DIGEST_REF_RE.test(input.apiImage)) {
    throw new CliUsageError("invalid api_image; expected <repo>@sha256:<64 lowercase hex chars>");
  }
  if (!IMAGE_DIGEST_REF_RE.test(input.webImage)) {
    throw new CliUsageError("invalid web_image; expected <repo>@sha256:<64 lowercase hex chars>");
  }
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    manifestDigest: input.manifestDigest,
    targetSha: input.targetSha,
    pipelineRunId: input.pipelineRunId,
    apiImage: input.apiImage,
    webImage: input.webImage,
  };
}

/**
 * Evaluate the runtime deploy gate (read-only on release/approval state, writes release.deploy_gate_checked audit) (P6-08).
 */
export async function checkReleaseGate(
  pool: Pool,
  input: CheckReleaseGateInput,
): Promise<CheckReleaseGateOutcome> {
  const args = validateReleaseGateArgs(input);
  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);

  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "policy_error", reason: policyRes.reason };
  }

  return tx(pool, async (c) => {
    const org = await c.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM orgs WHERE slug = $1 AND archived_at IS NULL",
      [args.orgSlug],
    );
    if (!org.rows[0]) throw new CliUsageError("org not found");
    const orgId = org.rows[0].id;
    const dbOrgSlug = org.rows[0].slug;

    const proj = await c.query<{ id: string; slug: string }>(
      "SELECT id, slug FROM projects WHERE org_id = $1 AND slug = $2 AND archived_at IS NULL",
      [orgId, args.projectSlug],
    );
    if (!proj.rows[0]) throw new CliUsageError("project not found in org");
    const projectId = proj.rows[0].id;
    const dbProjectSlug = proj.rows[0].slug;

    const manifestRes = await c.query<{ id: string; digest: string; canonical_json: string }>(
      `SELECT id, digest, canonical_json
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

    const now = await resolveDbNow(c, input.now);
    let train: DeployGateTrainState | null = null;
    let hotfix: DeployGateHotfixState | null = null;

    if (parsedManifest.manifest.kind === "release_train") {
      const trainPlan = planReleaseTrain({
        policy: policyRes.policy,
        orgSlug: dbOrgSlug,
        projectSlug: dbProjectSlug,
        now,
      });
      if (trainPlan.ok) {
        const trainRes = await c.query<{
          train_date: string;
          train_window: string;
          state: string;
          manifest_id: string | null;
        }>(
          `SELECT train_date::text, train_window, state, manifest_id
             FROM release_trains
            WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date
            ORDER BY (manifest_id = $4) DESC NULLS LAST, train_window ASC, id ASC
            LIMIT 1`,
          [orgId, projectId, trainPlan.trainDate, manifestRow.id],
        );
        const trainRow = trainRes.rows[0];
        if (trainRow) {
          train = {
            trainDate: trainRow.train_date,
            trainWindow: trainRow.train_window,
            state: trainRow.state,
            manifestId: trainRow.manifest_id,
          };
        }
      }
    } else if (parsedManifest.manifest.kind === "emergency_hotfix") {
      const hotfixRes = await c.query<{
        state: string;
        manifest_id: string | null;
      }>(
        `SELECT state, manifest_id
           FROM hotfixes
          WHERE org_id = $1 AND project_id = $2 AND manifest_id = $3
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
        [orgId, projectId, manifestRow.id],
      );
      const hotfixRow = hotfixRes.rows[0];
      if (hotfixRow) {
        hotfix = {
          state: hotfixRow.state,
          manifestId: hotfixRow.manifest_id,
        };
      }
    }

    const result = evaluateDeployGate({
      policy: policyRes.policy,
      manifest: parsedManifest.manifest,
      storedDigest: manifestRow.digest,
      request: {
        orgSlug: dbOrgSlug,
        projectId,
        projectSlug: dbProjectSlug,
        manifestDigest: args.manifestDigest,
        targetSha: args.targetSha,
        pipelineRunId: args.pipelineRunId,
        images: [
          { name: "api", ref: args.apiImage },
          { name: "web", ref: args.webImage },
        ],
      },
      receipts,
      receiptChecks: await loadReceiptChecks(c, orgId, projectId, receipts),
      train,
      hotfix,
      manifestId: manifestRow.id,
      now,
    });

    await audit(c, "release.deploy_gate_checked", orgId, "release_manifest", manifestRow.id, {
      digest: args.manifestDigest,
      target_sha: args.targetSha,
      pipeline_run_id: args.pipelineRunId,
      images: {
        api: args.apiImage,
        web: args.webImage,
      },
      ok: result.ok,
      receipt_id: result.ok ? result.receiptId : null,
      reasons: result.ok ? [] : result.reasons,
    });

    return { status: "checked", result };
  });
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRAIN_WINDOW_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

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

export type ReleaseTrainOpenFailureReason =
  | ReleasePolicyFailureReason
  | ReleaseTrainPlanFailureReason
  | "train_window_required"
  | "train_window_not_in_policy"
  | "train_window_excluded_by_project_override"
  | "train_window_already_exists"
  | "train_daily_limit_exceeded";

export interface OpenReleaseTrainInput {
  orgSlug: string;
  projectSlug: string;
  githubUserId: number;
  window?: string;
  policyFilePath?: string | null;
  now?: Date;
}

export type OpenReleaseTrainResult =
  | {
      readonly status: "refused";
      readonly reason: ReleaseTrainOpenFailureReason;
    }
  | {
      readonly status: "opened";
      readonly id: string;
      readonly trainDate: string;
      readonly trainWindow: string;
      readonly state: ReleaseTrainState;
      readonly cutoffAt: Date;
      readonly isBeforeCutoff: boolean;
    }
  | {
      readonly status: "exists";
      readonly id: string;
      readonly trainDate: string;
      readonly trainWindow: string;
      readonly state: ReleaseTrainState;
      readonly manifestId: string | null;
    };

export interface AttachReleaseTrainManifestInput {
  orgSlug: string;
  projectSlug: string;
  trainDate: string;
  trainWindow?: string;
  manifestDigest: string;
  githubUserId: number;
  policyFilePath?: string | null;
  now?: Date;
}

export interface AttachReleaseTrainManifestResult {
  id: string;
  trainDate: string;
  trainWindow: string;
  state: ReleaseTrainState;
  manifestId: string;
  manifestDigest: string;
}

export interface ReleaseTrainSummary {
  id: string;
  trainDate: string;
  trainWindow: string;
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
  window?: string;
}): { orgSlug: string; projectSlug: string; githubUserId: number; window?: string } {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (input.window !== undefined && !TRAIN_WINDOW_RE.test(input.window)) {
    throw new CliUsageError("train window must match HH:MM (00:00-23:59)");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    githubUserId,
    ...(input.window !== undefined ? { window: input.window } : {}),
  };
}

/**
 * Validate CLI arguments for `release train attach`.
 */
export function validateAttachReleaseTrainArgs(input: {
  orgSlug: string;
  projectSlug: string;
  trainDate: string;
  trainWindow?: string;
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
  if (input.trainWindow !== undefined && !TRAIN_WINDOW_RE.test(input.trainWindow)) {
    throw new CliUsageError("train window must match HH:MM (00:00-23:59)");
  }
  if (!DIGEST_RE.test(input.manifestDigest)) {
    throw new CliUsageError("invalid digest format; expected sha256:<64 lowercase hex chars>");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    trainDate: input.trainDate,
    ...(input.trainWindow !== undefined ? { trainWindow: input.trainWindow } : {}),
    manifestDigest: input.manifestDigest,
    githubUserId,
  };
}

/**
 * Open a daily release train for a project and window (P6-03 / P6-03B).
 * Refuses fail-closed if policy cannot be loaded, release_train is disabled, window is invalid/missing/taken,
 * or daily batch limit is exceeded.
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

  return tx(pool, async (c) => {
    const {
      orgId,
      projectId,
      orgSlug: dbOrgSlug,
      projectSlug: dbProjectSlug,
    } = await resolveOrgAndProject(c, args.orgSlug, args.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      args.githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    // Serialize per-project train opens so daily batch limits cannot race across concurrent calls.
    await c.query("SELECT id FROM projects WHERE id = $1 AND org_id = $2 FOR UPDATE", [
      projectId,
      orgId,
    ]);

    const now = await resolveDbNow(c, input.now);
    const plan = planReleaseTrainWindows({
      policy: policyRes.policy,
      orgSlug: dbOrgSlug,
      projectSlug: dbProjectSlug,
      now,
    });

    if (!plan.ok) {
      await audit(
        c,
        "release.train_open_refused",
        orgId,
        "project",
        projectId,
        {
          project_slug: dbProjectSlug,
          reason: plan.reason,
        },
        args.githubUserId,
      );
      return { status: "refused", reason: plan.reason };
    }

    let targetWindow = plan.windows[0]!;
    if (args.window === undefined) {
      if (plan.globalWindows.length > 1) {
        await audit(
          c,
          "release.train_open_refused",
          orgId,
          "project",
          projectId,
          {
            project_slug: dbProjectSlug,
            train_date: plan.trainDate,
            reason: "train_window_required",
          },
          args.githubUserId,
        );
        return { status: "refused", reason: "train_window_required" };
      }
      targetWindow = plan.windows[0]!;
    } else {
      const matched = plan.windows.find((w) => w.window === args.window);
      if (!matched) {
        const reason =
          plan.override !== null && plan.globalWindows.includes(args.window)
            ? "train_window_excluded_by_project_override"
            : "train_window_not_in_policy";
        await audit(
          c,
          "release.train_open_refused",
          orgId,
          "project",
          projectId,
          {
            project_slug: dbProjectSlug,
            train_date: plan.trainDate,
            train_window: args.window,
            reason,
          },
          args.githubUserId,
        );
        return { status: "refused", reason };
      }
      targetWindow = matched;
    }

    const existingRes = await c.query<{
      id: string;
      train_date: string;
      train_window: string;
      state: ReleaseTrainState;
      manifest_id: string | null;
    }>(
      `SELECT id, train_date::text, train_window, state, manifest_id
         FROM release_trains
        WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date
        ORDER BY train_window ASC, id ASC`,
      [orgId, projectId, plan.trainDate],
    );

    const sameWindow = existingRes.rows.find((r) => r.train_window === targetWindow.window);
    if (sameWindow) {
      await audit(
        c,
        "release.train_open_refused",
        orgId,
        "project",
        projectId,
        {
          project_slug: dbProjectSlug,
          train_date: plan.trainDate,
          train_window: targetWindow.window,
          reason: "train_window_already_exists",
        },
        args.githubUserId,
      );
      return { status: "refused", reason: "train_window_already_exists" };
    }

    const maxBatchesPerDay = plan.maxBatchesPerProjectPerDay;
    if (existingRes.rows.length >= maxBatchesPerDay) {
      await audit(
        c,
        "release.train_open_refused",
        orgId,
        "project",
        projectId,
        {
          project_slug: dbProjectSlug,
          train_date: plan.trainDate,
          train_window: targetWindow.window,
          max_batches_per_day: maxBatchesPerDay,
          reason: "train_daily_limit_exceeded",
        },
        args.githubUserId,
      );
      return { status: "refused", reason: "train_daily_limit_exceeded" };
    }

    const ins = await c.query<{
      id: string;
      train_date: string;
      train_window: string;
      state: ReleaseTrainState;
    }>(
      `INSERT INTO release_trains (org_id, project_id, train_date, train_window, state, opened_by_github_user_id)
       VALUES ($1, $2, $3::date, $4, 'open', $5)
       ON CONFLICT (project_id, train_date, train_window) DO NOTHING
       RETURNING id, train_date::text, train_window, state`,
      [orgId, projectId, plan.trainDate, targetWindow.window, args.githubUserId],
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
          train_window: row.train_window,
          state: row.state,
          timezone: plan.timezone,
          cutoff_at: targetWindow.cutoffAt.toISOString(),
          is_before_cutoff: targetWindow.isBeforeCutoff,
        },
        args.githubUserId,
      );
      return {
        status: "opened",
        id: row.id,
        trainDate: row.train_date,
        trainWindow: row.train_window,
        state: row.state,
        cutoffAt: targetWindow.cutoffAt,
        isBeforeCutoff: targetWindow.isBeforeCutoff,
      };
    }

    throw new Error("release train conflict could not be resolved");
  });
}

/**
 * Attach an immutable `release_train` manifest to an `open` release train (P6-03 / P6-03B / MO-14B).
 * Validates active policy & per-project train overrides at DB `now()` and audits policy refusals.
 */
export async function attachReleaseTrainManifest(
  pool: Pool,
  input: AttachReleaseTrainManifestInput,
): Promise<AttachReleaseTrainManifestResult> {
  const args = validateAttachReleaseTrainArgs(input);
  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);

  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    throw new Error(`release train attach refused: ${policyRes.reason}`);
  }

  const outcome = await tx(pool, async (c) => {
    const {
      orgId,
      projectId,
      orgSlug: dbOrgSlug,
      projectSlug: dbProjectSlug,
    } = await resolveOrgAndProject(c, args.orgSlug, args.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      args.githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const trainRes =
      args.trainWindow !== undefined
        ? await c.query<{ id: string; train_window: string; state: ReleaseTrainState }>(
            `SELECT id, train_window, state
               FROM release_trains
              WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date AND train_window = $4
              FOR UPDATE`,
            [orgId, projectId, args.trainDate, args.trainWindow],
          )
        : await c.query<{ id: string; train_window: string; state: ReleaseTrainState }>(
            `SELECT id, train_window, state
               FROM release_trains
              WHERE org_id = $1 AND project_id = $2 AND train_date = $3::date
              ORDER BY train_window ASC
              FOR UPDATE`,
            [orgId, projectId, args.trainDate],
          );

    if (trainRes.rows.length === 0) {
      throw new Error("release train not found");
    }
    if (trainRes.rows.length > 1) {
      throw new Error("multiple release trains exist for this date; specify --window HH:MM");
    }
    const train = trainRes.rows[0]!;
    if (train.state !== "open") {
      throw new Error(`release train is not open (state=${train.state})`);
    }

    const manifestRes = await c.query<{
      id: string;
      kind: "release_train" | "emergency_hotfix";
      release_version: string;
      target_sha: string;
      canonical_json: string;
    }>(
      `SELECT id, kind, release_version, target_sha, canonical_json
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
    if (!verifyCanonicalManifest(manifest.canonical_json, args.manifestDigest)) {
      throw new Error("stored release manifest failed canonical digest verification");
    }
    const parsedManifest = parseReleaseManifest(JSON.parse(manifest.canonical_json));
    if (!parsedManifest.ok) {
      throw new Error("stored release manifest failed schema validation");
    }

    const refuseAttach = async (reason: string) => {
      await audit(
        c,
        "release.train_manifest_attach_refused",
        orgId,
        "release_train",
        train.id,
        {
          project_slug: dbProjectSlug,
          train_date: args.trainDate,
          train_window: train.train_window,
          manifest_id: manifest.id,
          manifest_digest: args.manifestDigest,
          reason,
        },
        args.githubUserId,
      );
      return { ok: false as const, reason };
    };

    if (!manifestMatchesEffectivePolicy(parsedManifest.manifest, policyRes.policy)) {
      return refuseAttach("policy_version_mismatch");
    }

    if (parsedManifest.manifest.project_slug !== dbProjectSlug) {
      return refuseAttach("project_mismatch");
    }

    if (policyRes.policy.release_train.enabled !== true) {
      return refuseAttach("train_disabled");
    }

    const now = await resolveDbNow(c, input.now);
    const resolved = resolveProjectTrainConfig({
      policy: policyRes.policy,
      orgSlug: dbOrgSlug,
      projectSlug: dbProjectSlug,
      now,
    });
    if (!resolved.ok) {
      return refuseAttach(resolved.reason);
    }

    if (!resolved.windows.includes(train.train_window)) {
      const reason =
        resolved.override !== null && resolved.globalWindows.includes(train.train_window)
          ? "train_window_excluded_by_project_override"
          : "train_window_not_in_policy";
      return refuseAttach(reason);
    }

    const upd = await c.query<{
      id: string;
      train_date: string;
      train_window: string;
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
        RETURNING id, train_date::text, train_window, state, manifest_id`,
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
        project_slug: dbProjectSlug,
        train_date: updated.train_date,
        train_window: updated.train_window,
        manifest_id: manifest.id,
        manifest_digest: args.manifestDigest,
        release_version: manifest.release_version,
        target_sha: manifest.target_sha,
      },
      args.githubUserId,
    );

    return {
      ok: true as const,
      result: {
        id: updated.id,
        trainDate: updated.train_date,
        trainWindow: updated.train_window,
        state: updated.state,
        manifestId: updated.manifest_id,
        manifestDigest: args.manifestDigest,
      },
    };
  });

  if (!outcome.ok) {
    throw new Error(`release train attach refused: ${outcome.reason}`);
  }
  return outcome.result;
}

/**
 * List release trains for a project, newest first (P6-03 / P6-03B).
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
    train_window: string;
    state: ReleaseTrainState;
    manifest_id: string | null;
    manifest_digest: string | null;
    opened_by_github_user_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT rt.id,
            rt.train_date::text,
            rt.train_window,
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
      ORDER BY rt.train_date DESC, rt.train_window DESC, rt.created_at DESC, rt.id DESC`,
    [orgId, projectId],
  );

  return r.rows.map((row) => ({
    id: row.id,
    trainDate: row.train_date,
    trainWindow: row.train_window,
    state: row.state,
    manifestId: row.manifest_id,
    manifestDigest: row.manifest_digest,
    openedByGithubUserId: Number(row.opened_by_github_user_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

function readSmallUtf8File(filePath: string, maxBytes: number, label: string): string {
  if (!filePath || /[\r\n\0]/.test(filePath)) {
    throw new CliUsageError(`${label} path is invalid`);
  }
  const st = statSync(filePath);
  if (!st.isFile()) {
    throw new CliUsageError(`${label} path must be a regular file`);
  }
  if (st.size > maxBytes) {
    throw new CliUsageError(`${label} exceeds ${maxBytes} byte limit`);
  }
  const rawText = readFileSync(filePath, "utf8");
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw new CliUsageError(`${label} exceeds ${maxBytes} byte limit`);
  }
  return rawText;
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface OpenHotfixInput {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  severity: string;
  justificationFile?: string;
  justificationText?: string;
  githubUserId: number;
  policyFilePath?: string | null;
}

export type OpenHotfixResult =
  | { readonly status: "policy_error"; readonly reason: ReleasePolicyFailureReason }
  | { readonly status: "refused"; readonly reasons: string[] }
  | {
      readonly status: "opened";
      readonly id: string;
      readonly incidentId: string;
      readonly severity: string;
      readonly state: HotfixState;
    };

export interface AttachHotfixManifestInput {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  manifestDigest: string;
  githubUserId: number;
  policyFilePath?: string | null;
}

export type AttachHotfixManifestResult =
  | { readonly status: "policy_error"; readonly reason: ReleasePolicyFailureReason }
  | { readonly status: "refused"; readonly reasons: string[] }
  | {
      readonly status: "attached";
      readonly id: string;
      readonly incidentId: string;
      readonly manifestId: string;
      readonly manifestDigest: string;
    };

export interface AdvanceHotfixInput {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  toState: HotfixState;
  evidenceFile?: string;
  evidence?: Record<string, unknown>;
  githubUserId: number;
  policyFilePath?: string | null;
  now?: Date;
}

export type AdvanceHotfixResult =
  | { readonly status: "policy_error"; readonly reason: ReleasePolicyFailureReason }
  | { readonly status: "refused"; readonly reasons: string[] }
  | {
      readonly status: "advanced";
      readonly id: string;
      readonly incidentId: string;
      readonly fromState: HotfixState;
      readonly toState: HotfixState;
    };

export interface HotfixEventSummary {
  id: string;
  fromState: HotfixState | null;
  toState: HotfixState;
  actorGithubUserId: number;
  evidence: Record<string, unknown>;
  createdAt: Date;
}

export interface HotfixSummary {
  id: string;
  incidentId: string;
  severity: string;
  severityJustification: string;
  branchName: string | null;
  state: HotfixState;
  manifestId: string | null;
  manifestDigest: string | null;
  openedByGithubUserId: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShowHotfixResult extends HotfixSummary {
  events: HotfixEventSummary[];
}

/**
 * Validate CLI arguments for `release hotfix open`.
 */
export function validateOpenHotfixArgs(input: {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  severity: string;
  justificationFile: string;
  githubUserId: string | number;
}): {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  severity: string;
  justificationFile: string;
  githubUserId: number;
} {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(input.incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }
  if (!input.severity || input.severity.length > 16 || /[\r\n\0]/.test(input.severity)) {
    throw new CliUsageError("severity must be a non-empty string up to 16 chars");
  }
  if (!input.justificationFile || /[\r\n\0]/.test(input.justificationFile)) {
    throw new CliUsageError("justification_file path is required");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    incidentId: input.incidentId,
    severity: input.severity,
    justificationFile: input.justificationFile,
    githubUserId,
  };
}

/**
 * Validate CLI arguments for `release hotfix attach-manifest`.
 */
export function validateAttachHotfixManifestArgs(input: {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  manifestDigest: string;
  githubUserId: string | number;
}): {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  manifestDigest: string;
  githubUserId: number;
} {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(input.incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }
  if (!DIGEST_RE.test(input.manifestDigest)) {
    throw new CliUsageError("invalid digest format; expected sha256:<64 lowercase hex chars>");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    incidentId: input.incidentId,
    manifestDigest: input.manifestDigest,
    githubUserId,
  };
}

/**
 * Validate CLI arguments for `release hotfix advance`.
 */
export function validateAdvanceHotfixArgs(input: {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  toState: string;
  evidenceFile: string;
  githubUserId: string | number;
}): {
  orgSlug: string;
  projectSlug: string;
  incidentId: string;
  toState: HotfixState;
  evidenceFile: string;
  githubUserId: number;
} {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("project slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(input.incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }
  if (
    !(HOTFIX_STATES as readonly string[]).includes(input.toState) ||
    input.toState === "INCIDENT_CONFIRMED"
  ) {
    throw new CliUsageError("to_state must be a valid target hotfix state");
  }
  if (!input.evidenceFile || /[\r\n\0]/.test(input.evidenceFile)) {
    throw new CliUsageError("evidence_file path is required");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);
  return {
    orgSlug: input.orgSlug,
    projectSlug: input.projectSlug,
    incidentId: input.incidentId,
    toState: input.toState as HotfixState,
    evidenceFile: input.evidenceFile,
    githubUserId,
  };
}

/**
 * Open a new SEV1/SEV2 emergency hotfix incident for a project (P6-04).
 */
export async function openHotfix(
  pool: Pool,
  input: OpenHotfixInput,
): Promise<OpenHotfixResult> {
  if (!SLUG_RE.test(input.orgSlug) || !SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("org and project slugs must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(input.incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);

  const justification =
    input.justificationText !== undefined
      ? input.justificationText
      : readSmallUtf8File(
          input.justificationFile ?? "",
          HOTFIX_EVIDENCE_MAX_BYTES,
          "justification file",
        );

  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);
  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "policy_error", reason: policyRes.reason };
  }

  const plan = planHotfixTransition({
    policy: policyRes.policy,
    from: null,
    to: "INCIDENT_CONFIRMED",
    incidentId: input.incidentId,
    evidence: {
      incident_id: input.incidentId,
      severity: input.severity,
      severity_justification: justification,
    },
  });

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, input.orgSlug, input.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    if (!plan.ok) {
      await audit(
        c,
        "release.hotfix_refused",
        orgId,
        "project",
        projectId,
        {
          action: "open",
          project_slug: input.projectSlug,
          incident_id: input.incidentId,
          reasons: plan.reasons,
        },
        githubUserId,
      );
      return { status: "refused", reasons: plan.reasons };
    }

    const sanitized = sanitizeHotfixEvidence("INCIDENT_CONFIRMED", {
      incident_id: input.incidentId,
      severity: input.severity,
      severity_justification: justification,
    });
    const cleanJustification = String(sanitized.severity_justification);

    const ins = await c.query<{ id: string }>(
      `INSERT INTO hotfixes (
         org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id
       ) VALUES ($1, $2, $3, $4, $5, 'INCIDENT_CONFIRMED', $6)
       ON CONFLICT (project_id, incident_id) DO NOTHING
       RETURNING id`,
      [orgId, projectId, input.incidentId, input.severity, cleanJustification, githubUserId],
    );

    if (ins.rowCount !== 1) {
      await audit(
        c,
        "release.hotfix_refused",
        orgId,
        "project",
        projectId,
        {
          action: "open",
          project_slug: input.projectSlug,
          incident_id: input.incidentId,
          reasons: ["duplicate_incident_id"],
        },
        githubUserId,
      );
      return { status: "refused", reasons: ["duplicate_incident_id"] };
    }

    const hotfixId = ins.rows[0]!.id;
    await c.query(
      `INSERT INTO hotfix_events (
         org_id, project_id, hotfix_id, from_state, to_state, actor_github_user_id, evidence
       ) VALUES ($1, $2, $3, NULL, 'INCIDENT_CONFIRMED', $4, $5::jsonb)`,
      [orgId, projectId, hotfixId, githubUserId, JSON.stringify(sanitized)],
    );

    await audit(
      c,
      "release.hotfix_opened",
      orgId,
      "hotfix",
      hotfixId,
      {
        project_slug: input.projectSlug,
        incident_id: input.incidentId,
        severity: input.severity,
        state: "INCIDENT_CONFIRMED",
      },
      githubUserId,
    );

    await c.query(
      `INSERT INTO notification_outbox (org_id, channel, event_kind, payload)
       VALUES ($1, 'email', 'hotfix_opened', $2::jsonb)`,
      [
        orgId,
        JSON.stringify({
          project_id: projectId,
          project_slug: input.projectSlug,
          hotfix_id: hotfixId,
          incident_id: input.incidentId,
          severity: input.severity,
          opened_by_github_user_id: githubUserId,
          occurred_at: new Date().toISOString(),
        }),
      ],
    );

    return {
      status: "opened",
      id: hotfixId,
      incidentId: input.incidentId,
      severity: input.severity,
      state: "INCIDENT_CONFIRMED",
    };
  });
}

/**
 * Attach an immutable `emergency_hotfix` manifest to an open hotfix before owner approval (P6-04).
 */
export async function attachHotfixManifest(
  pool: Pool,
  input: AttachHotfixManifestInput,
): Promise<AttachHotfixManifestResult> {
  const args = validateAttachHotfixManifestArgs(input);

  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);
  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "policy_error", reason: policyRes.reason };
  }

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, args.orgSlug, args.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      args.githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const hotfixRes = await c.query<{
      id: string;
      state: HotfixState;
      manifest_id: string | null;
    }>(
      `SELECT id, state, manifest_id
         FROM hotfixes
        WHERE org_id = $1 AND project_id = $2 AND incident_id = $3
        FOR UPDATE`,
      [orgId, projectId, args.incidentId],
    );
    const hotfix = hotfixRes.rows[0];
    if (!hotfix) {
      throw new Error("hotfix not found");
    }

    const manifestRes = await c.query<{
      id: string;
      kind: "release_train" | "emergency_hotfix";
      release_version: string;
      target_sha: string;
      canonical_json: string;
    }>(
      `SELECT id, kind, release_version, target_sha, canonical_json
         FROM release_manifests
        WHERE org_id = $1 AND project_id = $2 AND digest = $3`,
      [orgId, projectId, args.manifestDigest],
    );
    const manifestRow = manifestRes.rows[0];
    if (!manifestRow) {
      throw new Error("release manifest not found in project");
    }

    if (!verifyCanonicalManifest(manifestRow.canonical_json, args.manifestDigest)) {
      throw new Error("stored release manifest failed canonical digest verification");
    }
    const parsedManifest = parseReleaseManifest(JSON.parse(manifestRow.canonical_json));
    if (!parsedManifest.ok) {
      throw new Error("stored release manifest failed schema validation");
    }

    const reasons: string[] = [];
    if (hotfix.manifest_id !== null) {
      reasons.push("manifest_already_attached");
    }
    if (
      [
        "AWAITING_SEPARATE_OWNER_APPROVAL",
        "PRODUCTION_DEPLOY",
        "HEALTHCHECK",
        "INCIDENT_POSTMORTEM",
        "CANCELLED",
      ].includes(hotfix.state)
    ) {
      reasons.push("invalid_state_for_manifest_attach");
    }
    if (
      policyRes.policy.emergency_hotfix.approval_reuse_from_release_train !== false ||
      parsedManifest.manifest.kind !== "emergency_hotfix"
    ) {
      reasons.push("manifest_kind_not_hotfix");
    }
    if (parsedManifest.manifest.incident_id !== args.incidentId) {
      reasons.push("manifest_incident_mismatch");
    }
    if (!manifestMatchesEffectivePolicy(parsedManifest.manifest, policyRes.policy)) {
      reasons.push("policy_version_mismatch");
    }
    if (parsedManifest.manifest.rollback_plan.trim().length === 0) {
      reasons.push("rollback_plan_missing");
    }

    if (reasons.length > 0) {
      await audit(
        c,
        "release.hotfix_refused",
        orgId,
        "hotfix",
        hotfix.id,
        {
          action: "attach_manifest",
          project_slug: args.projectSlug,
          incident_id: args.incidentId,
          manifest_digest: args.manifestDigest,
          reasons,
        },
        args.githubUserId,
      );
      return { status: "refused", reasons };
    }

    const upd = await c.query(
      `UPDATE hotfixes
          SET manifest_id = $1,
              updated_at = now()
        WHERE id = $2
          AND org_id = $3
          AND project_id = $4
          AND manifest_id IS NULL`,
      [manifestRow.id, hotfix.id, orgId, projectId],
    );
    if (upd.rowCount !== 1) {
      throw new Error("hotfix manifest could not be attached");
    }

    await audit(
      c,
      "release.hotfix_manifest_attached",
      orgId,
      "hotfix",
      hotfix.id,
      {
        project_slug: args.projectSlug,
        incident_id: args.incidentId,
        manifest_id: manifestRow.id,
        manifest_digest: args.manifestDigest,
        release_version: manifestRow.release_version,
        target_sha: manifestRow.target_sha,
      },
      args.githubUserId,
    );

    return {
      status: "attached",
      id: hotfix.id,
      incidentId: args.incidentId,
      manifestId: manifestRow.id,
      manifestDigest: args.manifestDigest,
    };
  });
}

/**
 * Advance a hotfix one step forward (or to CANCELLED before PRODUCTION_DEPLOY),
 * recording an append-only `hotfix_events` row and audit event (P6-04).
 */
export async function advanceHotfix(
  pool: Pool,
  input: AdvanceHotfixInput,
): Promise<AdvanceHotfixResult> {
  if (!SLUG_RE.test(input.orgSlug) || !SLUG_RE.test(input.projectSlug)) {
    throw new CliUsageError("org and project slugs must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(input.incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }
  if (
    !(HOTFIX_STATES as readonly string[]).includes(input.toState) ||
    input.toState === "INCIDENT_CONFIRMED"
  ) {
    throw new CliUsageError("to_state must be a valid target hotfix state");
  }
  const githubUserId = parsePositiveGithubUserIdForCli(input.githubUserId);

  let rawEvidence: Record<string, unknown>;
  if (input.evidence !== undefined) {
    if (!isPlainJsonObject(input.evidence)) {
      throw new CliUsageError("evidence must be a JSON object");
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(input.evidence), "utf8");
    if (serializedBytes > HOTFIX_EVIDENCE_MAX_BYTES) {
      throw new CliUsageError(`evidence exceeds ${HOTFIX_EVIDENCE_MAX_BYTES} byte limit`);
    }
    rawEvidence = input.evidence;
  } else {
    const rawText = readSmallUtf8File(
      input.evidenceFile ?? "",
      HOTFIX_EVIDENCE_MAX_BYTES,
      "evidence file",
    );
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new CliUsageError("evidence file is not valid JSON");
    }
    if (!isPlainJsonObject(parsedJson)) {
      throw new CliUsageError("evidence JSON must be an object");
    }
    rawEvidence = parsedJson;
  }

  const policyFilePath =
    input.policyFilePath !== undefined
      ? input.policyFilePath
      : (process.env.APPROVAL_POLICY_FILE ?? null);
  const policyRes = loadReleasePolicy({ filePath: policyFilePath });
  if (!policyRes.ok) {
    return { status: "policy_error", reason: policyRes.reason };
  }

  return tx(pool, async (c) => {
    const { orgId, projectId } = await resolveOrgAndProject(c, input.orgSlug, input.projectSlug);

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
      githubUserId,
    ]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const hotfixRes = await c.query<{
      id: string;
      incident_id: string;
      severity: string;
      severity_justification: string;
      branch_name: string | null;
      state: HotfixState;
      manifest_id: string | null;
    }>(
      `SELECT id, incident_id, severity, severity_justification, branch_name, state, manifest_id
         FROM hotfixes
        WHERE org_id = $1 AND project_id = $2 AND incident_id = $3
        FOR UPDATE`,
      [orgId, projectId, input.incidentId],
    );
    const hotfix = hotfixRes.rows[0];
    if (!hotfix) {
      throw new Error("hotfix not found");
    }

    const eventsRes = await c.query<{
      to_state: HotfixState;
      evidence: Record<string, unknown>;
    }>(
      `SELECT to_state, evidence
         FROM hotfix_events
        WHERE org_id = $1 AND project_id = $2 AND hotfix_id = $3
        ORDER BY created_at ASC, id ASC`,
      [orgId, projectId, hotfix.id],
    );

    const priorContext: HotfixPriorContext = {
      severity: hotfix.severity,
      severityJustification: hotfix.severity_justification,
    };
    for (const ev of eventsRes.rows) {
      if (ev.to_state === "TARGETED_TESTS" && typeof ev.evidence.ci_run_id === "string") {
        priorContext.ciRunId = ev.evidence.ci_run_id;
      }
      if (
        ev.to_state === "SECURITY_QA_REVIEW" &&
        typeof ev.evidence.reviewer_github_user_id === "number"
      ) {
        priorContext.reviewerGithubUserId = ev.evidence.reviewer_github_user_id;
      }
    }

    let manifest: ReleaseManifestV1 | null = null;
    let manifestDigest: string | null = null;
    if (hotfix.manifest_id !== null) {
      const manifestRes = await c.query<{ digest: string; canonical_json: string }>(
        `SELECT digest, canonical_json
           FROM release_manifests
          WHERE id = $1 AND project_id = $2 AND org_id = $3`,
        [hotfix.manifest_id, projectId, orgId],
      );
      const manifestRow = manifestRes.rows[0];
      if (!manifestRow) {
        throw new Error("attached release manifest not found");
      }
      if (!verifyCanonicalManifest(manifestRow.canonical_json, manifestRow.digest)) {
        throw new Error("stored release manifest failed canonical digest verification");
      }
      const parsedManifest = parseReleaseManifest(JSON.parse(manifestRow.canonical_json));
      if (!parsedManifest.ok) {
        throw new Error("stored release manifest failed schema validation");
      }
      manifest = parsedManifest.manifest;
      manifestDigest = manifestRow.digest;
    }

    let receipts: ApprovalReceiptRow[] = [];
    if (input.toState === "PRODUCTION_DEPLOY" && manifest !== null) {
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
          WHERE org_id = $1 AND project_id = $2
          ORDER BY decided_at DESC, id DESC`,
        [orgId, projectId],
      );
      receipts = receiptsRes.rows.map((r) => ({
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
    }

    const now = await resolveDbNow(c, input.now);
    const plan = planHotfixTransition({
      policy: policyRes.policy,
      from: hotfix.state,
      to: input.toState,
      evidence: rawEvidence,
      incidentId: hotfix.incident_id,
      projectId,
      manifest,
      manifestDigest,
      receipts,
      now,
      priorContext,
    });

    if (!plan.ok) {
      await audit(
        c,
        "release.hotfix_refused",
        orgId,
        "hotfix",
        hotfix.id,
        {
          action: "advance",
          project_slug: input.projectSlug,
          incident_id: hotfix.incident_id,
          from_state: hotfix.state,
          to_state: input.toState,
          reasons: plan.reasons,
        },
        githubUserId,
      );
      return { status: "refused", reasons: plan.reasons };
    }

    const sanitizedEvidence = sanitizeHotfixEvidence(input.toState, rawEvidence);

    if (input.toState === "HOTFIX_BRANCH") {
      const upd = await c.query(
        `UPDATE hotfixes
            SET state = $1,
                branch_name = $2,
                updated_at = now()
          WHERE id = $3 AND org_id = $4 AND project_id = $5 AND state = $6`,
        [
          input.toState,
          String(sanitizedEvidence.branch_name),
          hotfix.id,
          orgId,
          projectId,
          hotfix.state,
        ],
      );
      if (upd.rowCount !== 1) throw new Error("hotfix could not be updated");
    } else {
      const upd = await c.query(
        `UPDATE hotfixes
            SET state = $1,
                updated_at = now()
          WHERE id = $2 AND org_id = $3 AND project_id = $4 AND state = $5`,
        [input.toState, hotfix.id, orgId, projectId, hotfix.state],
      );
      if (upd.rowCount !== 1) throw new Error("hotfix could not be updated");
    }

    await c.query(
      `INSERT INTO hotfix_events (
         org_id, project_id, hotfix_id, from_state, to_state, actor_github_user_id, evidence
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        orgId,
        projectId,
        hotfix.id,
        hotfix.state,
        input.toState,
        githubUserId,
        JSON.stringify(sanitizedEvidence),
      ],
    );

    await audit(
      c,
      "release.hotfix_advanced",
      orgId,
      "hotfix",
      hotfix.id,
      {
        project_slug: input.projectSlug,
        incident_id: hotfix.incident_id,
        from_state: hotfix.state,
        to_state: input.toState,
      },
      githubUserId,
    );

    return {
      status: "advanced",
      id: hotfix.id,
      incidentId: hotfix.incident_id,
      fromState: hotfix.state,
      toState: input.toState,
    };
  });
}

/**
 * Show a single hotfix and its append-only transition events within a project (P6-04).
 */
export async function showHotfix(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
  incidentId: string,
): Promise<ShowHotfixResult> {
  if (!SLUG_RE.test(orgSlug) || !SLUG_RE.test(projectSlug)) {
    throw new CliUsageError("org and project slugs must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!parseIncidentId(incidentId)) {
    throw new CliUsageError("incident_id must match ^INC-\\d{8}-\\d{3}$");
  }

  const { orgId, projectId } = await resolveOrgAndProject(pool, orgSlug, projectSlug);
  const r = await pool.query<{
    id: string;
    incident_id: string;
    severity: string;
    severity_justification: string;
    branch_name: string | null;
    state: HotfixState;
    manifest_id: string | null;
    manifest_digest: string | null;
    opened_by_github_user_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT h.id,
            h.incident_id,
            h.severity,
            h.severity_justification,
            h.branch_name,
            h.state,
            h.manifest_id,
            rm.digest AS manifest_digest,
            h.opened_by_github_user_id::text,
            h.created_at,
            h.updated_at
       FROM hotfixes h
       LEFT JOIN release_manifests rm
         ON rm.id = h.manifest_id AND rm.project_id = h.project_id AND rm.org_id = h.org_id
      WHERE h.org_id = $1 AND h.project_id = $2 AND h.incident_id = $3`,
    [orgId, projectId, incidentId],
  );
  const row = r.rows[0];
  if (!row) {
    throw new Error("hotfix not found");
  }

  const evRes = await pool.query<{
    id: string;
    from_state: HotfixState | null;
    to_state: HotfixState;
    actor_github_user_id: string;
    evidence: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT id, from_state, to_state, actor_github_user_id::text, evidence, created_at
       FROM hotfix_events
      WHERE org_id = $1 AND project_id = $2 AND hotfix_id = $3
      ORDER BY created_at ASC, id ASC`,
    [orgId, projectId, row.id],
  );

  return {
    id: row.id,
    incidentId: row.incident_id,
    severity: row.severity,
    severityJustification: row.severity_justification,
    branchName: row.branch_name,
    state: row.state,
    manifestId: row.manifest_id,
    manifestDigest: row.manifest_digest,
    openedByGithubUserId: Number(row.opened_by_github_user_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    events: evRes.rows.map((ev) => ({
      id: ev.id,
      fromState: ev.from_state,
      toState: ev.to_state,
      actorGithubUserId: Number(ev.actor_github_user_id),
      evidence: ev.evidence,
      createdAt: ev.created_at,
    })),
  };
}

/**
 * List hotfixes for a project, newest first (P6-04).
 */
export async function listHotfixes(
  pool: Pool,
  orgSlug: string,
  projectSlug: string,
): Promise<HotfixSummary[]> {
  if (!SLUG_RE.test(orgSlug) || !SLUG_RE.test(projectSlug)) {
    throw new CliUsageError("org and project slugs must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }

  const { orgId, projectId } = await resolveOrgAndProject(pool, orgSlug, projectSlug);
  const r = await pool.query<{
    id: string;
    incident_id: string;
    severity: string;
    severity_justification: string;
    branch_name: string | null;
    state: HotfixState;
    manifest_id: string | null;
    manifest_digest: string | null;
    opened_by_github_user_id: string;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT h.id,
            h.incident_id,
            h.severity,
            h.severity_justification,
            h.branch_name,
            h.state,
            h.manifest_id,
            rm.digest AS manifest_digest,
            h.opened_by_github_user_id::text,
            h.created_at,
            h.updated_at
       FROM hotfixes h
       LEFT JOIN release_manifests rm
         ON rm.id = h.manifest_id AND rm.project_id = h.project_id AND rm.org_id = h.org_id
      WHERE h.org_id = $1 AND h.project_id = $2
      ORDER BY h.created_at DESC, h.id DESC`,
    [orgId, projectId],
  );

  return r.rows.map((row) => ({
    id: row.id,
    incidentId: row.incident_id,
    severity: row.severity,
    severityJustification: row.severity_justification,
    branchName: row.branch_name,
    state: row.state,
    manifestId: row.manifest_id,
    manifestDigest: row.manifest_digest,
    openedByGithubUserId: Number(row.opened_by_github_user_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

const USD_DEC_RE = /^\d+(?:\.\d{1,6})?$/;
const MAX_ORG_BUDGET_USD_MICROS = 1_000_000_000_000n; // $1,000,000

export type BudgetProvider = (typeof PROVIDERS)[number];

export interface SetOrgBudgetInput {
  orgSlug: string;
  provider: BudgetProvider;
  monthlyBudgetUsdMicros: bigint;
  githubUserId: number;
  timezone?: string;
}

export interface OrgBudgetRecord {
  orgId: string;
  orgSlug: string;
  provider: BudgetProvider;
  monthlyBudgetUsdMicros: string;
  timezone: string;
  updatedAt: Date;
  updatedByGithubUserId: number | null;
}

export function parseUsdToMicros(rawUsd: string): bigint {
  const trimmed = rawUsd.trim();
  if (!USD_DEC_RE.test(trimmed)) {
    throw new CliUsageError("usd must be a non-negative number with at most 6 decimal places");
  }
  const [intPart, fracPart = ""] = trimmed.split(".");
  const micros = BigInt(intPart!) * 1_000_000n + BigInt(fracPart.padEnd(6, "0"));
  if (micros > MAX_ORG_BUDGET_USD_MICROS) {
    throw new CliUsageError("usd must be at most 1000000");
  }
  return micros;
}

export function validateSetOrgBudgetArgs(input: {
  orgSlug: string;
  provider: string;
  usd: string;
  githubUserId: string;
  timezone?: string;
}): SetOrgBudgetInput {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!(PROVIDERS as readonly string[]).includes(input.provider)) {
    throw new CliUsageError(`unknown provider '${input.provider}'; allowed: ${PROVIDERS.join(", ")}`);
  }
  const monthlyBudgetUsdMicros = parseUsdToMicros(input.usd);
  const githubUserId = parseGithubUserId(input.githubUserId);
  if (input.timezone !== undefined) {
    const tz = input.timezone.trim();
    if (!tz || tz.length > 64 || /[\r\n\0]/.test(tz)) {
      throw new CliUsageError("timezone must be a valid IANA timezone name (1-64 chars)");
    }
    return {
      orgSlug: input.orgSlug,
      provider: input.provider as BudgetProvider,
      monthlyBudgetUsdMicros,
      githubUserId,
      timezone: tz,
    };
  }
  return {
    orgSlug: input.orgSlug,
    provider: input.provider as BudgetProvider,
    monthlyBudgetUsdMicros,
    githubUserId,
  };
}

/**
 * Set or update an org's monthly budget for a provider (MO-05).
 * Requires an allowlisted GitHub user id and writes an audit event in the same transaction.
 */
export async function setOrgBudget(pool: Pool, input: SetOrgBudgetInput): Promise<OrgBudgetRecord> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!(PROVIDERS as readonly string[]).includes(input.provider)) {
    throw new CliUsageError(`unknown provider '${input.provider}'; allowed: ${PROVIDERS.join(", ")}`);
  }
  if (input.monthlyBudgetUsdMicros < 0n || input.monthlyBudgetUsdMicros > MAX_ORG_BUDGET_USD_MICROS) {
    throw new CliUsageError("monthlyBudgetUsdMicros must be between 0 and 1000000000000");
  }
  if (!Number.isSafeInteger(input.githubUserId) || input.githubUserId <= 0) {
    throw new CliUsageError("github user id must be a positive integer");
  }

  return tx(pool, async (c) => {
    const org = await c.query<{ id: string; timezone: string }>(
      "SELECT id, timezone FROM orgs WHERE slug = $1 AND archived_at IS NULL",
      [input.orgSlug],
    );
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;
    const orgDefaultTimezone = org.rows[0].timezone;

    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    if (input.timezone !== undefined) {
      const tzRes = await c.query("SELECT 1 FROM pg_timezone_names WHERE name = $1", [input.timezone]);
      if (tzRes.rowCount === 0) {
        throw new CliUsageError(`unknown timezone '${input.timezone}'`);
      }
    }

    const r = await c.query<{
      org_id: string;
      provider: BudgetProvider;
      monthly_budget_usd_micros: string;
      timezone: string;
      updated_at: Date;
      updated_by_github_user_id: string | null;
    }>(
      `INSERT INTO org_budgets (
         org_id, provider, monthly_budget_usd_micros, timezone, updated_at, updated_by_github_user_id
       ) VALUES (
         $1, $2, $3, COALESCE($4, $6), now(), $5
       )
       ON CONFLICT (org_id, provider) DO UPDATE SET
         monthly_budget_usd_micros = EXCLUDED.monthly_budget_usd_micros,
         timezone = COALESCE($4, org_budgets.timezone),
         updated_at = now(),
         updated_by_github_user_id = EXCLUDED.updated_by_github_user_id
       RETURNING org_id, provider, monthly_budget_usd_micros::text, timezone, updated_at, updated_by_github_user_id::text`,
      [orgId, input.provider, input.monthlyBudgetUsdMicros.toString(), input.timezone ?? null, input.githubUserId, orgDefaultTimezone],
    );
    const row = r.rows[0]!;
    await audit(
      c,
      "admin.org_budget_set",
      orgId,
      "org_budget",
      `${orgId}:${input.provider}`,
      {
        orgSlug: input.orgSlug,
        provider: input.provider,
        monthlyBudgetUsdMicros: row.monthly_budget_usd_micros,
        timezone: row.timezone,
      },
      input.githubUserId,
    );
    return {
      orgId: row.org_id,
      orgSlug: input.orgSlug,
      provider: row.provider,
      monthlyBudgetUsdMicros: row.monthly_budget_usd_micros,
      timezone: row.timezone,
      updatedAt: row.updated_at,
      updatedByGithubUserId: row.updated_by_github_user_id ? Number(row.updated_by_github_user_id) : null,
    };
  });
}

/**
 * List configured org provider budgets (optionally filtered by org_slug), recording an audit event (MO-05).
 */
export async function listOrgBudgets(pool: Pool, orgSlug?: string): Promise<OrgBudgetRecord[]> {
  if (orgSlug !== undefined && !SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  return tx(pool, async (c) => {
    let orgId: string | null = null;
    if (orgSlug !== undefined) {
      const org = await c.query<{ id: string }>(
        "SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL",
        [orgSlug],
      );
      if (!org.rows[0]) {
        throw new Error("org not found");
      }
      orgId = org.rows[0].id;
    }

    const r = await c.query<{
      org_id: string;
      org_slug: string;
      provider: BudgetProvider;
      monthly_budget_usd_micros: string;
      timezone: string;
      updated_at: Date;
      updated_by_github_user_id: string | null;
    }>(
      `SELECT ob.org_id,
              o.slug AS org_slug,
              ob.provider,
              ob.monthly_budget_usd_micros::text,
              ob.timezone,
              ob.updated_at,
              ob.updated_by_github_user_id::text
         FROM org_budgets ob
         JOIN orgs o ON o.id = ob.org_id
        WHERE o.archived_at IS NULL
          AND ($1::uuid IS NULL OR ob.org_id = $1)
        ORDER BY o.slug ASC, ob.provider ASC`,
      [orgId],
    );

    await audit(c, "admin.org_budget_listed", orgId, orgId ? "org" : "instance", orgId ?? "all", {
      ...(orgSlug ? { orgSlug } : {}),
      count: String(r.rows.length),
    });

    return r.rows.map((row) => ({
      orgId: row.org_id,
      orgSlug: row.org_slug,
      provider: row.provider,
      monthlyBudgetUsdMicros: row.monthly_budget_usd_micros,
      timezone: row.timezone,
      updatedAt: row.updated_at,
      updatedByGithubUserId: row.updated_by_github_user_id ? Number(row.updated_by_github_user_id) : null,
    }));
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUNNER_LABEL_RE = /^[A-Za-z0-9._:-]{1,100}$/;

export interface CreateRunnerCredentialInput {
  orgSlug: string;
  label: string;
  expiresDays: number;
  githubUserId: number;
  maxConcurrency?: number;
}

export interface CreateRunnerCredentialResult {
  id: string;
  orgId: string;
  orgSlug: string;
  label: string;
  token: string;
  tokenSha256Prefix: string;
  maxConcurrency: number;
  expiresAt: Date;
  createdAt: Date;
}

export interface RevokeRunnerCredentialResult {
  revoked: boolean;
  id: string;
  orgId: string;
  label: string;
  revokedAt: Date | null;
}

export interface RunnerCredentialSummary {
  id: string;
  label: string;
  tokenSha256Prefix: string;
  maxConcurrency: number;
  createdByGithubUserId: number;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

/**
 * Create a per-org runner credential (MO-04, ADR-009 §2.2).
 * Generates a 32-byte random bearer token, stores only its SHA-256 hex digest, and returns the plaintext token once.
 */
export async function createRunnerCredential(
  pool: Pool,
  input: CreateRunnerCredentialInput,
): Promise<CreateRunnerCredentialResult> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!RUNNER_LABEL_RE.test(input.label)) {
    throw new CliUsageError("label must be 1-100 characters of [A-Za-z0-9._:-]");
  }
  if (!Number.isInteger(input.expiresDays) || input.expiresDays < 1 || input.expiresDays > 90) {
    throw new CliUsageError("expires_days must be an integer between 1 and 90");
  }
  const maxConcurrency = input.maxConcurrency ?? 1;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 2) {
    throw new CliUsageError("max-concurrency must be 1 or 2");
  }
  if (!Number.isSafeInteger(input.githubUserId) || input.githubUserId <= 0) {
    throw new CliUsageError("github_user_id must be a positive integer");
  }

  const token = `rnr_${randomBytes(32).toString("base64url")}`;
  const tokenSha256 = sha256Hex(token);
  const tokenSha256Prefix = tokenSha256.slice(0, 8);

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }
    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [
      input.orgSlug,
    ]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;

    const inserted = await c.query<{ id: string; created_at: Date; expires_at: Date }>(
      `INSERT INTO runner_credentials (org_id, label, token_sha256, max_concurrency, created_by_github_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
       RETURNING id, created_at, expires_at`,
      [orgId, input.label, tokenSha256, maxConcurrency, input.githubUserId, input.expiresDays],
    );
    const row = inserted.rows[0]!;

    await audit(
      c,
      "admin.runner_credential_created",
      orgId,
      "runner_credential",
      row.id,
      {
        label: input.label,
        maxConcurrency,
        expiresDays: input.expiresDays,
        tokenSha256Prefix,
      },
      input.githubUserId,
    );

    return {
      id: row.id,
      orgId,
      orgSlug: input.orgSlug,
      label: input.label,
      token,
      tokenSha256Prefix,
      maxConcurrency,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  });
}

/**
 * Revoke a runner credential immediately (MO-04, ADR-009 §2.2).
 */
export async function revokeRunnerCredential(
  pool: Pool,
  input: { credentialId: string; githubUserId: number },
): Promise<RevokeRunnerCredentialResult> {
  if (!UUID_RE.test(input.credentialId)) {
    throw new CliUsageError("credential_id must be a valid UUID");
  }
  if (!Number.isSafeInteger(input.githubUserId) || input.githubUserId <= 0) {
    throw new CliUsageError("github_user_id must be a positive integer");
  }

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const updated = await c.query<{ id: string; org_id: string; label: string; revoked_at: Date }>(
      `UPDATE runner_credentials
          SET revoked_at = now()
        WHERE id = $1 AND revoked_at IS NULL
        RETURNING id, org_id, label, revoked_at`,
      [input.credentialId],
    );
    if (updated.rows[0]) {
      const row = updated.rows[0];
      await audit(
        c,
        "admin.runner_credential_revoked",
        row.org_id,
        "runner_credential",
        row.id,
        { label: row.label },
        input.githubUserId,
      );
      return {
        revoked: true,
        id: row.id,
        orgId: row.org_id,
        label: row.label,
        revokedAt: row.revoked_at,
      };
    }

    const existing = await c.query<{ id: string; org_id: string; label: string; revoked_at: Date | null }>(
      "SELECT id, org_id, label, revoked_at FROM runner_credentials WHERE id = $1",
      [input.credentialId],
    );
    if (!existing.rows[0]) {
      throw new Error("runner credential not found");
    }
    const row = existing.rows[0];
    return {
      revoked: false,
      id: row.id,
      orgId: row.org_id,
      label: row.label,
      revokedAt: row.revoked_at,
    };
  });
}

/**
 * List runner credentials for an org without exposing tokens or full SHA-256 hashes (MO-04).
 */
export async function listRunnerCredentials(pool: Pool, orgSlug: string): Promise<RunnerCredentialSummary[]> {
  if (!SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  const org = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [orgSlug]);
  if (!org.rows[0]) {
    throw new Error("org not found");
  }
  const r = await pool.query<{
    id: string;
    label: string;
    token_sha256_prefix: string;
    max_concurrency: number;
    created_by_github_user_id: string;
    created_at: Date;
    expires_at: Date;
    revoked_at: Date | null;
  }>(
    `SELECT id,
            label,
            left(token_sha256, 8) AS token_sha256_prefix,
            max_concurrency,
            created_by_github_user_id::text,
            created_at,
            expires_at,
            revoked_at
       FROM runner_credentials
      WHERE org_id = $1
      ORDER BY created_at DESC, id DESC`,
    [org.rows[0].id],
  );
  return r.rows.map((row) => ({
    id: row.id,
    label: row.label,
    tokenSha256Prefix: row.token_sha256_prefix,
    maxConcurrency: row.max_concurrency,
    createdByGithubUserId: Number(row.created_by_github_user_id),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  }));
}

export interface AddOrgGithubInstallationInput {
  orgSlug: string;
  installationId: number;
  accountLogin: string;
  accountId?: number | null;
  githubUserId: number;
}

export interface OrgGithubInstallationRecord {
  id: string;
  orgId: string;
  orgSlug: string;
  installationId: number;
  accountLogin: string;
  accountId: number | null;
  createdByGithubUserId: number;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface RevokeOrgGithubInstallationResult {
  revoked: boolean;
  id: string;
  orgId: string;
  installationId: number;
  accountLogin: string;
  revokedAt: Date | null;
}

const ACCOUNT_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?$/;

function assertPositiveSafeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new CliUsageError(`${label} must be a positive integer`);
  }
}

/**
 * Bind a GitHub App installation to an org (MO-07, ADR-011 §2.1).
 * Fails if the actor is not on user_allowlist or if the installation belongs to another org.
 */
export async function addOrgGithubInstallation(
  pool: Pool,
  input: AddOrgGithubInstallationInput,
): Promise<OrgGithubInstallationRecord> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  assertPositiveSafeInt(input.installationId, "installation_id");
  const accountLogin = input.accountLogin.trim();
  if (!ACCOUNT_LOGIN_RE.test(accountLogin)) {
    throw new CliUsageError("account_login must be a valid GitHub login");
  }
  if (input.accountId !== undefined && input.accountId !== null) {
    assertPositiveSafeInt(input.accountId, "account_id");
  }
  assertPositiveSafeInt(input.githubUserId, "github_user_id");

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [
      input.orgSlug,
    ]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;

    const existing = await c.query<{
      id: string;
      org_id: string;
      revoked_at: Date | null;
    }>(
      "SELECT id, org_id, revoked_at FROM org_github_installations WHERE installation_id = $1 FOR UPDATE",
      [input.installationId],
    );
    if (existing.rows[0]) {
      const ex = existing.rows[0];
      if (ex.org_id !== orgId) {
        throw new Error(`installation ${input.installationId} is already assigned to another org`);
      }
      if (ex.revoked_at === null) {
        throw new Error(`installation ${input.installationId} is already active for org ${input.orgSlug}`);
      }
      const reactivated = await c.query<{
        id: string;
        account_id: string | null;
        created_at: Date;
        revoked_at: Date | null;
      }>(
        `UPDATE org_github_installations
            SET revoked_at = NULL,
                account_login = $2,
                account_id = COALESCE($3, account_id),
                created_by_github_user_id = $4
          WHERE id = $1
          RETURNING id, account_id::text, created_at, revoked_at`,
        [ex.id, accountLogin, input.accountId ?? null, input.githubUserId],
      );
      const row = reactivated.rows[0]!;
      await audit(
        c,
        "admin.github_installation_added",
        orgId,
        "org_github_installation",
        row.id,
        {
          installationId: String(input.installationId),
          accountLogin,
          reactivated: true,
        },
        input.githubUserId,
      );
      return {
        id: row.id,
        orgId,
        orgSlug: input.orgSlug,
        installationId: input.installationId,
        accountLogin,
        accountId: row.account_id !== null ? Number(row.account_id) : null,
        createdByGithubUserId: input.githubUserId,
        createdAt: row.created_at,
        revokedAt: row.revoked_at,
      };
    }

    const inserted = await c.query<{
      id: string;
      account_id: string | null;
      created_at: Date;
      revoked_at: Date | null;
    }>(
      `INSERT INTO org_github_installations (
         org_id, installation_id, account_login, account_id, created_by_github_user_id
       )
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, account_id::text, created_at, revoked_at`,
      [orgId, input.installationId, accountLogin, input.accountId ?? null, input.githubUserId],
    );
    const row = inserted.rows[0]!;

    await audit(
      c,
      "admin.github_installation_added",
      orgId,
      "org_github_installation",
      row.id,
      {
        installationId: String(input.installationId),
        accountLogin,
      },
      input.githubUserId,
    );

    return {
      id: row.id,
      orgId,
      orgSlug: input.orgSlug,
      installationId: input.installationId,
      accountLogin,
      accountId: row.account_id !== null ? Number(row.account_id) : null,
      createdByGithubUserId: input.githubUserId,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    };
  });
}

/**
 * Revoke a GitHub App installation binding (MO-07, ADR-011 §2.1).
 */
export async function revokeOrgGithubInstallation(
  pool: Pool,
  input: { installationId: number; githubUserId: number },
): Promise<RevokeOrgGithubInstallationResult> {
  assertPositiveSafeInt(input.installationId, "installation_id");
  assertPositiveSafeInt(input.githubUserId, "github_user_id");

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const updated = await c.query<{
      id: string;
      org_id: string;
      account_login: string;
      revoked_at: Date;
    }>(
      `UPDATE org_github_installations
          SET revoked_at = now()
        WHERE installation_id = $1 AND revoked_at IS NULL
        RETURNING id, org_id, account_login, revoked_at`,
      [input.installationId],
    );
    if (updated.rows[0]) {
      const row = updated.rows[0];
      await audit(
        c,
        "admin.github_installation_revoked",
        row.org_id,
        "org_github_installation",
        row.id,
        {
          installationId: String(input.installationId),
          accountLogin: row.account_login,
        },
        input.githubUserId,
      );
      return {
        revoked: true,
        id: row.id,
        orgId: row.org_id,
        installationId: input.installationId,
        accountLogin: row.account_login,
        revokedAt: row.revoked_at,
      };
    }

    const existing = await c.query<{
      id: string;
      org_id: string;
      account_login: string;
      revoked_at: Date | null;
    }>(
      "SELECT id, org_id, account_login, revoked_at FROM org_github_installations WHERE installation_id = $1",
      [input.installationId],
    );
    if (!existing.rows[0]) {
      throw new Error(`github installation ${input.installationId} not found`);
    }
    const row = existing.rows[0];
    return {
      revoked: false,
      id: row.id,
      orgId: row.org_id,
      installationId: input.installationId,
      accountLogin: row.account_login,
      revokedAt: row.revoked_at,
    };
  });
}

/**
 * List GitHub App installations bound to an org (MO-07).
 */
export async function listOrgGithubInstallations(
  pool: Pool,
  orgSlug: string,
): Promise<OrgGithubInstallationRecord[]> {
  if (!SLUG_RE.test(orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  return tx(pool, async (c) => {
    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [orgSlug]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;
    const r = await c.query<{
      id: string;
      installation_id: string;
      account_login: string;
      account_id: string | null;
      created_by_github_user_id: string;
      created_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT id,
              installation_id::text,
              account_login,
              account_id::text,
              created_by_github_user_id::text,
              created_at,
              revoked_at
         FROM org_github_installations
        WHERE org_id = $1
        ORDER BY created_at DESC, id DESC`,
      [orgId],
    );
    await audit(c, "admin.github_installations_listed", orgId, "org", orgId, {
      orgSlug,
      count: String(r.rows.length),
    });
    return r.rows.map((row) => ({
      id: row.id,
      orgId,
      orgSlug,
      installationId: Number(row.installation_id),
      accountLogin: row.account_login,
      accountId: row.account_id !== null ? Number(row.account_id) : null,
      createdByGithubUserId: Number(row.created_by_github_user_id),
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    }));
  });
}

export interface SetProviderAccountSecretRefInput {
  orgSlug: string;
  accountSlug: string;
  secretRef: string;
  githubUserId: number;
}

export interface ClearProviderAccountSecretRefInput {
  orgSlug: string;
  accountSlug: string;
  githubUserId: number;
}

export interface ProviderAccountSecretRefResult {
  accountId: string;
  orgId: string;
  orgSlug: string;
  accountSlug: string;
  provider: string;
  status: SecretRefStatus;
}

/**
 * Set a provider account's `secret_ref` (Platform Operator only, MO-06b, ADR-010 §2.2).
 * Validates against SecretRefSchema and enforces Anthropic's stricter ADR-007/010 allowlist when provider='anthropic'.
 * Audits `provider.secret_ref_set` with metadata `{ account_id, provider, status }` (never the ref).
 */
export async function setProviderAccountSecretRef(
  pool: Pool,
  input: SetProviderAccountSecretRefInput,
): Promise<ProviderAccountSecretRefResult> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.accountSlug)) {
    throw new CliUsageError("account slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  assertPositiveSafeInt(input.githubUserId, "github_user_id");

  if (/^db:/i.test(input.secretRef)) {
    throw new CliUsageError(
      "db: secret_ref is managed by the encrypted secret store and cannot be set via provider secret-ref set",
    );
  }

  const refCheck = SecretRefSchema.safeParse(input.secretRef);
  if (!refCheck.success) {
    const isSecretLike = refCheck.error.issues.some(
      (i) => (i as { params?: { problem?: string } }).params?.problem === "secret_like",
    );
    throw new CliUsageError(
      isSecretLike
        ? "secret_ref looks like a secret value; enter a reference (env:AIDEV_SECRET_... or file:/run/secrets/...)"
        : "secret_ref must be env:AIDEV_SECRET_<NAME> or file:/run/secrets/<name>",
    );
  }

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [
      input.orgSlug,
    ]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;

    const acctRes = await c.query<{ id: string; provider: string; archived_at: Date | null }>(
      "SELECT id, provider, archived_at FROM provider_accounts WHERE org_id = $1 AND slug = $2 FOR UPDATE",
      [orgId, input.accountSlug],
    );
    const acct = acctRes.rows[0];
    if (!acct) {
      throw new Error("provider account not found in org");
    }
    if (acct.archived_at !== null) {
      throw new Error("provider account is archived");
    }

    if (acct.provider === "anthropic" && !isAnthropicSecretRefAllowed(input.secretRef)) {
      throw new Error(
        "anthropic provider account requires env:AIDEV_SECRET_ANTHROPIC_<NAME> or file:/run/secrets/anthropic-<name>",
      );
    }

    try {
      await c.query(
        `UPDATE provider_accounts
            SET secret_ref = $3,
                updated_at = now()
          WHERE id = $1 AND org_id = $2`,
        [acct.id, orgId, input.secretRef],
      );
    } catch (err) {
      if (typeof err === "object" && err !== null && (err as { code?: string }).code === "23505") {
        throw new Error("secret_ref is already assigned to another provider account", { cause: err });
      }
      throw err;
    }

    await c.query(
      `INSERT INTO audit_events (org_id, actor_github_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        orgId,
        input.githubUserId,
        "provider.secret_ref_set",
        "provider_account",
        acct.id,
        JSON.stringify({
          account_id: acct.id,
          provider: acct.provider,
          status: "configured",
        }),
      ],
    );

    return {
      accountId: acct.id,
      orgId,
      orgSlug: input.orgSlug,
      accountSlug: input.accountSlug,
      provider: acct.provider,
      status: "configured",
    };
  });
}

/**
 * Clear a provider account's `secret_ref` back to NULL (Platform Operator only, MO-06b, ADR-010 §2.2).
 * Audits `provider.secret_ref_cleared` with metadata `{ account_id, provider, status }`.
 */
export async function clearProviderAccountSecretRef(
  pool: Pool,
  input: ClearProviderAccountSecretRefInput,
): Promise<ProviderAccountSecretRefResult> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.accountSlug)) {
    throw new CliUsageError("account slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  assertPositiveSafeInt(input.githubUserId, "github_user_id");

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }

    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [
      input.orgSlug,
    ]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;

    const acctRes = await c.query<{ id: string; provider: string; archived_at: Date | null }>(
      "SELECT id, provider, archived_at FROM provider_accounts WHERE org_id = $1 AND slug = $2 FOR UPDATE",
      [orgId, input.accountSlug],
    );
    const acct = acctRes.rows[0];
    if (!acct) {
      throw new Error("provider account not found in org");
    }
    if (acct.archived_at !== null) {
      throw new Error("provider account is archived");
    }

    await c.query(
      `UPDATE provider_accounts
          SET secret_ref = NULL,
              updated_at = now()
        WHERE id = $1 AND org_id = $2`,
      [acct.id, orgId],
    );

    await c.query(
      `INSERT INTO audit_events (org_id, actor_github_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        orgId,
        input.githubUserId,
        "provider.secret_ref_cleared",
        "provider_account",
        acct.id,
        JSON.stringify({
          account_id: acct.id,
          provider: acct.provider,
          status: "missing",
        }),
      ],
    );

    return {
      accountId: acct.id,
      orgId,
      orgSlug: input.orgSlug,
      accountSlug: input.accountSlug,
      provider: acct.provider,
      status: "missing",
    };
  });
}

export const DEFAULT_SECRET_REWRAP_BATCH_SIZE = 100;
export const MAX_SECRET_REWRAP_BATCH_SIZE = 10_000;
const MAX_SECRET_REWRAP_BATCHES = 1000;
const PROVIDER_SECRET_REWRAP_USAGE =
  "usage: admin-cli.js provider secret rewrap --to-kek <N> <actor_github_user_id> [--batch <n>] [--dry-run]";

export interface ParseProviderSecretRewrapArgsResult {
  toKekVersion: number;
  actorGithubUserId: number;
  batchSize: number;
  dryRun: boolean;
}

export interface RewrapProviderSecretsInput {
  toKekVersion: number;
  actorGithubUserId: number;
  batchSize?: number;
  dryRun?: boolean;
}

export interface RewrapProviderSecretsDeps {
  kekStore?: KekStore;
  kekConfig?: KekStoreConfig;
  env?: NodeJS.ProcessEnv;
  kekFs?: KekLoaderFs;
  platform?: NodeJS.Platform;
}

export interface RewrapProviderSecretsResult {
  dryRun: boolean;
  toVersion: number;
  rewrappedCount: number;
  batches: number;
  countsByVersion: Record<number, number>;
  remainingByVersion: Record<number, number>;
  remainingCount: number;
}

export function parseProviderSecretRewrapArgs(
  args: readonly string[],
): ParseProviderSecretRewrapArgsResult {
  const positional: string[] = [];
  let toKekRaw: string | undefined;
  let batchRaw: string | undefined;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    const tok = args[i]!;
    if (tok === "--to-kek") {
      const next = args[i + 1];
      if (next === undefined || toKekRaw !== undefined) {
        throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
      }
      toKekRaw = next;
      i += 1;
    } else if (tok.startsWith("--to-kek=")) {
      if (toKekRaw !== undefined) {
        throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
      }
      toKekRaw = tok.slice("--to-kek=".length);
    } else if (tok === "--batch") {
      const next = args[i + 1];
      if (next === undefined || batchRaw !== undefined) {
        throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
      }
      batchRaw = next;
      i += 1;
    } else if (tok.startsWith("--batch=")) {
      if (batchRaw !== undefined) {
        throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
      }
      batchRaw = tok.slice("--batch=".length);
    } else if (tok === "--dry-run") {
      if (dryRun) {
        throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
      }
      dryRun = true;
    } else if (tok.startsWith("-")) {
      throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
    } else {
      positional.push(tok);
    }
  }

  if (toKekRaw === undefined || positional.length !== 1) {
    throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
  }
  if (!/^[1-9]\d{0,9}$/.test(toKekRaw)) {
    throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
  }
  const toKekVersion = Number(toKekRaw);
  if (!Number.isSafeInteger(toKekVersion) || toKekVersion <= 0) {
    throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
  }

  let batchSize = DEFAULT_SECRET_REWRAP_BATCH_SIZE;
  if (batchRaw !== undefined) {
    if (!/^[1-9]\d{0,4}$/.test(batchRaw)) {
      throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
    }
    batchSize = Number(batchRaw);
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_SECRET_REWRAP_BATCH_SIZE) {
      throw new CliUsageError(PROVIDER_SECRET_REWRAP_USAGE);
    }
  }

  const actorGithubUserId = parseGithubUserId(positional[0]);
  return { toKekVersion, actorGithubUserId, batchSize, dryRun };
}

export function formatKekVersionCounts(counts: Record<number, number>): string {
  const entries = Object.entries(counts).sort((a, b) => Number(a[0]) - Number(b[0]));
  if (entries.length === 0) return "none";
  return entries.map(([v, n]) => `v${v}:${n}`).join(",");
}

async function queryProviderSecretVersionCounts(
  pool: Pool,
  toKekVersion: number,
): Promise<{
  countsByVersion: Record<number, number>;
  remainingByVersion: Record<number, number>;
  remainingCount: number;
}> {
  const res = await pool.query<{ kek_version: number; n: string }>(
    "SELECT kek_version, count(*)::text AS n FROM provider_secrets GROUP BY kek_version ORDER BY kek_version",
  );
  const countsByVersion: Record<number, number> = {};
  const remainingByVersion: Record<number, number> = {};
  let remainingCount = 0;
  for (const row of res.rows) {
    const count = Number(row.n);
    countsByVersion[row.kek_version] = count;
    if (row.kek_version !== toKekVersion) {
      remainingByVersion[row.kek_version] = count;
      remainingCount += count;
    }
  }
  return { countsByVersion, remainingByVersion, remainingCount };
}

/**
 * Re-wrap all `provider_secrets` rows whose `kek_version <> toKekVersion` onto KEK `toKekVersion` (SEC-4, ADR-015 §2.5).
 * Validates actor allowlist, target KEK, and all old KEKs present in DB before writing anything.
 * Processes rows in bounded transactions (`SELECT ... FOR UPDATE`), writing one `provider.secret_rewrapped` audit per batch.
 */
export async function rewrapProviderSecrets(
  pool: Pool,
  input: RewrapProviderSecretsInput,
  deps?: RewrapProviderSecretsDeps,
): Promise<RewrapProviderSecretsResult> {
  assertPositiveSafeInt(input.toKekVersion, "to_kek_version");
  assertPositiveSafeInt(input.actorGithubUserId, "actor_github_user_id");
  const batchSize = input.batchSize ?? DEFAULT_SECRET_REWRAP_BATCH_SIZE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_SECRET_REWRAP_BATCH_SIZE) {
    throw new CliUsageError(`batch size must be an integer between 1 and ${MAX_SECRET_REWRAP_BATCH_SIZE}`);
  }
  const dryRun = input.dryRun ?? false;

  const allowed = await pool.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [
    input.actorGithubUserId,
  ]);
  if (allowed.rowCount === 0) {
    throw new Error("user is not on the sign-in allowlist; add them first");
  }

  if (dryRun) {
    const summary = await queryProviderSecretVersionCounts(pool, input.toKekVersion);
    return {
      dryRun: true,
      toVersion: input.toKekVersion,
      rewrappedCount: 0,
      batches: 0,
      ...summary,
    };
  }

  const env = deps?.env ?? process.env;
  const parsedConfig = deps?.kekConfig ?? kekConfigFromEnv(env);
  const ownsStore = deps?.kekStore === undefined;
  const kekStore =
    deps?.kekStore ??
    loadKekStore(
      {
        dir: parsedConfig.dir,
        currentVersion: parsedConfig.currentVersion ?? input.toKekVersion,
      },
      { fs: deps?.kekFs, platform: deps?.platform },
    );

  try {
    const targetKek = kekStore.getKey(input.toKekVersion);
    if (!targetKek) {
      throw new Error(`target KEK version ${input.toKekVersion} is not available in PROVIDER_SECRET_KEK_DIR`);
    }

    const existingVersionsRes = await pool.query<{ kek_version: number }>(
      "SELECT DISTINCT kek_version FROM provider_secrets WHERE kek_version <> $1 ORDER BY kek_version",
      [input.toKekVersion],
    );
    const missingVersions: number[] = [];
    for (const row of existingVersionsRes.rows) {
      if (!kekStore.getKey(row.kek_version)) {
        missingVersions.push(row.kek_version);
      }
    }
    if (missingVersions.length > 0) {
      throw new Error(`missing KEK file(s) for existing kek_version(s): ${missingVersions.join(", ")}`);
    }

    let rewrappedCount = 0;
    let batches = 0;

    for (let i = 0; i < MAX_SECRET_REWRAP_BATCHES; i++) {
      const batchResult = await tx(pool, async (c) => {
        const rowsRes = await c.query<{
          id: string;
          org_id: string;
          provider_account_id: string;
          ciphertext: Buffer;
          nonce: Buffer;
          auth_tag: Buffer;
          wrapped_dek: Buffer;
          kek_version: number;
        }>(
          `SELECT id, org_id, provider_account_id, ciphertext, nonce, auth_tag, wrapped_dek, kek_version
             FROM provider_secrets
            WHERE kek_version <> $1
            ORDER BY created_at, id
            LIMIT $2
            FOR UPDATE`,
          [input.toKekVersion, batchSize],
        );

        if (rowsRes.rows.length === 0) {
          return { count: 0 };
        }

        const fromVersionsSet = new Set<number>();
        for (const row of rowsRes.rows) {
          const oldKek = kekStore.getKey(row.kek_version);
          if (!oldKek) {
            throw new Error(`missing KEK file for kek_version ${row.kek_version}`);
          }
          const rewrapped = rewrapProviderSecret(
            {
              orgId: row.org_id,
              providerAccountId: row.provider_account_id,
              kekVersion: row.kek_version,
              ciphertext: row.ciphertext,
              nonce: row.nonce,
              authTag: row.auth_tag,
              wrappedDek: row.wrapped_dek,
            },
            oldKek,
            input.toKekVersion,
            targetKek,
          );
          await c.query(
            `UPDATE provider_secrets
                SET ciphertext = $2,
                    nonce = $3,
                    auth_tag = $4,
                    wrapped_dek = $5,
                    kek_version = $6,
                    rotated_at = now()
              WHERE id = $1`,
            [
              row.id,
              rewrapped.ciphertext,
              rewrapped.nonce,
              rewrapped.authTag,
              rewrapped.wrappedDek,
              rewrapped.kekVersion,
            ],
          );
          fromVersionsSet.add(row.kek_version);
        }

        const fromVersions = Array.from(fromVersionsSet).sort((a, b) => a - b);
        await audit(
          c,
          "provider.secret_rewrapped",
          null,
          "provider_secrets",
          `kek_v${input.toKekVersion}`,
          {
            from_versions: fromVersions,
            to_version: input.toKekVersion,
            count: rowsRes.rows.length,
          },
          input.actorGithubUserId,
        );

        return { count: rowsRes.rows.length };
      });

      if (batchResult.count === 0) break;
      rewrappedCount += batchResult.count;
      batches += 1;
      if (batchResult.count < batchSize) break;
      if (batches >= MAX_SECRET_REWRAP_BATCHES) {
        throw new Error(`rewrap exceeded maximum batch limit (${MAX_SECRET_REWRAP_BATCHES})`);
      }
    }

    const summary = await queryProviderSecretVersionCounts(pool, input.toKekVersion);
    return {
      dryRun: false,
      toVersion: input.toKekVersion,
      rewrappedCount,
      batches,
      ...summary,
    };
  } finally {
    if (ownsStore) {
      kekStore.destroy();
    }
  }
}

export const PROVIDER_USAGE_MODES = ["api", "assisted"] as const;
export type ProviderUsageMode = (typeof PROVIDER_USAGE_MODES)[number];

export interface SetProviderAccountUsageModeInput {
  orgSlug: string;
  accountSlug: string;
  usageMode: string;
  githubUserId: number;
}

export interface ProviderAccountUsageModeResult {
  accountId: string;
  orgId: string;
  orgSlug: string;
  accountSlug: string;
  provider: string;
  usageMode: ProviderUsageMode;
  previousUsageMode: ProviderUsageMode;
}

/**
 * Set a provider account's `usage_mode` (Platform Operator only, GEM-2, ADR-016 §3.2).
 * `api` lets the platform call the provider with the account's key; `assisted` stops every automated run for it.
 * Audits `provider.usage_mode_set` with metadata `{ account_id, provider, from, to }`.
 */
export async function setProviderAccountUsageMode(
  pool: Pool,
  input: SetProviderAccountUsageModeInput,
): Promise<ProviderAccountUsageModeResult> {
  if (!SLUG_RE.test(input.orgSlug)) {
    throw new CliUsageError("org slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!SLUG_RE.test(input.accountSlug)) {
    throw new CliUsageError("account slug must match ^[a-z0-9][a-z0-9-]{1,62}$");
  }
  if (!(PROVIDER_USAGE_MODES as readonly string[]).includes(input.usageMode)) {
    throw new CliUsageError(`usage mode must be one of: ${PROVIDER_USAGE_MODES.join(", ")}`);
  }
  const usageMode = input.usageMode as ProviderUsageMode;
  assertPositiveSafeInt(input.githubUserId, "github_user_id");

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.githubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("user is not on the sign-in allowlist; add them first");
    }
    const org = await c.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL", [
      input.orgSlug,
    ]);
    if (!org.rows[0]) {
      throw new Error("org not found");
    }
    const orgId = org.rows[0].id;
    const acctRes = await c.query<{ id: string; provider: string; archived_at: Date | null; usage_mode: ProviderUsageMode }>(
      "SELECT id, provider, archived_at, usage_mode FROM provider_accounts WHERE org_id = $1 AND slug = $2 FOR UPDATE",
      [orgId, input.accountSlug],
    );
    const acct = acctRes.rows[0];
    if (!acct) {
      throw new Error("provider account not found in org");
    }
    if (acct.archived_at !== null) {
      throw new Error("provider account is archived");
    }
    await c.query(
      `UPDATE provider_accounts SET usage_mode = $3, updated_at = now() WHERE id = $1 AND org_id = $2`,
      [acct.id, orgId, usageMode],
    );
    await c.query(
      `INSERT INTO audit_events (org_id, actor_github_user_id, action, target_type, target_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        orgId,
        input.githubUserId,
        "provider.usage_mode_set",
        "provider_account",
        acct.id,
        JSON.stringify({ account_id: acct.id, provider: acct.provider, from: acct.usage_mode, to: usageMode }),
      ],
    );
    return {
      accountId: acct.id,
      orgId,
      orgSlug: input.orgSlug,
      accountSlug: input.accountSlug,
      provider: acct.provider,
      usageMode,
      previousUsageMode: acct.usage_mode,
    };
  });
}

const PASSKEY_CREDENTIAL_ID_RE = /^[A-Za-z0-9_-]{16,1024}$/;

export interface UserPasskeySummary {
  id: string;
  label: string | null;
  transports: string[];
  signCount: number;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

export interface RevokeUserPasskeyInput {
  githubUserId: number;
  target: string;
  actorGithubUserId: number;
}

export interface RevokeUserPasskeyResult {
  githubUserId: number;
  revokedCount: number;
  revokedIds: string[];
}

/**
 * List WebAuthn passkeys registered for a user (Platform Operator CLI, SEC-2).
 * Never returns public_key.
 */
export async function listUserPasskeys(pool: Pool, githubUserId: number): Promise<UserPasskeySummary[]> {
  assertPositiveSafeInt(githubUserId, "github_user_id");
  const user = await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = $1", [githubUserId]);
  if (!user.rows[0]) {
    throw new Error("user not found");
  }
  const r = await pool.query<{
    id: string;
    label: string | null;
    transports: string[];
    sign_count: string;
    created_at: Date;
    last_used_at: Date | null;
    revoked_at: Date | null;
  }>(
    `SELECT id, label, transports, sign_count::text, created_at, last_used_at, revoked_at
       FROM webauthn_credentials
      WHERE user_id = $1
      ORDER BY created_at DESC, id DESC`,
    [user.rows[0].id],
  );
  return r.rows.map((row) => ({
    id: row.id,
    label: row.label,
    transports: row.transports,
    signCount: Number(row.sign_count),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  }));
}

/**
 * Revoke one or all WebAuthn passkeys of a user (Platform Operator CLI, SEC-2, D-2026-12-25-04).
 * Actor must be in user_allowlist. Clears session step-up bound to revoked credential(s) and writes audit.
 */
export async function revokeUserPasskey(pool: Pool, input: RevokeUserPasskeyInput): Promise<RevokeUserPasskeyResult> {
  assertPositiveSafeInt(input.githubUserId, "github_user_id");
  assertPositiveSafeInt(input.actorGithubUserId, "actor_github_user_id");
  const isAll = input.target === "all";
  const isUuid = UUID_RE.test(input.target);
  const isCredId = PASSKEY_CREDENTIAL_ID_RE.test(input.target);
  if (!isAll && !isUuid && !isCredId) {
    throw new CliUsageError("target must be 'all', a credential UUID, or a base64url credential_id");
  }

  return tx(pool, async (c) => {
    const allowed = await c.query("SELECT 1 FROM user_allowlist WHERE github_user_id = $1", [input.actorGithubUserId]);
    if (allowed.rowCount === 0) {
      throw new Error("actor is not on the sign-in allowlist; add them first");
    }

    const user = await c.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = $1", [input.githubUserId]);
    if (!user.rows[0]) {
      throw new Error("user not found");
    }
    const userId = user.rows[0].id;

    if (isAll) {
      const updated = await c.query<{ id: string }>(
        `UPDATE webauthn_credentials
            SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL
          RETURNING id`,
        [userId],
      );
      await c.query(
        `UPDATE sessions
            SET step_up_at = NULL,
                step_up_credential_id = NULL
          WHERE user_id = $1 AND step_up_credential_id IS NOT NULL`,
        [userId],
      );
      for (const row of updated.rows) {
        await c.query(
          `INSERT INTO audit_events (actor_github_user_id, action, target_type, target_id, metadata)
           VALUES ($1, 'auth.passkey_revoked', 'webauthn_credential', $2, $3)`,
          [
            input.actorGithubUserId,
            row.id,
            JSON.stringify({ source: "cli", credential_id: row.id, scope: "admin_all" }),
          ],
        );
      }
      return {
        githubUserId: input.githubUserId,
        revokedCount: updated.rows.length,
        revokedIds: updated.rows.map((r) => r.id),
      };
    }

    const matchCol = isUuid ? "id = $2::uuid" : "credential_id = $2";
    const updated = await c.query<{ id: string }>(
      `UPDATE webauthn_credentials
          SET revoked_at = now()
        WHERE user_id = $1 AND ${matchCol} AND revoked_at IS NULL
        RETURNING id`,
      [userId, input.target],
    );
    if (updated.rows[0]) {
      const credId = updated.rows[0].id;
      await c.query(
        `UPDATE sessions
            SET step_up_at = NULL,
                step_up_credential_id = NULL
          WHERE step_up_credential_id = $1`,
        [credId],
      );
      await c.query(
        `INSERT INTO audit_events (actor_github_user_id, action, target_type, target_id, metadata)
         VALUES ($1, 'auth.passkey_revoked', 'webauthn_credential', $2, $3)`,
        [
          input.actorGithubUserId,
          credId,
          JSON.stringify({ source: "cli", credential_id: credId, scope: "admin" }),
        ],
      );
      return {
        githubUserId: input.githubUserId,
        revokedCount: 1,
        revokedIds: [credId],
      };
    }

    const existing = await c.query<{ id: string }>(
      `SELECT id FROM webauthn_credentials WHERE user_id = $1 AND ${matchCol}`,
      [userId, input.target],
    );
    if (!existing.rows[0]) {
      throw new Error("passkey not found for user");
    }
    return {
      githubUserId: input.githubUserId,
      revokedCount: 0,
      revokedIds: [],
    };
  });
}
