import type { INestApplication } from "@nestjs/common";
import { computeKbContentSha256 } from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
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

describe("Support KB Edit Proposals (P9-06B)", { timeout: 30_000 }, () => {
  let pool: Pool;
  let app: INestApplication;

  const tokens: Record<string, string> = {};
  let orgAId = "";
  let orgBId = "";
  let prodAId = "";
  let prodA2Id = "";
  let prodBId = "";
  let ticketAId = "";
  let ticketA2Id = "";
  let kbDocAId = "";

  const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
  const api = () => request(app.getHttpServer());

  beforeAll(async () => {
    pool = testDbPool();
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    await migrateUp(pool);
    await seed(pool, { NODE_ENV: "test" });

    const testUsers = [
      900000041, // admin_a1
      900000042, // admin_a2
      900000043, // maintainer_a
      900000044, // viewer_a
      900000045, // project_member_a
      900000046, // admin_b
    ];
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

    await grantRole(pool, 900000041, "org-test-a", "org_admin");
    await grantRole(pool, 900000042, "org-test-a", "org_admin");
    await grantRole(pool, 900000043, "org-test-a", "maintainer");
    await grantRole(pool, 900000044, "org-test-a", "viewer");
    await grantRole(pool, 900000045, "org-test-a", "project_member");
    await grantRole(pool, 900000046, "org-test-b", "org_admin");

    tokens.admin_a1 = await sessionFor(pool, 900000041);
    tokens.admin_a2 = await sessionFor(pool, 900000042);
    tokens.maintainer_a = await sessionFor(pool, 900000043);
    tokens.viewer_a = await sessionFor(pool, 900000044);
    tokens.pm_a = await sessionFor(pool, 900000045);
    tokens.admin_b = await sessionFor(pool, 900000046);

    orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
    orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

    const projA = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kbp-proj-a', 'KBP Proj A') RETURNING id", [orgAId])).rows[0]!.id;
    const projA2 = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kbp-proj-a2', 'KBP Proj A2') RETURNING id", [orgAId])).rows[0]!.id;
    const projB = (await pool.query<{ id: string }>("INSERT INTO projects (org_id, slug, name) VALUES ($1, 'kbp-proj-b', 'KBP Proj B') RETURNING id", [orgBId])).rows[0]!.id;

    prodAId = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kbp-prod-a', 'KBP Prod A') RETURNING id", [orgAId, projA])).rows[0]!.id;
    prodA2Id = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kbp-prod-a2', 'KBP Prod A2') RETURNING id", [orgAId, projA2])).rows[0]!.id;
    prodBId = (await pool.query<{ id: string }>("INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'kbp-prod-b', 'KBP Prod B') RETURNING id", [orgBId, projB])).rows[0]!.id;

    const envA = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_kbp_org_a1', 'env:AIDEV_SECRET_KBP_A1') RETURNING id`,
      [orgAId, prodAId],
    )).rows[0]!.id;
    const envA2 = (await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app2.example.com'], 'pk_stg_kbp_org_a2', 'env:AIDEV_SECRET_KBP_A2') RETURNING id`,
      [orgAId, prodA2Id],
    )).rows[0]!.id;

    const tenantA = "a".repeat(64);
    const tenantA2 = "b".repeat(64);
    const convA = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr-a', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgAId, projA, envA, tenantA, createHash("sha256").update("tok-kbp-a").digest()],
    )).rows[0]!.id;
    const convA2 = (await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr-a2', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgAId, projA2, envA2, tenantA2, createHash("sha256").update("tok-kbp-a2").digest()],
    )).rows[0]!.id;

    ticketAId = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr-a', '1.0.0', 'bug', 'Missing login step', 'Please add step 2 to login guide') RETURNING id`,
      [orgAId, projA, prodAId, envA, convA, tenantA],
    )).rows[0]!.id;
    ticketA2Id = (await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr-a2', '1.0.0', 'bug', 'Other product ticket', 'Other product description') RETURNING id`,
      [orgAId, projA2, prodA2Id, envA2, convA2, tenantA2],
    )).rows[0]!.id;

    const sha1 = computeKbContentSha256("Login Guide", "Step 1: Open app.");
    kbDocAId = (await pool.query<{ id: string }>("INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by, approved_by, approved_at) VALUES ($1, $2, 'login-guide', 1, 'Login Guide', 'Step 1: Open app.', $3, 'approved', 900000041, 900000042, now()) RETURNING id", [orgAId, prodAId, sha1])).rows[0]!.id;

    app = await createApp({ pool, config: testConfig(), githubClient: noGithub });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it("enforces RBAC: viewer and project_member cannot read or create proposals; maintainer cannot review", async () => {
    for (const role of ["viewer_a", "pm_a"]) {
      await api().get(`/support/products/${prodAId}/kb/proposals`).set("Cookie", as(role)).expect(403);
      await api()
        .post(`/support/products/${prodAId}/kb/proposals`)
        .set("Origin", ORIGIN)
        .set("Cookie", as(role))
        .send({ ticket_id: ticketAId, document_id: kbDocAId, kind: "missing_step" })
        .expect(403);
    }

    const createRes = await api()
      .post(`/support/products/${prodAId}/kb/proposals`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ ticket_id: ticketAId, document_id: kbDocAId, kind: "missing_step" })
      .expect(201);

    const proposalId = createRes.body.id as string;
    expect(createRes.body.status).toBe("pending");
    expect(createRes.body.stale).toBe(false);
    expect(createRes.body.untrusted_feedback_excerpt).toContain("[BEGIN UNTRUSTED FEEDBACK");

    await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .expect(403);

    await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/reject`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .expect(403);
  });

  it("enforces four-eyes: creator cannot self-approve or self-reject; another org_admin can", async () => {
    const createRes = await api()
      .post(`/support/products/${prodAId}/kb/proposals`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ ticket_id: ticketAId, document_id: kbDocAId, kind: "unclear" })
      .expect(201);

    const proposalId = createRes.body.id as string;

    const selfApprove = await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a1"))
      .expect(403);
    expect(selfApprove.body.code).toBe("self_review_forbidden");

    const selfReject = await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/reject`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a1"))
      .expect(403);
    expect(selfReject.body.code).toBe("self_review_forbidden");

    const docCountBefore = Number(
      (await pool.query<{ count: string }>("SELECT count(*)::text FROM support_kb_documents WHERE product_id = $1", [prodAId])).rows[0]!.count,
    );

    const approveRes = await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(200);
    expect(approveRes.body.status).toBe("approved");
    expect(approveRes.body.reviewed_by_github_user_id).toBe(900000042);

    // Approving proposal does NOT auto-create or edit KB documents
    const docCountAfter = Number(
      (await pool.query<{ count: string }>("SELECT count(*)::text FROM support_kb_documents WHERE product_id = $1", [prodAId])).rows[0]!.count,
    );
    expect(docCountAfter).toBe(docCountBefore);

    // Approved record is immutable
    await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/reject`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(409);
  });

  it("rejects product_mismatch and secret_like_content with 422 without persisting or logging excerpt", async () => {
    const mismatch = await api()
      .post(`/support/products/${prodAId}/kb/proposals`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ ticket_id: ticketA2Id, document_id: kbDocAId, kind: "missing_step" })
      .expect(422);
    expect(mismatch.body.reason).toBe("product_mismatch");

    const fakeSecret = "ghp_" + "A1b2C3d4E5f6G7h8I9j0";
    const secretRes = await api()
      .post(`/support/products/${prodAId}/kb/proposals`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({
        ticket_id: ticketAId,
        document_id: kbDocAId,
        kind: "missing_step",
        excerpt: `Use token ${fakeSecret} to login`,
      })
      .expect(422);
    expect(secretRes.body.reason).toBe("secret_like_content");

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_kb_proposal.rejected_input'
        ORDER BY id DESC LIMIT 2`,
      [orgAId],
    );
    const serialized = JSON.stringify(auditRes.rows);
    expect(serialized).not.toContain(fakeSecret);
    expect(serialized).toContain("secret_like_content");
  });

  it("returns 404 for cross-org product and detects stale proposal when new KB revision is approved", async () => {
    await api().get(`/support/products/${prodBId}/kb/proposals`).set("Cookie", as("admin_a1")).expect(404);

    const created = await api()
      .post(`/support/products/${prodAId}/kb/proposals`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({ ticket_id: ticketAId, document_id: kbDocAId, kind: "outdated_step" })
      .expect(201);
    const proposalId = created.body.id as string;

    // Create & approve revision 2 of login-guide
    const sha2 = computeKbContentSha256("Login Guide v2", "Step 1: Open app. Step 2: Sign in.");
    await pool.query(
      `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by, approved_by, approved_at)
       VALUES ($1, $2, 'login-guide', 2, 'Login Guide v2', 'Step 1: Open app. Step 2: Sign in.', $3, 'approved', 900000041, 900000042, now())`,
      [orgAId, prodAId, sha2],
    );

    const detail = await api()
      .get(`/support/products/${prodAId}/kb/proposals/${proposalId}`)
      .set("Cookie", as("maintainer_a"))
      .expect(200);
    expect(detail.body.stale).toBe(true);

    const approveStale = await api()
      .post(`/support/products/${prodAId}/kb/proposals/${proposalId}/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(409);
    expect(approveStale.body.code).toBe("proposal_stale");
  });
});
