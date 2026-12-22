import type { INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import {
  APPROVAL_RECEIPTS_EXPORT_NOTE,
  ApprovalReceiptsExportJsonSchema,
  AuditSearchResponseSchema,
  computeExportRowsSha256,
  RELEASE_CALENDAR_DISPLAY_NOTE,
  ReleaseCalendarResponseSchema,
} from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { RbacService } from "../../src/rbac/rbac.service";
import { ReleaseCalendarService } from "../../src/release-calendar/release-calendar.service";
import { testConfig } from "../helpers";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

let orgAId: string;
let orgBId: string;
let projA1Id: string;
let projA2Id: string;
let projB1Id: string;
let scopedViewerUserId: string;

const DIGEST_A1 = `sha256:${"1".repeat(64)}`;
const DIGEST_A2 = `sha256:${"2".repeat(64)}`;
const DIGEST_B1 = `sha256:${"3".repeat(64)}`;
const SHA_A1 = "a".repeat(40);
const SHA_A2 = "b".repeat(40);
const SHA_B1 = "c".repeat(40);

async function sessionFor(githubUserId: number, activeOrgSlug?: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  let activeOrgId: string | null = null;
  if (activeOrgSlug) {
    const r = await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = $1", [activeOrgSlug]);
    activeOrgId = r.rows[0]?.id ?? null;
  }
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id)
     SELECT id, $2, now() + interval '1 hour', $3 FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgId],
  );
  return token;
}

