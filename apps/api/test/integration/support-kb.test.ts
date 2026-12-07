import type { INestApplication } from "@nestjs/common";
import {
  computeKbContentSha256,
  isDocApplicable,
  type SupportKbDocument,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { KbRetrievalService } from "../../src/support/kb/kb-retrieval.service";
import { testConfig } from "../helpers";

const ORIGIN = "https://cc.example.com";

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("unused in tests");
  },
};

function testDbPool(): Pool {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  return createPool(url, { max: 10 });
}

async function sessionFor(pool: Pool, githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}

describe("Support Knowledge Base (P8-03A)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let app: INestApplication;
  let kbRetrieval: KbRetrievalService;

  const tokens: Record<string, string> = {};
  let orgAId = "";
  let orgBId = "";
  let prodAId = "";
  let prodA2Id = "";
  let prodBId = "";

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const testUsers = [900000021, 900000022, 900000023, 900000024, 900000025];
    for (const id of testUsers) {
      await pool.query(
        "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING",
        [id],
      );
      await pool.query(
        "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [id, `test-user-${id}`],
      );
    }

    await grantRole(pool, 900000021, "org-test-a", "org_admin");
    await grantRole(pool, 900000022, "org-test-a", "maintainer");
    await grantRole(pool, 900000023, "org-test-a", "viewer");
    await grantRole(pool, 900000024, "org-test-a", "project_member");
    await grantRole(pool, 900000025, "org-test-b", "org_admin");

    tokens.admin_a = await sessionFor(pool, 900000021);
    tokens.maintainer_a = await sessionFor(pool, 900000022);
    tokens.viewer_a = await sessionFor(pool, 900000023);
    tokens.pm_a = await sessionFor(pool, 900000024);
    tokens.admin_b = await sessionFor(pool, 900000025);

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    app = await createApp({
      config: testConfig(),
      pool,
      githubClient: noGithub,
    });
    await app.init();
    kbRetrieval = app.get(KbRetrievalService);

    // Create two products in Org A and one product in Org B
    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_a")).send({ slug: "kb-erp-a", name: "KB ERP A" }).expect(201);
    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_a")).send({ slug: "kb-crm-a", name: "KB CRM A" }).expect(201);
    await api().post("/projects").set("Origin", ORIGIN).set("Cookie", as("admin_b")).send({ slug: "kb-lms-b", name: "KB LMS B" }).expect(201);

    prodAId = (
      await api()
        .post("/projects/kb-erp-a/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "kb-erp-a", display_name: "KB ERP A" })
        .expect(201)
    ).body.id;

    prodA2Id = (
      await api()
        .post("/projects/kb-crm-a/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({ product_slug: "kb-crm-a", display_name: "KB CRM A" })
        .expect(201)
    ).body.id;

    prodBId = (
      await api()
        .post("/projects/kb-lms-b/support-product")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_b"))
        .send({ product_slug: "kb-lms-b", display_name: "KB LMS B" })
        .expect(201)
    ).body.id;

    // Register staging environment and releases for prodA
    await api()
      .post("/projects/kb-erp-a/support-product/environments")
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        environment: "staging",
        allowed_origins: ["https://app.example.com"],
        identity_verification_secret_ref: "env:AIDEV_SECRET_SUPPORT_KB_STG",
      })
      .expect(201);

    for (const ver of ["1.2.0", "1.4.0", "1.5.0-rc.1", "1.5.0"]) {
      await api()
        .post("/projects/kb-erp-a/support-product/environments/staging/releases")
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .send({
          release_version: ver,
          target_sha: "a".repeat(40),
          deployed_at: "2026-12-07T08:00:00Z",
        })
        .expect(201);
    }
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    // Clear draft docs first, then bypass nothing — reset only test-created KB docs via clean table setup
    // Note: approved/archived docs cannot be deleted due to immutability trigger, so tests create distinct doc_keys
    await pool.query("DELETE FROM support_kb_documents WHERE status = 'draft'");
  });

  async function createAndMaybeApprove(
    who: string,
    productId: string,
    payload: {
      doc_key: string;
      title: string;
      body_markdown: string;
      min_release_version?: string | null;
      max_release_version?: string | null;
    },
    approve = true,
  ): Promise<SupportKbDocument> {
    const createRes = await api()
      .post(`/support/products/${productId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as(who))
      .send(payload)
      .expect(201);
    if (!approve) return createRes.body;
    const approveRes = await api()
      .post(`/support/products/${productId}/kb/documents/${createRes.body.id}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as(who))
      .expect(200);
    return approveRes.body;
  }

  it("blocks cross-tenant and cross-product retrieval and returns 404 on cross-org admin routes", async () => {
    await createAndMaybeApprove("admin_b", prodBId, {
      doc_key: "secret-tenant-b-guide",
      title: "Tài liệu Test 01 Org B",
      body_markdown: "Hướng dẫn cấu hình crossblocktoken độc quyền của Org B.",
    });

    await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "erp-only-guide",
      title: "Tài liệu Test 01 ERP A",
      body_markdown: "Hướng dẫn sử dụng tính năng erpuniquetoken trong sản phẩm ERP A.",
    });

    // Cross-tenant retrieval from Org A against prodB or prodA yields 0 results for Org B doc
    const crossTenantDirect = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodBId,
      releaseVersion: null,
      verified: false,
      query: "crossblocktoken",
    });
    expect(crossTenantDirect).toEqual([]);

    const crossTenantOnProdA = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: false,
      query: "crossblocktoken",
    });
    expect(crossTenantOnProdA).toEqual([]);

    // Same-org cross-product retrieval (prodA2 has no erpuniquetoken doc) yields 0 results
    const crossProduct = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodA2Id,
      releaseVersion: null,
      verified: false,
      query: "erpuniquetoken",
    });
    expect(crossProduct).toEqual([]);

    // Sanity: Org B itself CAN retrieve its own doc
    const orgBOwn = await kbRetrieval.search({
      orgId: orgBId,
      productId: prodBId,
      releaseVersion: null,
      verified: false,
      query: "crossblocktoken",
    });
    expect(orgBOwn).toHaveLength(1);
    expect(orgBOwn[0]!.doc_key).toBe("secret-tenant-b-guide");

    // Cross-org admin API routes return 404
    await api().get(`/support/products/${prodBId}/kb/documents`).set("Origin", ORIGIN).set("Cookie", as("admin_a")).expect(404);
    await api()
      .post(`/support/products/${prodBId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({ doc_key: "probe", title: "Probe", body_markdown: "Probe body" })
      .expect(404);
    await api()
      .post(`/support/products/${prodBId}/kb/documents/${orgBOwn[0]!.document_id}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(404);
    await api()
      .post(`/support/products/${prodBId}/kb/documents/${orgBOwn[0]!.document_id}/archive`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(404);
    await api()
      .get(`/support/products/${prodBId}/kb/search?q=crossblocktoken`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(404);
  });

  it("enforces version applicability (verified=false vs verified=true boundaries) and matches pure isDocApplicable", async () => {
    const unversioned = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "ver-unbounded",
      title: "Tài liệu chung versiontest",
      body_markdown: "Áp dụng cho mọi phiên bản với từ khoá versiontest.",
    });
    const bounded = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "ver-bounded",
      title: "Tài liệu 1.2-1.5 versiontest",
      body_markdown: "Chỉ áp dụng từ 1.2.0 đến 1.5.0 với từ khoá versiontest.",
      min_release_version: "1.2.0",
      max_release_version: "1.5.0",
    });
    const preOnly = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "ver-prerelease",
      title: "Tài liệu pre-release versiontest",
      body_markdown: "Chỉ áp dụng từ 1.5.0-rc.1 đến 1.5.0 với từ khoá versiontest.",
      min_release_version: "1.5.0-rc.1",
      max_release_version: "1.5.0",
    });
    const v2Only = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "ver-v2",
      title: "Tài liệu 2.0 versiontest",
      body_markdown: "Chỉ áp dụng từ 2.0.0 trở lên với từ khoá versiontest.",
      min_release_version: "2.0.0",
      max_release_version: null,
    });

    const corpus = [unversioned, bounded, preOnly, v2Only];

    // 1. verified=false -> ONLY unversioned
    const unverifiedRes = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: "1.4.0",
      verified: false,
      query: "versiontest",
      limit: 10,
    });
    expect(unverifiedRes.map((r) => r.document_id)).toEqual([unversioned.id]);

    // 2. releaseVersion=null even if verified=true -> ONLY unversioned
    const nullVerRes = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: true,
      query: "versiontest",
      limit: 10,
    });
    expect(nullVerRes.map((r) => r.document_id)).toEqual([unversioned.id]);

    // 3. verified=true at boundary 1.2.0, 1.5.0-rc.1, 1.5.0, and outside 1.5.1
    const contexts = [
      { release_version: "1.1.0", verified: true },
      { release_version: "1.2.0", verified: true },
      { release_version: "1.4.0", verified: true },
      { release_version: "1.5.0-rc.1", verified: true },
      { release_version: "1.5.0", verified: true },
      { release_version: "1.5.1", verified: true },
      { release_version: "1.4.0", verified: false },
      { release_version: null, verified: true },
    ];

    for (const ctx of contexts) {
      const actualIds = (
        await kbRetrieval.search({
          orgId: orgAId,
          productId: prodAId,
          releaseVersion: ctx.release_version,
          verified: ctx.verified,
          query: "versiontest",
          limit: 10,
        })
      )
        .map((r) => r.document_id)
        .sort();

      // Compare against SQL approved-only rows + pure isDocApplicable
      const sqlApproved = await pool.query<{
        id: string;
        min_release_version: string | null;
        max_release_version: string | null;
      }>(
        `SELECT id, min_release_version, max_release_version
           FROM support_kb_documents
          WHERE org_id = $1 AND product_id = $2 AND status = 'approved' AND doc_key LIKE 'ver-%'`,
        [orgAId, prodAId],
      );
      const expectedIds = sqlApproved.rows
        .filter((d) => isDocApplicable(d, ctx))
        .map((d) => d.id)
        .sort();

      expect(actualIds).toEqual(expectedIds);
      expect(corpus.filter((d) => isDocApplicable(d, ctx)).map((d) => d.id).sort()).toEqual(actualIds);
    }

    // Admin search preview resolves release_version against staging releases
    const previewVerified = await api()
      .get(`/support/products/${prodAId}/kb/search?q=versiontest&environment=staging&release_version=1.5.0-rc.1`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(previewVerified.body.release_version).toBe("1.5.0-rc.1");
    expect(previewVerified.body.release_version_verified).toBe(true);
    expect(previewVerified.body.items.map((x: { doc_key: string }) => x.doc_key).sort()).toEqual([
      "ver-bounded",
      "ver-prerelease",
      "ver-unbounded",
    ]);

    const previewUnverified = await api()
      .get(`/support/products/${prodAId}/kb/search?q=versiontest&environment=staging&release_version=9.9.9`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(previewUnverified.body.release_version).toBe("9.9.9");
    expect(previewUnverified.body.release_version_verified).toBe(false);
    expect(previewUnverified.body.items.map((x: { doc_key: string }) => x.doc_key)).toEqual(["ver-unbounded"]);
  });

  it("never returns draft or archived docs, cites content_sha256 + revision, and records audit on approve/archive", async () => {
    const draftDoc = await createAndMaybeApprove(
      "admin_a",
      prodAId,
      {
        doc_key: "status-draft",
        title: "Draft statustoken",
        body_markdown: "Nội dung nháp statustoken chưa duyệt.",
      },
      false,
    );

    const rev1 = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "status-cycle",
      title: "Approved rev1 statustoken",
      body_markdown: "Nội dung statustoken đã duyệt bản 1.",
    });

    // Cannot approve an already approved doc
    await api()
      .post(`/support/products/${prodAId}/kb/documents/${rev1.id}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(409);

    // Cannot archive a draft doc
    await api()
      .post(`/support/products/${prodAId}/kb/documents/${draftDoc.id}/archive`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(409);

    // Search returns only rev1 (approved), NOT draftDoc, with required citation fields
    const hits1 = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: false,
      query: "statustoken",
    });
    expect(hits1).toHaveLength(1);
    expect(hits1[0]).toEqual({
      document_id: rev1.id,
      doc_key: "status-cycle",
      revision: 1,
      title: "Approved rev1 statustoken",
      content_sha256: computeKbContentSha256("Approved rev1 statustoken", "Nội dung statustoken đã duyệt bản 1."),
      snippet: expect.stringContaining("**statustoken**"),
    });
    expect(hits1[0]!.snippet).not.toMatch(/<\/?b>/i);

    // Create revision 2 (draft) while rev1 is approved -> list defaults to latest revision per doc_key
    const rev2 = await createAndMaybeApprove(
      "admin_a",
      prodAId,
      {
        doc_key: "status-cycle",
        title: "Draft rev2 statustoken",
        body_markdown: "Nội dung statustoken bản 2 đang soạn.",
      },
      false,
    );
    expect(rev2.revision).toBe(2);
    expect(rev2.status).toBe("draft");

    const latestList = await api()
      .get(`/support/products/${prodAId}/kb/documents?doc_key=status-cycle`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(latestList.body.items).toHaveLength(1);
    expect(latestList.body.items[0].revision).toBe(2);

    const approvedList = await api()
      .get(`/support/products/${prodAId}/kb/documents?doc_key=status-cycle&status=approved`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(approvedList.body.items).toHaveLength(1);
    expect(approvedList.body.items[0].revision).toBe(1);

    // Archive rev1 -> no longer appears in search
    const archivedRes = await api()
      .post(`/support/products/${prodAId}/kb/documents/${rev1.id}/archive`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);
    expect(archivedRes.body.status).toBe("archived");

    const hitsAfterArchive = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: false,
      query: "statustoken",
    });
    expect(hitsAfterArchive).toEqual([]);

    // Verify audit events for approve & archive with org_id and numeric actor_github_user_id
    const auditRes = await pool.query<{ action: string; actor_github_user_id: string; org_id: string }>(
      `SELECT action, actor_github_user_id, org_id
         FROM audit_events
        WHERE target_type = 'support_kb_document' AND target_id = $1
        ORDER BY id ASC`,
      [rev1.id],
    );
    expect(auditRes.rows.map((r) => r.action)).toEqual([
      "support_kb_document.created",
      "support_kb_document.approved",
      "support_kb_document.archived",
    ]);
    for (const row of auditRes.rows) {
      expect(row.org_id).toBe(orgAId);
      expect(Number(row.actor_github_user_id)).toBe(900000021);
    }
  });

  it("handles injection payloads, special characters, empty queries, and 500-char queries safely without 500", async () => {
    const weirdQueries = [
      "",
      "   ",
      "&|!:*()",
      "'; DROP TABLE support_kb_documents; --",
      "\"unclosed quote ' and (parens)",
      "a".repeat(500),
    ];

    for (const q of weirdQueries) {
      const res = await api()
        .get(`/support/products/${prodAId}/kb/search`)
        .query({ q })
        .set("Origin", ORIGIN)
        .set("Cookie", as("admin_a"))
        .expect(200);
      expect(res.body.items).toEqual([]);
    }

    // > 500 chars rejected with 422
    await api()
      .get(`/support/products/${prodAId}/kb/search`)
      .query({ q: "a".repeat(501) })
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(422);

    // Verify table still exists and has rows
    const countRes = await pool.query<{ cnt: string }>("SELECT count(*)::text AS cnt FROM support_kb_documents");
    expect(Number(countRes.rows[0]!.cnt)).toBeGreaterThan(0);
  });

  it("rejects sensitive content (token or email) with 422 kb_content_contains_sensitive_data and inserts nothing", async () => {
    const beforeCount = Number(
      (await pool.query<{ cnt: string }>("SELECT count(*)::text AS cnt FROM support_kb_documents")).rows[0]!.cnt,
    );
    const runtimeFakeToken = ["gh", "p_"].join("") + "a".repeat(24);

    const tokenRes = await api()
      .post(`/support/products/${prodAId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        doc_key: "bad-token-doc",
        title: "Tài liệu Test 01",
        body_markdown: `Không được phép lưu ${runtimeFakeToken} vào KB.`,
      })
      .expect(422);
    expect(tokenRes.body.message).toBe("kb_content_contains_sensitive_data");

    const emailRes = await api()
      .post(`/support/products/${prodAId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .send({
        doc_key: "bad-email-doc",
        title: "Tài liệu Test 01",
        body_markdown: "Liên hệ x@example.com để được hỗ trợ.",
      })
      .expect(422);
    expect(emailRes.body.message).toBe("kb_content_contains_sensitive_data");

    const afterCount = Number(
      (await pool.query<{ cnt: string }>("SELECT count(*)::text AS cnt FROM support_kb_documents")).rows[0]!.cnt,
    );
    expect(afterCount).toBe(beforeCount);
  });

  it("enforces RBAC: viewer can read and search but gets 403 on create/approve/archive", async () => {
    const doc = await createAndMaybeApprove(
      "admin_a",
      prodAId,
      {
        doc_key: "rbac-check-doc",
        title: "Tài liệu RBAC",
        body_markdown: "Nội dung kiểm tra phân quyền viewer.",
      },
      false,
    );

    // viewer can list and search
    await api()
      .get(`/support/products/${prodAId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewer_a"))
      .expect(200);
    await api()
      .get(`/support/products/${prodAId}/kb/search?q=viewer`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("viewer_a"))
      .expect(200);

    // viewer and maintainer cannot create/approve/archive
    for (const actor of ["viewer_a", "maintainer_a"] as const) {
      await api()
        .post(`/support/products/${prodAId}/kb/documents`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .send({ doc_key: "forbidden-doc", title: "Forbidden", body_markdown: "Body" })
        .expect(403);
      await api()
        .post(`/support/products/${prodAId}/kb/documents/${doc.id}/approve`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .expect(403);
      await api()
        .post(`/support/products/${prodAId}/kb/documents/${doc.id}/archive`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(actor))
        .expect(403);
    }

    // project_member cannot read or write KB
    await api()
      .get(`/support/products/${prodAId}/kb/documents`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("pm_a"))
      .expect(403);
    await api()
      .get(`/support/products/${prodAId}/kb/search?q=viewer`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("pm_a"))
      .expect(403);
  });

  it("approving a newer revision supersedes older approved revisions; older drafts cannot be approved afterwards", async () => {
    const rev1 = await createAndMaybeApprove("admin_a", prodAId, {
      doc_key: "supersede-cycle",
      title: "Supersede rev1 supersedetoken",
      body_markdown: "Nội dung supersedetoken bản 1.",
    });
    const rev2Draft = await createAndMaybeApprove(
      "admin_a",
      prodAId,
      {
        doc_key: "supersede-cycle",
        title: "Supersede rev2 supersedetoken",
        body_markdown: "Nội dung supersedetoken bản 2.",
      },
      false,
    );
    const rev3Draft = await createAndMaybeApprove(
      "admin_a",
      prodAId,
      {
        doc_key: "supersede-cycle",
        title: "Supersede rev3 supersedetoken",
        body_markdown: "Nội dung supersedetoken bản 3.",
      },
      false,
    );

    // Approve rev3 -> rev1 archived automatically, only rev3 cited.
    await api()
      .post(`/support/products/${prodAId}/kb/documents/${rev3Draft.id}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(200);

    const hits = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: false,
      query: "supersedetoken",
    });
    expect(hits.map((h) => h.revision)).toEqual([3]);

    const rev1Row = await pool.query<{ status: string }>(
      "SELECT status FROM support_kb_documents WHERE id = $1",
      [rev1.id],
    );
    expect(rev1Row.rows[0]!.status).toBe("archived");

    // Approving the older rev2 draft now must be rejected and must not change citations.
    const stale = await api()
      .post(`/support/products/${prodAId}/kb/documents/${rev2Draft.id}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a"))
      .expect(409);
    expect(stale.body.message).toBe("kb_document_superseded");
    const hitsAfter = await kbRetrieval.search({
      orgId: orgAId,
      productId: prodAId,
      releaseVersion: null,
      verified: false,
      query: "supersedetoken",
    });
    expect(hitsAfter.map((h) => h.revision)).toEqual([3]);

    const audit = await pool.query<{ metadata: { supersededDocumentIds?: string[] } }>(
      `SELECT metadata FROM audit_events
        WHERE target_type = 'support_kb_document' AND target_id = $1
          AND action = 'support_kb_document.approved'`,
      [rev3Draft.id],
    );
    expect(audit.rows[0]!.metadata.supersededDocumentIds).toEqual([rev1.id]);
  });
});
