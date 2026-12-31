import type { Pool, PoolClient } from "pg";
import { sealAuditTables, type AuditSealOptions } from "../../src/audit-seal";
import type { AuditSealSource } from "../../src/audit-seal-canon";
import { COMMENT_URL, DIGEST, SHA40 } from "./helpers";

/** Shared fixtures for P1-08D / P1-08E. Fake data only. */

const T0 = Date.UTC(2026, 11, 31, 0, 0, 0);
/** Injected clock: seals more than 60 s apart without sleeping. */
export const minute = (n: number): Date => new Date(T0 + n * 60_000);

export interface Fixture {
  orgId: string;
  projectId: string;
  userId: string;
}

export async function seedBase(pool: Pool): Promise<Fixture> {
  const orgId = (
    await pool.query<{ id: string }>("INSERT INTO orgs (slug, name) VALUES ('org-test', 'Org Test') RETURNING id")
  ).rows[0]!.id;
  const projectId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'p-test', 'Project Test') RETURNING id",
      [orgId],
    )
  ).rows[0]!.id;
  const userId = (
    await pool.query<{ id: string }>("INSERT INTO users (github_user_id) VALUES (900000001) RETURNING id")
  ).rows[0]!.id;
  return { orgId, projectId, userId };
}

export async function addEvent(q: Pool | PoolClient, note = "Học viên Test 01"): Promise<string> {
  const r = await q.query<{ id: string }>(
    `INSERT INTO audit_events (action, target_type, metadata) VALUES ('test.event', 'test', jsonb_build_object('note', $1::text))
     RETURNING id::text`,
    [note],
  );
  return r.rows[0]!.id;
}

export async function addEvents(q: Pool | PoolClient, n: number): Promise<void> {
  await q.query("INSERT INTO audit_events (action) SELECT 'test.bulk' FROM generate_series(1, $1::int)", [n]);
}

/** An event with every column set. */
export async function addFullEvent(pool: Pool, f: Fixture): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO audit_events (org_id, actor_user_id, actor_github_user_id, action, target_type, target_id, request_id, metadata)
     VALUES ($1, $2, 900000001, 'test.full', 'org', 'Tên có dấu "x" \n', '', '{"n": 12345678901234567890.10, "s": "é"}')
     RETURNING id::text`,
    [f.orgId, f.userId],
  );
  return r.rows[0]!.id;
}

/** Inserts with a chosen id, as an attacker (or a stalled transaction holding that id) would. */
export async function addEventWithId(q: Pool | PoolClient, id: string): Promise<void> {
  await q.query("INSERT INTO audit_events (id, action) OVERRIDING SYSTEM VALUE VALUES ($1, 'test.inserted')", [id]);
}

export async function addManifest(pool: Pool, f: Fixture, n: number, body = '{"fake":true}'): Promise<string> {
  const digest = `sha256:${n.toString(16).padStart(64, "0")}`;
  const r = await pool.query<{ id: string }>(
    `INSERT INTO release_manifests (org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id)
     VALUES ($1, $2, $3, $4, '0.1.0', 'release_train', $5, 900000001) RETURNING id`,
    [f.orgId, f.projectId, digest, SHA40, body],
  );
  return r.rows[0]!.id;
}

export async function addApproval(pool: Pool, f: Fixture, manifestId: string, commentId: number): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO release_approvals (org_id, project_id, manifest_id, environment, decision, target_sha, release_manifest_digest,
                                    pipeline_run_id, approver_github_user_id, source_comment_id, source_repo_id, source_comment_url, decided_at)
     VALUES ($1, $2, $3, 'uat', 'approved', $4, $5, '1', 900000001, $6, 1, $7, now()) RETURNING id`,
    [f.orgId, f.projectId, manifestId, SHA40, DIGEST, commentId, COMMENT_URL],
  );
  return r.rows[0]!.id;
}

