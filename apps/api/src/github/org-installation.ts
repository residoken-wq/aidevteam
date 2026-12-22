import type { Pool, PoolClient } from "@aidevteam/db";

type Queryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

export interface LegacyInstallationFallback {
  installationId: number | null;
  installationOrgSlug: string | null;
}

export class OrgInstallationError extends Error {
  constructor(
    readonly code: "github_installation_not_configured" | "repo_installation_mismatch",
    message: string,
  ) {
    super(message);
    this.name = "OrgInstallationError";
  }
}

export interface InstallationConfigSource {
  githubAppInstallationOrg?: string | null;
  githubIssues?: { installationId?: number | null } | null;
  githubChecksPublish?: { installationId?: number | null } | null;
  claudePrReview?: { installationId?: number | null } | null;
  workerApi?: { coding?: { installationId?: number | null } | null } | null;
  githubReconcile?: { installationId?: number | null } | null;
  codingRunner?: { repoSync?: { installationId?: number | null } | null } | null;
}

export function legacyInstallationFallbackFromConfig(
  config: InstallationConfigSource,
): LegacyInstallationFallback {
  const installationOrgSlug = config.githubAppInstallationOrg ?? null;
  const installationId =
    config.githubIssues?.installationId ??
    config.githubChecksPublish?.installationId ??
    config.claudePrReview?.installationId ??
    config.workerApi?.coding?.installationId ??
    config.githubReconcile?.installationId ??
    config.codingRunner?.repoSync?.installationId ??
    null;
  return { installationId, installationOrgSlug };
}

async function isFallbackOrgMatch(
  db: Queryable,
  orgId: string,
  fallback?: LegacyInstallationFallback,
): Promise<number | null> {
  if (!fallback?.installationOrgSlug || fallback.installationId === null) {
    return null;
  }
  const r = await db.query<{ id: string }>(
    `SELECT id FROM orgs WHERE id = $1 AND slug = $2 AND archived_at IS NULL`,
    [orgId, fallback.installationOrgSlug],
  );
  return r.rows[0] ? fallback.installationId : null;
}

/**
 * Resolve the active GitHub App installation ID for an org.
 * Checks `org_github_installations` (revoked_at IS NULL) first, then falls back to
 * `GITHUB_APP_INSTALLATION_ID` only when `GITHUB_APP_INSTALLATION_ORG` matches the org's slug.
 */
export async function installationForOrg(
  db: Queryable,
  orgId: string,
  fallback?: LegacyInstallationFallback,
): Promise<number | null> {
  const r = await db.query<{ installation_id: string }>(
    `SELECT installation_id::text
       FROM org_github_installations
      WHERE org_id = $1
        AND revoked_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [orgId],
  );
  if (r.rows[0]) {
    return Number(r.rows[0].installation_id);
  }
  return isFallbackOrgMatch(db, orgId, fallback);
}

/**
 * Check whether `installationId` is an active installation owned by `orgId`.
 */
export async function isInstallationOwnedByOrg(
  db: Queryable,
  orgId: string,
  installationId: number,
  fallback?: LegacyInstallationFallback,
): Promise<boolean> {
  const r = await db.query<{ id: string }>(
    `SELECT id
       FROM org_github_installations
      WHERE org_id = $1
        AND installation_id = $2
        AND revoked_at IS NULL
      LIMIT 1`,
    [orgId, installationId],
  );
  if (r.rows[0]) {
    return true;
  }
  const legacyId = await isFallbackOrgMatch(db, orgId, fallback);
  return legacyId !== null && legacyId === installationId;
}

/**
 * Resolve the active GitHub App installation ID for a specific repository within `orgId`.
 * Fails closed if the repository's recorded `installation_id` does not belong to `orgId`.
 */
export async function installationForRepo(
  db: Queryable,
  orgId: string,
  repoRef: number | string,
  fallback?: LegacyInstallationFallback,
): Promise<number | null> {
  const r =
    typeof repoRef === "number"
      ? await db.query<{ installation_id: string | null }>(
          `SELECT installation_id::text FROM github_repositories WHERE id = $1`,
          [repoRef],
        )
      : await db.query<{ installation_id: string | null }>(
          `SELECT installation_id::text FROM github_repositories WHERE full_name = $1`,
          [repoRef],
        );
  if (!r.rows[0]) {
    return null;
  }
  const repoInstId =
    r.rows[0].installation_id !== null ? Number(r.rows[0].installation_id) : null;
  if (repoInstId === null) {
    return installationForOrg(db, orgId, fallback);
  }
  const owned = await isInstallationOwnedByOrg(db, orgId, repoInstId, fallback);
  return owned ? repoInstId : null;
}

/**
 * Resolve the owning `org_id` for a GitHub App `installation_id` (used by webhook routing).
 */
export async function orgForInstallation(
  db: Queryable,
  installationId: number,
  fallback?: LegacyInstallationFallback,
): Promise<string | null> {
  const r = await db.query<{ org_id: string }>(
    `SELECT org_id
       FROM org_github_installations
      WHERE installation_id = $1
        AND revoked_at IS NULL
      LIMIT 1`,
    [installationId],
  );
  if (r.rows[0]) {
    return r.rows[0].org_id;
  }
  if (fallback?.installationOrgSlug && fallback.installationId === installationId) {
    const orgRes = await db.query<{ id: string }>(
      `SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL LIMIT 1`,
      [fallback.installationOrgSlug],
    );
    return orgRes.rows[0]?.id ?? null;
  }
  return null;
}
