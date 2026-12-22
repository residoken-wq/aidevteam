import nodePath from "node:path";
import type { Pool } from "@aidevteam/db";
import { validateBranch } from "./validation";
import type { WorktreeManager } from "./worktree-manager";

export interface WorktreeLease {
  id: string;
  orgId: string;
  workerId: string;
  runId: string;
  repoKey: string;
  path: string;
  branch: string;
  acquiredAt: Date;
  releasedAt: Date | null;
}

export interface AcquireLeaseParams {
  orgId: string;
  workerId: string;
  runId: string;
  repoKey: string;
  path: string;
  branch: string;
}

export interface CleanupItemReport {
  id: string;
  path: string;
  status: "cleaned" | "failed";
  error?: string;
}

export interface CleanupReport {
  cleaned: number;
  failed: number;
  details: CleanupItemReport[];
}

export interface CleanupStaleOptions {
  repoPath: string;
  worktreeRoot: string;
}

/**
 * Lock key for a worktree path: absolute and normalised; lower-cased on Windows, where paths are case-insensitive
 * (otherwise "C:\wt\x" and "c:\WT\x" would be two different locks for the same directory).
 */
export function normalizeLeasePath(p: string, platform: NodeJS.Platform = process.platform): string {
  const abs = platform === "win32" ? nodePath.win32.resolve(p) : nodePath.posix.resolve(p);
  return platform === "win32" ? abs.toLowerCase() : abs;
}

/**
 * Acquires a shared lock lease for a worktree and branch.
 * Throws an error with code "worktree_in_use" if the path or (repoKey, branch) is already leased.
 */
export async function acquireLease(
  pool: Pool,
  params: AcquireLeaseParams,
): Promise<WorktreeLease> {
  validateBranch(params.branch);
  const leasePath = normalizeLeasePath(params.path);

  try {
    const res = await pool.query<{
      id: string;
      org_id: string;
      worker_id: string;
      run_id: string;
      repo_key: string;
      path: string;
      branch: string;
      acquired_at: Date;
      released_at: Date | null;
    }>(
      `INSERT INTO worktree_leases (org_id, worker_id, run_id, repo_key, path, branch)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, org_id, worker_id, run_id, repo_key, path, branch, acquired_at, released_at`,
      [params.orgId, params.workerId, params.runId, params.repoKey, leasePath, params.branch],
    );

    const row = res.rows[0]!;
    return {
      id: row.id,
      orgId: row.org_id,
      workerId: row.worker_id,
      runId: row.run_id,
      repoKey: row.repo_key,
      path: row.path,
      branch: row.branch,
      acquiredAt: row.acquired_at,
      releasedAt: row.released_at,
    };
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "23505") {
      const lockErr = new Error("Worktree path or branch already in use");
      (lockErr as unknown as { code: string }).code = "worktree_in_use";
      throw lockErr;
    }
    throw err;
  }
}

/**
 * Releases a lease by setting released_at to now(). Idempotent.
 */
export async function releaseLease(pool: Pool, id: string, orgId: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE worktree_leases
     SET released_at = now()
     WHERE id = $1 AND org_id = $2 AND released_at IS NULL`,
    [id, orgId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Lists active leases whose associated agent runs have terminated.
 */
export async function listStaleLeases(pool: Pool): Promise<WorktreeLease[]> {
  const res = await pool.query<{
    id: string;
    org_id: string;
    worker_id: string;
    run_id: string;
    repo_key: string;
    path: string;
    branch: string;
    acquired_at: Date;
    released_at: Date | null;
  }>(
    `SELECT wl.id, wl.org_id, wl.worker_id, wl.run_id, wl.repo_key, wl.path, wl.branch, wl.acquired_at, wl.released_at
     FROM worktree_leases wl
     JOIN agent_runs ar ON ar.id = wl.run_id AND ar.org_id = wl.org_id
     WHERE wl.released_at IS NULL
       AND ar.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED', 'INTERRUPTED')
     ORDER BY wl.acquired_at ASC`,
  );

  return res.rows.map((row) => ({
    id: row.id,
    orgId: row.org_id,
    workerId: row.worker_id,
    runId: row.run_id,
    repoKey: row.repo_key,
    path: row.path,
    branch: row.branch,
    acquiredAt: row.acquired_at,
    releasedAt: row.released_at,
  }));
}

/**
 * Cleans one stale lease: removes its worktree directory and releases it, exactly once.
 *
 * The lease row is locked (FOR UPDATE SKIP LOCKED) and re-checked under the lock: still active, run
 * still terminated. The directory is removed while the lock is held and the release commits with it,
 * so two concurrent cleaners never both remove the same directory, and a cleaner working from an
 * outdated list never removes a path that a new run has leased since (BUG-P4-13-1).
 * Returns "skipped" when another cleaner holds or has already released the lease.
 * When removal fails the transaction rolls back and the lease stays active for a later attempt.
 */
export async function cleanupStaleLease(
  pool: Pool,
  manager: WorktreeManager,
  options: CleanupStaleOptions,
  leaseId: string,
): Promise<{ status: "cleaned" | "skipped"; path?: string }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const res = await client.query<{ path: string }>(
      `SELECT wl.path
       FROM worktree_leases wl
       JOIN agent_runs ar ON ar.id = wl.run_id AND ar.org_id = wl.org_id
       WHERE wl.id = $1
         AND wl.released_at IS NULL
         AND ar.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED', 'INTERRUPTED')
       FOR UPDATE OF wl SKIP LOCKED`,
      [leaseId],
    );
    const row = res.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return { status: "skipped" };
    }
    await manager.remove({
      repoPath: options.repoPath,
      worktreeRoot: options.worktreeRoot,
      path: row.path,
    });
    await client.query("UPDATE worktree_leases SET released_at = now() WHERE id = $1", [leaseId]);
    await client.query("COMMIT");
    return { status: "cleaned", path: row.path };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Removes worktree directories and releases leases for terminated agent runs.
 * Individual failures do not block processing of subsequent leases. Safe to run from several
 * processes at once: each lease is cleaned by exactly one of them (see cleanupStaleLease).
 */
export async function cleanupStale(
  pool: Pool,
  manager: WorktreeManager,
  options: CleanupStaleOptions,
): Promise<CleanupReport> {
  const staleLeases = await listStaleLeases(pool);
  const report: CleanupReport = {
    cleaned: 0,
    failed: 0,
    details: [],
  };

  for (const lease of staleLeases) {
    try {
      const result = await cleanupStaleLease(pool, manager, options, lease.id);
      if (result.status === "skipped") {
        continue;
      }
      report.cleaned++;
      report.details.push({ id: lease.id, path: lease.path, status: "cleaned" });
    } catch (err: unknown) {
      report.failed++;
      report.details.push({
        id: lease.id,
        path: lease.path,
        status: "failed",
        error: (err as Error)?.message ?? String(err),
      });
    }
  }

  return report;
}