const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const api = () => request(app.getHttpServer());

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 10 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000003, 900000004, 900000005, 900000006]) {
    await pool.query(
      "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
      [id],
    );
    await pool.query(
      "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [id, `test-user-${id}`],
    );
  }

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;
  scopedViewerUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000006")
  ).rows[0]!.id;

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");
  await grantRole(pool, 900000006, "org-test-a", "project_member");

  tokens.adminA = await sessionFor(900000001, "org-test-a");
  tokens.viewerA = await sessionFor(900000002, "org-test-a");
  tokens.adminB = await sessionFor(900000004, "org-test-b");
  tokens.noRole = await sessionFor(900000005);
  tokens.scopedA = await sessionFor(900000006, "org-test-a");

  projA1Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-cal-a1', 'Cal A1') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projA2Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-cal-a2', 'Cal A2') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projB1Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-cal-b1', 'Cal B1') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  // Assign scoped user 900000006 to projA1 ONLY
  await pool.query(
    "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'read')",
    [orgAId, projA1Id, scopedViewerUserId],
  );

  app = await createApp({
    config: testConfig(),
    pool,
    githubClient: noGithub,
  });
  await app.init();

  // Seed release_manifests (A1 at VN boundary 2026-12-01 00:30, A2 in Nov VN 2026-11-30 23:30, B1 in Dec)
  const manifestA1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
       ) VALUES ($1, $2, $3, $4, '1.0.0', 'release_train', '{"secret_canonical_marker":"CANONICAL-JSON-MARKER"}', 900000001, '2026-11-30T17:30:00Z')
       RETURNING id`,
      [orgAId, projA1Id, DIGEST_A1, SHA_A1],
    )
  ).rows[0]!.id;

  const manifestA2Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
       ) VALUES ($1, $2, $3, $4, '0.9.0', 'release_train', '{"secret_canonical_marker":"CANONICAL-JSON-MARKER-A2"}', 900000001, '2026-11-30T16:30:00Z')
       RETURNING id`,
      [orgAId, projA2Id, DIGEST_A2, SHA_A2],
    )
  ).rows[0]!.id;

  const manifestB1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO release_manifests (
         org_id, project_id, digest, target_sha, release_version, kind, canonical_json, created_by_github_user_id, created_at
       ) VALUES ($1, $2, $3, $4, '2.0.0', 'release_train', '{"secret_canonical_marker":"CANONICAL-JSON-MARKER-B1"}', 900000004, '2026-12-02T05:00:00Z')
       RETURNING id`,
      [orgBId, projB1Id, DIGEST_B1, SHA_B1],
    )
  ).rows[0]!.id;

  // Seed release_trains
  await pool.query(
    `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
     VALUES ($1, $2, '2026-12-01', 'open', 900000001)`,
    [orgAId, projA1Id],
  );
  await pool.query(
    `UPDATE release_trains SET state = 'manifest_attached', manifest_id = $1 WHERE org_id = $2 AND project_id = $3 AND train_date = '2026-12-01'`,
    [manifestA1Id, orgAId, projA1Id],
  );
  await pool.query(
    `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
     VALUES ($1, $2, '2026-12-02', 'open', 900000001)`,
    [orgAId, projA2Id],
  );
  await pool.query(
    `INSERT INTO release_trains (org_id, project_id, train_date, state, opened_by_github_user_id)
     VALUES ($1, $2, '2026-12-02', 'open', 900000004)`,
    [orgBId, projB1Id],
  );

  // Seed release_approvals (including formula-like pipeline_run_id on A2 for CSV injection test)
  await pool.query(
    `INSERT INTO release_approvals (
       org_id, project_id, manifest_id, environment, decision, target_sha,
       release_manifest_digest, pipeline_run_id, approver_github_user_id,
       source_comment_id, source_repo_id, source_comment_url, decided_at
     ) VALUES
       ($1, $2, $3, 'production', 'approved', $4, $5, '100001', 900000001, 8001, 5001, 'https://github.com/example-org/repo-a/pull/1#issuecomment-8001', '2026-11-30T17:30:00Z'),
       ($1, $6, $7, 'uat', 'approved', $8, $9, '=cmd|calc', 900000001, 8002, 5001, 'https://github.com/example-org/repo-a/pull/2#issuecomment-8002', '2026-12-03T08:00:00Z'),
       ($10, $11, $12, 'production', 'approved', $13, $14, '999999', 900000004, 9001, 6001, 'https://github.com/example-org/repo-b/pull/9#issuecomment-9001', '2026-12-02T06:00:00Z')`,
    [
      orgAId, projA1Id, manifestA1Id, SHA_A1, DIGEST_A1,
      projA2Id, manifestA2Id, SHA_A2, DIGEST_A2,
      orgBId, projB1Id, manifestB1Id, SHA_B1, DIGEST_B1,
    ],
  );

  // Seed hotfixes (with severity_justification marker that must NEVER appear in calendar response)
  await pool.query(
    `INSERT INTO hotfixes (
       org_id, project_id, incident_id, severity, severity_justification, state, opened_by_github_user_id, created_at
     ) VALUES
       ($1, $2, 'INC-20261201-001', 'SEV1', 'HOTFIX-JUSTIFICATION-MARKER-A1 detailed justification for testing.', 'INCIDENT_CONFIRMED', 900000001, '2026-12-01T04:00:00Z'),
       ($3, $4, 'INC-20261202-001', 'SEV2', 'HOTFIX-JUSTIFICATION-MARKER-B1 detailed justification for testing.', 'INCIDENT_CONFIRMED', 900000004, '2026-12-02T04:00:00Z')`,
    [orgAId, projA1Id, orgBId, projB1Id],
  );

  // Seed audit_events with TEST-AUDIT-METADATA-MARKER and underscore/prefix test cases
  await pool.query(
    `INSERT INTO audit_events (org_id, actor_github_user_id, action, target_type, target_id, metadata, occurred_at)
     VALUES
       ($1, 900000001, 'release.manifest_created', 'release_manifest', 'm-1', '{"marker":"TEST-AUDIT-METADATA-MARKER"}'::jsonb, '2026-12-01T01:00:00Z'),
       ($1, 900000001, 'approval.receiptsx', 'release_approval', 'a-x', '{"marker":"TEST-AUDIT-METADATA-MARKER"}'::jsonb, '2026-12-02T01:00:00Z'),
       ($2, 900000004, 'release.org_b_secret_action', 'release_manifest', 'b-1', '{"marker":"ORG-B-MARKER"}'::jsonb, '2026-12-02T02:00:00Z')`,
    [orgAId, orgBId],
  );
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app?.close();
  await pool?.end();
});

describe("RBAC & Auth (P7-05)", () => {
  it("enforces 401/403 across /releases/calendar, /audit/search, and /approvals/receipts/export", async () => {
    await api().get("/releases/calendar?month=2026-12").expect(401);
    await api().get("/audit/search").expect(401);
    await api()
      .get("/approvals/receipts/export?format=json&from=2026-12-01&to=2026-12-07")
      .expect(401);

    await api().get("/releases/calendar?month=2026-12").set("Cookie", as("noRole")).expect(403);
    await api().get("/audit/search").set("Cookie", as("noRole")).expect(403);
    await api()
      .get("/approvals/receipts/export?format=json&from=2026-12-01&to=2026-12-07")
      .set("Cookie", as("noRole"))
      .expect(403);

    // viewer has approval:read -> can read calendar, but lacks audit:read -> 403 on audit/search & export
    await api().get("/releases/calendar?month=2026-12").set("Cookie", as("viewerA")).expect(200);
    await api().get("/audit/search").set("Cookie", as("viewerA")).expect(403);
    await api()
      .get("/approvals/receipts/export?format=json&from=2026-12-01&to=2026-12-07")
      .set("Cookie", as("viewerA"))
      .expect(403);
  });
});

describe("Release Calendar GET /releases/calendar (P7-05)", () => {
  it("isolates orgs, slices Asia/Ho_Chi_Minh boundaries, and omits canonical_json/justification/metadata", async () => {
    const res = await api()
      .get("/releases/calendar?month=2026-12")
      .set("Cookie", as("viewerA"))
      .expect(200);

    const parsed = ReleaseCalendarResponseSchema.parse(res.body);
    expect(parsed.note).toBe(RELEASE_CALENDAR_DISPLAY_NOTE);
    expect(parsed.timezone).toBe("Asia/Ho_Chi_Minh");

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("proj-cal-b1");
    expect(serialized).not.toContain("INC-20261202-001");
    expect(serialized).not.toContain("CANONICAL-JSON-MARKER");
    expect(serialized).not.toContain("HOTFIX-JUSTIFICATION-MARKER");
    expect(serialized).not.toContain("0.9.0"); // Nov 30 23:30 VN belongs to 2026-11, not 2026-12

    const dec01 = parsed.days.find((d) => d.date === "2026-12-01");
    expect(dec01).toBeDefined();
    expect(dec01?.manifests.map((m) => m.release_version)).toEqual(["1.0.0"]);
    expect(dec01?.approvals).toHaveLength(1);
    expect(dec01?.trains).toHaveLength(1);
    expect(dec01?.hotfixes.map((h) => h.incident_id)).toEqual(["INC-20261201-001"]);
  });

  it("enforces project scope via project_assignments when caller lacks org-wide read access", async () => {
    const rbacService = app.get(RbacService);
    const originalResolveOrg = rbacService.resolveOrg.bind(rbacService);

    vi.spyOn(rbacService, "memberships").mockImplementation(async (userId: string) => {
      const list = await RbacService.prototype.memberships.call(rbacService, userId);
      if (userId === scopedViewerUserId) {
        return list.map((m) => ({ ...m, roles: ["project_member"] }));
      }
      return list;
    });
    vi.spyOn(rbacService, "resolveOrg").mockImplementation((memberships, activeOrgId) => {
      if (memberships.some((m) => m.roles.includes("project_member")) && activeOrgId === orgAId) {
        // Grant approval:read on project_member role to verify project_assignments scoping in calendar
        const active = memberships.find((m) => m.orgId === activeOrgId);
        if (active) {
          return {
            orgId: active.orgId,
            orgSlug: active.orgSlug,
            timezone: active.timezone,
            roles: ["project_member"],
            permissions: new Set(["approval:read", "project:read"]),
          };
        }
      }
      return originalResolveOrg(memberships, activeOrgId);
    });

    try {
      const res = await api()
        .get("/releases/calendar?month=2026-12")
        .set("Cookie", as("scopedA"))
        .expect(200);
      const serialized = JSON.stringify(res.body);
      expect(serialized).toContain("proj-cal-a1");
      expect(serialized).not.toContain("proj-cal-a2");

      const unassignedRes = await api()
        .get("/releases/calendar?month=2026-12&project=proj-cal-a2")
        .set("Cookie", as("scopedA"))
        .expect(200);
      expect(unassignedRes.body.days).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("rejects months outside 24-month window", async () => {
    await api().get("/releases/calendar?month=2020-01").set("Cookie", as("viewerA")).expect(422);
    await api().get("/releases/calendar?month=2099-01").set("Cookie", as("viewerA")).expect(422);
  });
});

describe("Audit Explorer GET /audit/search (P7-05)", () => {
  it("isolates orgs, omits metadata, escapes LIKE wildcards, and paginates with before_id", async () => {
    const res = await api()
      .get("/audit/search?limit=1")
      .set("Cookie", as("adminA"))
      .expect(200);
    const page1 = AuditSearchResponseSchema.parse(res.body);
    expect(page1.items).toHaveLength(1);
    expect(page1.next_before_id).toBe(page1.items[0]!.id);

    const page2Res = await api()
      .get(`/audit/search?limit=50&before_id=${page1.next_before_id}`)
      .set("Cookie", as("adminA"))
      .expect(200);
    const page2 = AuditSearchResponseSchema.parse(page2Res.body);
    expect(page2.items.every((i) => i.id < page1.items[0]!.id)).toBe(true);

    const serialized = JSON.stringify([page1, page2]);
    expect(serialized).not.toContain("TEST-AUDIT-METADATA-MARKER");
    expect(serialized).not.toContain("release.org_b_secret_action");
    expect(serialized).not.toContain("metadata");

    // Literal % in action is rejected by ^[a-z0-9_.]{1,64}$ (never matches all events)
    await api().get("/audit/search?action=release.%25").set("Cookie", as("adminA")).expect(422);

    // Literal _ in action does not match 'approval.receiptsx'
    const underscoreRes = await api()
      .get("/audit/search?action=approval.receipts_")
      .set("Cookie", as("adminA"))
      .expect(200);
    expect(
      underscoreRes.body.items.some((i: { action: string }) => i.action === "approval.receiptsx"),
    ).toBe(false);

    // > 92 days rejected
    await api()
      .get("/audit/search?from=2026-01-01&to=2026-12-01")
      .set("Cookie", as("adminA"))
      .expect(422);
  });
});

describe("Immutable Receipt Export GET /approvals/receipts/export (P7-05)", () => {
  it("exports JSON with deterministic sha256, isolates org B, and records exactly 1 audit event without row content", async () => {
    const beforeAuditCount = Number(
      (
        await pool.query<{ c: string }>(
          "SELECT count(*)::text AS c FROM audit_events WHERE org_id = $1 AND action = 'approval.receipts_exported'",
          [orgAId],
        )
      ).rows[0]!.c,
    );

    const res = await api()
      .get("/approvals/receipts/export?format=json&from=2026-12-01&to=2026-12-07")
      .set("Cookie", as("adminA"))
      .expect(200);

    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="approval-receipts-org-test-a-2026-12-01-2026-12-07.json"',
    );
    expect(res.headers["content-type"]).toContain("application/json");

    const parsed = ApprovalReceiptsExportJsonSchema.parse(JSON.parse(res.text));
    expect(parsed.export_meta.org_slug).toBe("org-test-a");
    expect(parsed.export_meta.note).toBe(APPROVAL_RECEIPTS_EXPORT_NOTE);
    expect(parsed.export_meta.row_count).toBe(2);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.export_meta.sha256).toBe(computeExportRowsSha256(parsed.rows));
    expect(res.text).not.toContain("repo-b");
    expect(res.text).not.toContain("999999");

    const auditRows = await pool.query<{
      metadata: { format?: string; row_count?: number; range?: string };
    }>(
      "SELECT metadata FROM audit_events WHERE org_id = $1 AND action = 'approval.receipts_exported' ORDER BY id DESC",
      [orgAId],
    );
    expect(auditRows.rows).toHaveLength(beforeAuditCount + 1);
    const meta = auditRows.rows[0]!.metadata;
    expect(meta.format).toBe("json");
    expect(meta.row_count).toBe(2);
    expect(meta.range).toBeTruthy();
    expect(JSON.stringify(meta)).not.toContain(SHA_A1);
    expect(JSON.stringify(meta)).not.toContain("issuecomment-8001");
  });

  it("exports CSV with formula injection neutralization and RFC 4180 quoting", async () => {
    const res = await api()
      .get("/approvals/receipts/export?format=csv&from=2026-12-01&to=2026-12-07")
      .set("Cookie", as("adminA"))
      .expect(200);

    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="approval-receipts-org-test-a-2026-12-01-2026-12-07.csv"',
    );
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.text).toContain("'=cmd|calc");
    expect(res.text).not.toContain(",=cmd|calc,");
    expect(res.text).not.toContain("repo-b");
  });

  it("returns 422 when exported rows exceed the internal maxRows limit (10000)", async () => {
    const svc = app.get(ReleaseCalendarService);
    const origExport = svc.exportApprovalReceipts.bind(svc);
    const spy = vi
      .spyOn(svc, "exportApprovalReceipts")
      .mockImplementation((params: Parameters<typeof origExport>[0]) => origExport(params, 1));

    try {
      const beforeCount = Number(
        (
          await pool.query<{ c: string }>(
            "SELECT count(*)::text AS c FROM audit_events WHERE org_id = $1 AND action = 'approval.receipts_exported'",
            [orgAId],
          )
        ).rows[0]!.c,
      );

      await api()
        .get("/approvals/receipts/export?format=json&from=2026-12-01&to=2026-12-07")
        .set("Cookie", as("adminA"))
        .expect(422);

      const afterCount = Number(
        (
          await pool.query<{ c: string }>(
            "SELECT count(*)::text AS c FROM audit_events WHERE org_id = $1 AND action = 'approval.receipts_exported'",
            [orgAId],
          )
        ).rows[0]!.c,
      );
      expect(afterCount).toBe(beforeCount);
    } finally {
      spy.mockRestore();
    }
  });
});