export async function addHotfixEvent(pool: Pool, f: Fixture, n: number): Promise<string> {
  const hotfix = await pool.query<{ id: string }>(
    `INSERT INTO hotfixes (org_id, project_id, incident_id, severity, severity_justification, opened_by_github_user_id)
     VALUES ($1, $2, $3, 'SEV1', 'fake justification for tests', 900000001) RETURNING id`,
    [f.orgId, f.projectId, `INC-20261231-${String(n).padStart(3, "0")}`],
  );
  const r = await pool.query<{ id: string }>(
    `INSERT INTO hotfix_events (org_id, project_id, hotfix_id, to_state, actor_github_user_id, evidence)
     VALUES ($1, $2, $3, 'INCIDENT_CONFIRMED', 900000001, '{"k": 1}') RETURNING id`,
    [f.orgId, f.projectId, hotfix.rows[0]!.id],
  );
  return r.rows[0]!.id;
}

export function sealAt(pool: Pool, n: number, options: AuditSealOptions = {}) {
  return sealAuditTables(pool, { now: minute(n), ...options });
}

/** One new event and one seal per given minute. Returns the event ids. */
export async function sealSteps(pool: Pool, minutes: readonly number[]): Promise<string[]> {
  const ids: string[] = [];
  for (const m of minutes) {
    ids.push(await addEvent(pool));
    await sealAt(pool, m);
  }
  return ids;
}

/**
 * Snapshots see the transaction ids of the whole cluster, so an open transaction in another database delays the floor.
 * Tests that expect the floor to move wait for everything older to end first (never with an own transaction open).
 */
async function waitForOlderTransactions(pool: Pool): Promise<void> {
  const x = (await pool.query<{ x: string }>("SELECT pg_current_xact_id()::text AS x")).rows[0]!.x;
  for (let i = 0; i < 600; i++) {
    const r = await pool.query<{ ok: boolean }>("SELECT pg_snapshot_xmin(pg_current_snapshot()) > $1::xid8 AS ok", [x]);
    if (r.rows[0]!.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("a transaction elsewhere in the cluster stayed open for 60 s; the floor cannot move");
}

/** Like sealSteps, but each seal is taken after every older transaction in the cluster has ended. */
export async function settledSteps(pool: Pool, minutes: readonly number[]): Promise<void> {
  for (const m of minutes) {
    await waitForOlderTransactions(pool);
    await sealSteps(pool, [m]);
  }
}

/**
 * Act as the database owner: triggers and foreign keys off for one transaction. Requires a superuser, like the
 * test cluster's role; on production a table owner gets the same effect with ALTER TABLE ... DISABLE TRIGGER.
 */
export async function asOwner(pool: Pool, fn: (c: PoolClient) => Promise<void>): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await fn(c);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

export interface StoredSeal {
  seq: string;
  prev_digest: string | null;
  seal_digest: string;
  source: AuditSealSource;
  covered: string | null;
  row_ids: string[] | null;
  row_count: number;
}

export async function seals(pool: Pool): Promise<StoredSeal[]> {
  const r = await pool.query<StoredSeal>(
    `SELECT seq::text, prev_digest, seal_digest, source, covered::text, row_ids::text[] AS row_ids, row_count
       FROM audit_seals ORDER BY audit_seals.seq`,
  );
  return r.rows;
}

/** How many seals cover each audit_events row: every value must be 1 for rows that count as sealed. */
export async function coverage(pool: Pool): Promise<Map<string, number>> {
  const r = await pool.query<{ id: string; n: number }>(
    `SELECT e.id::text, (SELECT count(*)::int FROM audit_seals s WHERE s.covered @> e.id) AS n FROM audit_events e ORDER BY e.id`,
  );
  return new Map(r.rows.map((x) => [x.id, x.n]));
}

/** Empty every table the seal tests use and restart ids at 1. Much faster than migrating again for each test. */
export async function clearTables(pool: Pool): Promise<void> {
  await asOwner(pool, async (c) => {
    await c.query(
      `TRUNCATE audit_seals, audit_events, release_approvals, release_manifests, hotfix_events, hotfixes, projects, users, orgs
       RESTART IDENTITY CASCADE`,
    );
  });
}
