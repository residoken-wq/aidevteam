import {
  computeKbContentSha256,
  KB_FEEDBACK_EXCERPT_MAX_CHARS,
  SupportAdminTicketDetailSchema,
  SupportTicketStatusFeedbackResponseSchema,
} from "@aidevteam/contracts";
import { grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/bootstrap";
import { SupportTicketsService } from "../../src/support/tickets/support-tickets.service";
import {
  ABUSE_ORIGIN,
  assertNoInfoLeak,
  createAbuseTestPool,
  createSessionToken,
  ensureFakeAbuseUser,
  noopGithubClient,
  sessionCookieHeader,
} from "../abuse-helpers";
import { testConfig } from "../helpers";

/**
 * P10-01C: Abuse & security regression tests for 0.9.1/0.9.2 CSKH endpoints:
 * - support/products/:id/kb/proposals (POST, GET, GET :proposalId, POST :proposalId/approve, POST :proposalId/reject)
 * - support/products/:id/tickets/:ticketId/duplicate-of (PUT, DELETE)
 * - support/products/:id/tickets/:ticketId/status-feedback/publish (POST)
 */
const PAYLOAD_MAX_MS = 2000;
const EVIL_ORIGIN = "https://evil.example.com";
const ORG_B_SECRET_TITLE = "ORG_B_CONFIDENTIAL_TICKET_MARKER";
const ORG_B_SECRET_EXCERPT = "ORG_B_CONFIDENTIAL_EXCERPT_MARKER";

let pool: Pool;
let app: INestApplication;
let ticketsService: SupportTicketsService;

const tokens: Record<string, string> = {};
const userIds: Record<string, string> = {};

let orgAId = "";
let orgBId = "";
let prodAId = "";
let prodA2Id = "";
let prodBId = "";
let ticketA1Id = "";
let ticketA2Id = "";
let ticketAOtherProdId = "";
let ticketB1Id = "";
let kbDocAId = "";
let kbDocBId = "";
let propBId = "";

const as = (who: string) => sessionCookieHeader(tokens[who]!);
const api = () => request(app.getHttpServer());

const proposalsUrl = (pid: string) => `/support/products/${pid}/kb/proposals`;
const proposalUrl = (pid: string, propId: string) => `/support/products/${pid}/kb/proposals/${propId}`;
const approveUrl = (pid: string, propId: string) => `/support/products/${pid}/kb/proposals/${propId}/approve`;
const rejectUrl = (pid: string, propId: string) => `/support/products/${pid}/kb/proposals/${propId}/reject`;
const duplicateOfUrl = (pid: string, tid: string) => `/support/products/${pid}/tickets/${tid}/duplicate-of`;
const statusPublishUrl = (pid: string, tid: string) =>
  `/support/products/${pid}/tickets/${tid}/status-feedback/publish`;

beforeAll(async () => {
  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  // Fake users only (GitHub IDs 900000081+, test logins, @example.com)
  const actorDefs = [
    { key: "admin_a1", ghId: 900000081, login: "test-user-900000081", org: "org-test-a", role: "org_admin" as const },
    { key: "admin_a2", ghId: 900000082, login: "test-user-900000082", org: "org-test-a", role: "org_admin" as const },
    { key: "admin_a3", ghId: 900000083, login: "test-user-900000083", org: "org-test-a", role: "org_admin" as const },
    { key: "maintainer_a", ghId: 900000084, login: "test-user-900000084", org: "org-test-a", role: "maintainer" as const },
    { key: "viewer_a", ghId: 900000085, login: "test-user-900000085", org: "org-test-a", role: "viewer" as const },
    { key: "pm_a", ghId: 900000086, login: "test-user-900000086", org: "org-test-a", role: "project_member" as const },
    { key: "admin_b", ghId: 900000087, login: "test-user-900000087", org: "org-test-b", role: "org_admin" as const },
  ];

  for (const actor of actorDefs) {
    const { userId } = await ensureFakeAbuseUser(pool, actor.ghId, actor.login);
    userIds[actor.key] = userId;
    await grantRole(pool, actor.ghId, actor.org, actor.role);
    tokens[actor.key] = await createSessionToken(pool, actor.ghId, actor.org);
  }

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  const projA = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'abuse-092-proj-a', 'Học viên Test 01 Proj A') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  const projA2 = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'abuse-092-proj-a2', 'Học viên Test 01 Proj A2') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  const projB = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'abuse-092-proj-b', 'Học viên Test 01 Proj B') RETURNING id",
      [orgBId],
    )
  ).rows[0]!.id;

  prodAId = (
    await pool.query<{ id: string }>(
      "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'abuse-092-prod-a', 'Abuse 092 Prod A') RETURNING id",
      [orgAId, projA],
    )
  ).rows[0]!.id;
  prodA2Id = (
    await pool.query<{ id: string }>(
      "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'abuse-092-prod-a2', 'Abuse 092 Prod A2') RETURNING id",
      [orgAId, projA2],
    )
  ).rows[0]!.id;
  prodBId = (
    await pool.query<{ id: string }>(
      "INSERT INTO support_products (org_id, project_id, product_slug, display_name) VALUES ($1, $2, 'abuse-092-prod-b', 'Abuse 092 Prod B') RETURNING id",
      [orgBId, projB],
    )
  ).rows[0]!.id;

  const envA = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app.example.com'], 'pk_stg_abuse_092_a1', 'env:AIDEV_SECRET_ABUSE_092_A1') RETURNING id`,
      [orgAId, prodAId],
    )
  ).rows[0]!.id;
  const envA2 = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://app2.example.com'], 'pk_stg_abuse_092_a2', 'env:AIDEV_SECRET_ABUSE_092_A2') RETURNING id`,
      [orgAId, prodA2Id],
    )
  ).rows[0]!.id;
  const envB = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_product_environments (org_id, product_id, environment, allowed_origins, publishable_key_id, identity_verification_secret_ref)
       VALUES ($1, $2, 'staging', ARRAY['https://b.example.com'], 'pk_stg_abuse_092_b1', 'env:AIDEV_SECRET_ABUSE_092_B1') RETURNING id`,
      [orgBId, prodBId],
    )
  ).rows[0]!.id;

  const convA1 = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_test_a1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgAId, projA, envA, "a".repeat(64), createHash("sha256").update("tok-abuse-092-a1").digest()],
    )
  ).rows[0]!.id;
  const convA2 = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_test_a2', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgAId, projA, envA, "b".repeat(64), createHash("sha256").update("tok-abuse-092-a2").digest()],
    )
  ).rows[0]!.id;
  const convAOther = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_test_a3', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgAId, projA2, envA2, "c".repeat(64), createHash("sha256").update("tok-abuse-092-a3").digest()],
    )
  ).rows[0]!.id;
  const convB = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_conversations (org_id, project_id, product_env_id, tenant_hash, subject_ref, anonymous, sdk_version, token_hash, token_expires_at)
       VALUES ($1, $2, $3, $4, 'usr_test_b1', false, '1.0.0', $5, now() + interval '1 hour') RETURNING id`,
      [orgBId, projB, envB, "d".repeat(64), createHash("sha256").update("tok-abuse-092-b1").digest()],
    )
  ).rows[0]!.id;

  ticketA1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_test_a1', '1.0.0', 'bug', 'Học viên Test 01 ticket A1', 'Step 2 is missing on login screen') RETURNING id`,
      [orgAId, projA, prodAId, envA, convA1, "a".repeat(64)],
    )
  ).rows[0]!.id;
  ticketA2Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_test_a2', '1.0.0', 'bug', 'Học viên Test 02 ticket A2', 'Duplicate candidate ticket A2') RETURNING id`,
      [orgAId, projA, prodAId, envA, convA2, "b".repeat(64)],
    )
  ).rows[0]!.id;
  ticketAOtherProdId = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_test_a3', '1.0.0', 'bug', 'Other product ticket A2', 'Belongs to product A2') RETURNING id`,
      [orgAId, projA2, prodA2Id, envA2, convAOther, "c".repeat(64)],
    )
  ).rows[0]!.id;
  ticketB1Id = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_tickets (org_id, project_id, product_id, product_env_id, conversation_id, tenant_hash, end_user_ref, release_version, kind, title, description)
       VALUES ($1, $2, $3, $4, $5, $6, 'usr_test_b1', '1.0.0', 'bug', $7, 'Org B confidential details') RETURNING id`,
      [orgBId, projB, prodBId, envB, convB, "d".repeat(64), ORG_B_SECRET_TITLE],
    )
  ).rows[0]!.id;

  const shaA = computeKbContentSha256("Login Guide A", "Step 1: Open app.");
  kbDocAId = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by, approved_by, approved_at)
       VALUES ($1, $2, 'login-guide-a', 1, 'Login Guide A', 'Step 1: Open app.', $3, 'approved', 900000081, 900000082, now()) RETURNING id`,
      [orgAId, prodAId, shaA],
    )
  ).rows[0]!.id;

  const shaB = computeKbContentSha256("Login Guide B", "Step 1: Open B app.");
  kbDocBId = (
    await pool.query<{ id: string }>(
      `INSERT INTO support_kb_documents (org_id, product_id, doc_key, revision, title, body_markdown, content_sha256, status, created_by, approved_by, approved_at)
       VALUES ($1, $2, 'login-guide-b', 1, 'Login Guide B', 'Step 1: Open B app.', $3, 'approved', 900000087, 900000087, now()) RETURNING id`,
      [orgBId, prodBId, shaB],
    )
  ).rows[0]!.id;

  const baseSupportGateway = testConfig().supportGateway!;
  app = await createApp({
    pool,
    config: testConfig({ supportGateway: { ...baseSupportGateway, enabled: true } }),
    githubClient: noopGithubClient,
  });
  await app.init();
  ticketsService = app.get(SupportTicketsService);

  // Seed a real Org B proposal via API so cross-org tests hit a genuine persisted proposal UUID.
  const propBRes = await api()
    .post(proposalsUrl(prodBId))
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", as("admin_b"))
    .send({
      ticket_id: ticketB1Id,
      document_id: kbDocBId,
      kind: "missing_step",
      excerpt: ORG_B_SECRET_EXCERPT,
    })
    .expect(201);
  propBId = propBRes.body.id as string;
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
});

describe("P10-01C Group 1: KB proposals four-eyes, RBAC, CSRF & state machine (#296)", () => {
  it("blocks self-approve and self-reject (four-eyes) with 403 and preserves pending state + zero review audit", async () => {
    const createRes = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({
        ticket_id: ticketA1Id,
        document_id: kbDocAId,
        kind: "missing_step",
        excerpt: "Học viên Test 01 self-review test excerpt",
      })
      .expect(201);
    const propId = createRes.body.id as string;

    const selfApprove = await api()
      .post(approveUrl(prodAId, propId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .expect(403);
    expect(selfApprove.body.code).toBe("self_review_forbidden");
    assertNoInfoLeak(selfApprove);

    const selfReject = await api()
      .post(rejectUrl(prodAId, propId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .expect(403);
    expect(selfReject.body.code).toBe("self_review_forbidden");
    assertNoInfoLeak(selfReject);

    const rowRes = await pool.query<{
      status: string;
      reviewed_by_github_user_id: string | null;
      reviewed_at: Date | null;
    }>(
      "SELECT status, reviewed_by_github_user_id, reviewed_at FROM support_kb_edit_proposals WHERE id = $1",
      [propId],
    );
    expect(rowRes.rows[0]).toEqual({
      status: "pending",
      reviewed_by_github_user_id: null,
      reviewed_at: null,
    });

    const reviewAuditRes = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM audit_events
        WHERE target_id = $1 AND action IN ('support_kb_proposal.approved', 'support_kb_proposal.rejected')`,
      [propId],
    );
    expect(Number(reviewAuditRes.rows[0]!.count)).toBe(0);
  });

  it("blocks viewer, project_member, non-org_admin maintainer, unauthenticated, and missing/wrong Origin on KB proposal routes", async () => {
    const createRes = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({
        ticket_id: ticketA1Id,
        document_id: kbDocAId,
        kind: "unclear",
        excerpt: "Maintainer created proposal",
      })
      .expect(201);
    const propId = createRes.body.id as string;

    // Unauthenticated -> 401
    for (const req of [
      api().get(proposalsUrl(prodAId)),
      api().post(proposalsUrl(prodAId)).set("Origin", ABUSE_ORIGIN).send({}),
      api().get(proposalUrl(prodAId, propId)),
      api().post(approveUrl(prodAId, propId)).set("Origin", ABUSE_ORIGIN),
      api().post(rejectUrl(prodAId, propId)).set("Origin", ABUSE_ORIGIN),
    ]) {
      const res = await req;
      expect(res.status).toBe(401);
      assertNoInfoLeak(res);
    }

    // viewer & project_member -> 403 on all 5 routes
    for (const role of ["viewer_a", "pm_a"]) {
      for (const req of [
        api().get(proposalsUrl(prodAId)).set("Cookie", as(role)),
        api()
          .post(proposalsUrl(prodAId))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as(role))
          .send({ ticket_id: ticketA1Id, document_id: kbDocAId, kind: "missing_step" }),
        api().get(proposalUrl(prodAId, propId)).set("Cookie", as(role)),
        api().post(approveUrl(prodAId, propId)).set("Origin", ABUSE_ORIGIN).set("Cookie", as(role)),
        api().post(rejectUrl(prodAId, propId)).set("Origin", ABUSE_ORIGIN).set("Cookie", as(role)),
      ]) {
        const res = await req;
        expect(res.status, `role=${role}`).toBe(403);
        assertNoInfoLeak(res);
      }
    }

    // maintainer (not org_admin) -> 403 on approve & reject
    for (const url of [approveUrl(prodAId, propId), rejectUrl(prodAId, propId)]) {
      const res = await api().post(url).set("Origin", ABUSE_ORIGIN).set("Cookie", as("maintainer_a"));
      expect(res.status).toBe(403);
      assertNoInfoLeak(res);
    }

    // CSRF missing or wrong Origin -> 403 on state-changing routes
    for (const badOrigin of [undefined, EVIL_ORIGIN]) {
      for (const build of [
        () =>
          api()
            .post(proposalsUrl(prodAId))
            .set("Cookie", as("admin_a2"))
            .send({ ticket_id: ticketA1Id, document_id: kbDocAId, kind: "missing_step" }),
        () => api().post(approveUrl(prodAId, propId)).set("Cookie", as("admin_a2")),
        () => api().post(rejectUrl(prodAId, propId)).set("Cookie", as("admin_a2")),
      ]) {
        const req = build();
        if (badOrigin) req.set("Origin", badOrigin);
        const res = await req;
        expect(res.status).toBe(403);
        assertNoInfoLeak(res);
      }
    }

    const rowAfter = await pool.query<{ status: string }>(
      "SELECT status FROM support_kb_edit_proposals WHERE id = $1",
      [propId],
    );
    expect(rowAfter.rows[0]!.status).toBe("pending");
  });

  it("rejects double-approve and approve-after-reject with 409 without duplicate audit events", async () => {
    // Proposal 1: approve -> approve again -> reject
    const p1Res = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ ticket_id: ticketA1Id, document_id: kbDocAId, kind: "missing_step", excerpt: "Double approve test" })
      .expect(201);
    const p1Id = p1Res.body.id as string;

    const firstApprove = await api()
      .post(approveUrl(prodAId, p1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(200);
    expect(firstApprove.body.status).toBe("approved");

    const secondApproveSame = await api()
      .post(approveUrl(prodAId, p1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(409);
    expect(secondApproveSame.body.message).toBe("proposal_already_reviewed");
    assertNoInfoLeak(secondApproveSame);

    const secondApproveOther = await api()
      .post(approveUrl(prodAId, p1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a3"))
      .expect(409);
    expect(secondApproveOther.body.message).toBe("proposal_already_reviewed");

    const rejectAfterApprove = await api()
      .post(rejectUrl(prodAId, p1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(409);
    expect(rejectAfterApprove.body.message).toBe("proposal_already_reviewed");

    const p1Audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events
        WHERE target_id = $1 AND action IN ('support_kb_proposal.approved', 'support_kb_proposal.rejected')`,
      [p1Id],
    );
    expect(p1Audits.rows.map((r) => r.action)).toEqual(["support_kb_proposal.approved"]);

    // Proposal 2: reject -> approve after reject
    const p2Res = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ ticket_id: ticketA1Id, document_id: kbDocAId, kind: "unclear", excerpt: "Reject then approve test" })
      .expect(201);
    const p2Id = p2Res.body.id as string;

    const firstReject = await api()
      .post(rejectUrl(prodAId, p2Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a2"))
      .expect(200);
    expect(firstReject.body.status).toBe("rejected");

    const approveAfterReject = await api()
      .post(approveUrl(prodAId, p2Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a3"))
      .expect(409);
    expect(approveAfterReject.body.message).toBe("proposal_already_reviewed");
    assertNoInfoLeak(approveAfterReject);

    const p2Row = await pool.query<{ status: string }>(
      "SELECT status FROM support_kb_edit_proposals WHERE id = $1",
      [p2Id],
    );
    expect(p2Row.rows[0]!.status).toBe("rejected");

    const p2Audits = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events
        WHERE target_id = $1 AND action IN ('support_kb_proposal.approved', 'support_kb_proposal.rejected')`,
      [p2Id],
    );
    expect(p2Audits.rows.map((r) => r.action)).toEqual(["support_kb_proposal.rejected"]);
  });
});

describe("P10-01C Group 2: Cross-org isolation across proposals, duplicate-of, and status-feedback/publish", () => {
  it("returns 404 without leaking Org B data when Org A user accesses Org B proposals or tickets with real UUIDs", async () => {
    const crossOrgChecks: Array<{ label: string; promise: Promise<request.Response> }> = [
      {
        label: "GET Org B proposals",
        promise: api().get(proposalsUrl(prodBId)).set("Cookie", as("admin_a1")),
      },
      {
        label: "POST Org B proposals with Org B IDs",
        promise: api()
          .post(proposalsUrl(prodBId))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ ticket_id: ticketB1Id, document_id: kbDocBId, kind: "missing_step" }),
      },
      {
        label: "POST Org A proposals with Org B ticket_id",
        promise: api()
          .post(proposalsUrl(prodAId))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ ticket_id: ticketB1Id, document_id: kbDocAId, kind: "missing_step" }),
      },
      {
        label: "POST Org A proposals with Org B document_id",
        promise: api()
          .post(proposalsUrl(prodAId))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ ticket_id: ticketA1Id, document_id: kbDocBId, kind: "missing_step" }),
      },
      {
        label: "GET Org B proposal detail (Org B product)",
        promise: api().get(proposalUrl(prodBId, propBId)).set("Cookie", as("admin_a1")),
      },
      {
        label: "GET Org B proposal detail (Org A product)",
        promise: api().get(proposalUrl(prodAId, propBId)).set("Cookie", as("admin_a1")),
      },
      {
        label: "POST approve Org B proposal (Org B product)",
        promise: api().post(approveUrl(prodBId, propBId)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      },
      {
        label: "POST reject Org B proposal (Org A product)",
        promise: api().post(rejectUrl(prodAId, propBId)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      },
      {
        label: "PUT duplicate-of on Org B product/ticket",
        promise: api()
          .put(duplicateOfUrl(prodBId, ticketB1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ duplicateOfTicketId: ticketA1Id }),
      },
      {
        label: "PUT duplicate-of Org A ticket pointing to Org B ticket",
        promise: api()
          .put(duplicateOfUrl(prodAId, ticketA1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ duplicateOfTicketId: ticketB1Id }),
      },
      {
        label: "PUT duplicate-of Org B ticket under Org A product",
        promise: api()
          .put(duplicateOfUrl(prodAId, ticketB1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ duplicateOfTicketId: ticketA1Id }),
      },
      {
        label: "DELETE duplicate-of on Org B product/ticket",
        promise: api().delete(duplicateOfUrl(prodBId, ticketB1Id)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      },
      {
        label: "DELETE duplicate-of Org B ticket under Org A product",
        promise: api().delete(duplicateOfUrl(prodAId, ticketB1Id)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      },
      {
        label: "POST status-feedback/publish on Org B product/ticket",
        promise: api()
          .post(statusPublishUrl(prodBId, ticketB1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ locale: "en", messageKind: "acknowledged", expectedDraftSha256: "0".repeat(64) }),
      },
      {
        label: "POST status-feedback/publish Org B ticket under Org A product",
        promise: api()
          .post(statusPublishUrl(prodAId, ticketB1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ locale: "en", messageKind: "acknowledged", expectedDraftSha256: "0".repeat(64) }),
      },
    ];

    for (const check of crossOrgChecks) {
      const res = await check.promise;
      expect(res.status, check.label).toBe(404);
      assertNoInfoLeak(res, [ORG_B_SECRET_TITLE, ORG_B_SECRET_EXCERPT, "abuse-092-prod-b"]);
    }

    // Confirm Org B proposal was untouched by Org A attempts
    const propBAfter = await pool.query<{ status: string }>(
      "SELECT status FROM support_kb_edit_proposals WHERE id = $1",
      [propBId],
    );
    expect(propBAfter.rows[0]!.status).toBe("pending");
  });
});

describe("P10-01C Group 3: duplicate-of RBAC, second-layer permission, CSRF, target validation & cycles (#292)", () => {
  it("blocks viewer and project_member (403) and proves second-layer task:write check blocks support_ticket:read-only actors", async () => {
    for (const role of ["viewer_a", "pm_a"]) {
      const putRes = await api()
        .put(duplicateOfUrl(prodAId, ticketA1Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as(role))
        .send({ duplicateOfTicketId: ticketA2Id });
      expect(putRes.status, `PUT ${role}`).toBe(403);
      assertNoInfoLeak(putRes);

      const delRes = await api()
        .delete(duplicateOfUrl(prodAId, ticketA1Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as(role));
      expect(delRes.status, `DELETE ${role}`).toBe(403);
      assertNoInfoLeak(delRes);
    }

    // Second-layer check in SupportTicketsService: actor has support_ticket:read (passes controller guard)
    // but lacks task:write -> service must reject with ForbiddenException (403).
    const readOnlyTicketActor = {
      userId: userIds.maintainer_a!,
      githubUserId: 900000084,
      permissions: new Set(["support_ticket:read"] as const),
    };

    await expect(
      ticketsService.setDuplicateOf(orgAId, readOnlyTicketActor, prodAId, ticketA1Id, {
        duplicateOfTicketId: ticketA2Id,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      ticketsService.removeDuplicateOf(orgAId, readOnlyTicketActor, prodAId, ticketA1Id),
    ).rejects.toThrow(ForbiddenException);

    const rows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM support_ticket_duplicate_links WHERE ticket_id IN ($1, $2)",
      [ticketA1Id, ticketA2Id],
    );
    expect(Number(rows.rows[0]!.count)).toBe(0);
  });

  it("blocks missing/wrong Origin (403), self-link (400), cross-product (404), and cross-org (404) on duplicate-of", async () => {
    for (const badOrigin of [undefined, EVIL_ORIGIN]) {
      const putReq = api()
        .put(duplicateOfUrl(prodAId, ticketA1Id))
        .set("Cookie", as("admin_a1"))
        .send({ duplicateOfTicketId: ticketA2Id });
      if (badOrigin) putReq.set("Origin", badOrigin);
      const putRes = await putReq;
      expect(putRes.status).toBe(403);
      assertNoInfoLeak(putRes);

      const delReq = api().delete(duplicateOfUrl(prodAId, ticketA1Id)).set("Cookie", as("admin_a1"));
      if (badOrigin) delReq.set("Origin", badOrigin);
      const delRes = await delReq;
      expect(delRes.status).toBe(403);
      assertNoInfoLeak(delRes);
    }

    // Self-link -> 400
    const selfRes = await api()
      .put(duplicateOfUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ duplicateOfTicketId: ticketA1Id })
      .expect(400);
    expect(selfRes.body.message).toBe("cannot_link_ticket_to_self");
    assertNoInfoLeak(selfRes);

    // Cross-product (same org) -> 404
    const crossProdRes = await api()
      .put(duplicateOfUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ duplicateOfTicketId: ticketAOtherProdId })
      .expect(404);
    assertNoInfoLeak(crossProdRes);

    // Cross-org -> 404
    const crossOrgRes = await api()
      .put(duplicateOfUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ duplicateOfTicketId: ticketB1Id })
      .expect(404);
    assertNoInfoLeak(crossOrgRes, [ORG_B_SECRET_TITLE]);

    const rows = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM support_ticket_duplicate_links WHERE ticket_id = $1",
      [ticketA1Id],
    );
    expect(Number(rows.rows[0]!.count)).toBe(0);
  });

  it("handles circular duplicate-of chain A->B then B->A safely (current behavior: 200 without 500 or recursive hang)", async () => {
    // Current setDuplicateOf implementation checks self-link (A->A) but does not block 2-node cycles (A->B then B->A).
    // Verify it returns controlled status (200) and GET detail reads 1-hop links safely without infinite recursion.
    const abRes = await api()
      .put(duplicateOfUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ duplicateOfTicketId: ticketA2Id })
      .expect(200);
    expect(abRes.body.duplicateOf.id).toBe(ticketA2Id);

    const baRes = await api()
      .put(duplicateOfUrl(prodAId, ticketA2Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ duplicateOfTicketId: ticketA1Id });
    expect(baRes.status).toBe(200);
    expect(baRes.body.duplicateOf.id).toBe(ticketA1Id);
    assertNoInfoLeak(baRes);

    const start = Date.now();
    const [detailA1, detailA2] = await Promise.all([
      api().get(`/support/products/${prodAId}/tickets/${ticketA1Id}`).set("Cookie", as("admin_a1")).expect(200),
      api().get(`/support/products/${prodAId}/tickets/${ticketA2Id}`).set("Cookie", as("admin_a1")).expect(200),
    ]);
    expect(Date.now() - start).toBeLessThan(PAYLOAD_MAX_MS);

    const parsedA1 = SupportAdminTicketDetailSchema.parse(detailA1.body);
    const parsedA2 = SupportAdminTicketDetailSchema.parse(detailA2.body);
    expect(parsedA1.duplicateOf?.id).toBe(ticketA2Id);
    expect(parsedA1.duplicates.map((d) => d.id)).toEqual([ticketA2Id]);
    expect(parsedA2.duplicateOf?.id).toBe(ticketA1Id);
    expect(parsedA2.duplicates.map((d) => d.id)).toEqual([ticketA1Id]);

    // Cleanup links
    await api().delete(duplicateOfUrl(prodAId, ticketA1Id)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")).expect(200);
    await api().delete(duplicateOfUrl(prodAId, ticketA2Id)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")).expect(200);
  });
});

describe("P10-01C Group 4: status-feedback/publish RBAC, second-layer permission, CSRF & disabled gateway (#295)", () => {
  it("blocks viewer/project_member (403), missing/wrong Origin (403), and proves second-layer task:write check", async () => {
    const draft = SupportTicketStatusFeedbackResponseSchema.parse(
      (
        await api()
          .get(`/support/products/${prodAId}/tickets/${ticketA1Id}/status-feedback?locale=vi`)
          .set("Cookie", as("maintainer_a"))
          .expect(200)
      ).body,
    );
    const validBody = {
      locale: "vi",
      messageKind: draft.messageKind,
      expectedDraftSha256: draft.draftSha256,
    };

    const msgCountBefore = Number(
      (await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM support_messages")).rows[0]!.n,
    );

    // viewer & project_member -> 403
    for (const role of ["viewer_a", "pm_a"]) {
      const res = await api()
        .post(statusPublishUrl(prodAId, ticketA1Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as(role))
        .send(validBody);
      expect(res.status, `role=${role}`).toBe(403);
      assertNoInfoLeak(res);
    }

    // Second-layer check in SupportTicketsService: actor has support_ticket:read without task:write -> 403
    await expect(
      ticketsService.publishTicketStatusFeedback(
        orgAId,
        {
          userId: userIds.maintainer_a!,
          githubUserId: 900000084,
          permissions: new Set(["support_ticket:read"] as const),
        },
        prodAId,
        ticketA1Id,
        validBody,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Missing / wrong Origin -> 403
    for (const badOrigin of [undefined, EVIL_ORIGIN]) {
      const req = api().post(statusPublishUrl(prodAId, ticketA1Id)).set("Cookie", as("admin_a1")).send(validBody);
      if (badOrigin) req.set("Origin", badOrigin);
      const res = await req;
      expect(res.status).toBe(403);
      assertNoInfoLeak(res);
    }

    // Tampered draft hash -> 409; extra free-form fields -> 422
    const staleRes = await api()
      .post(statusPublishUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ ...validBody, expectedDraftSha256: "f".repeat(64) })
      .expect(409);
    expect(staleRes.body.message).toBe("draft_changed");
    assertNoInfoLeak(staleRes);

    const extraFieldRes = await api()
      .post(statusPublishUrl(prodAId, ticketA1Id))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({ ...validBody, subject: "Injected", body: "Injected" })
      .expect(422);
    assertNoInfoLeak(extraFieldRes);

    const msgCountAfter = Number(
      (await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM support_messages")).rows[0]!.n,
    );
    expect(msgCountAfter).toBe(msgCountBefore);
  });

  it("when supportGateway is disabled: sends zero external requests, keeps embed gateway at 404, and returns current status (201)", async () => {
    const baseSupportGateway = testConfig().supportGateway!;
    const appGatewayOff = await createApp({
      pool,
      config: testConfig({ supportGateway: { ...baseSupportGateway, enabled: false } }),
      githubClient: noopGithubClient,
    });
    await appGatewayOff.init();

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      // Widget gateway endpoints remain 404 when disabled
      await request(appGatewayOff.getHttpServer()).get("/support/embed/messages").expect(404);

      const draft = SupportTicketStatusFeedbackResponseSchema.parse(
        (
          await request(appGatewayOff.getHttpServer())
            .get(`/support/products/${prodAId}/tickets/${ticketA2Id}/status-feedback?locale=en`)
            .set("Cookie", as("maintainer_a"))
            .expect(200)
        ).body,
      );

      // Current code in SupportTicketsService does not gate publish on supportGateway.enabled:
      // it writes only to local DB (support_messages + audit_events) and makes zero outbound network calls.
      const res = await request(appGatewayOff.getHttpServer())
        .post(statusPublishUrl(prodAId, ticketA2Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("maintainer_a"))
        .send({
          locale: "en",
          messageKind: draft.messageKind,
          expectedDraftSha256: draft.draftSha256,
        });

      expect(res.status).toBe(201);
      expect(fetchSpy).not.toHaveBeenCalled();
      assertNoInfoLeak(res);
    } finally {
      fetchSpy.mockRestore();
      await appGatewayOff.close();
    }
  });
});

describe("P10-01C Group 5: Malicious payloads (non-UUID IDs, null bytes, 1 MB body, secret-like excerpt)", () => {
  it("rejects non-UUID IDs across all 8 routes with 4xx (never 500, no info leak)", async () => {
    const badIds = ["not-a-uuid", "12345", "' OR '1'='1", "../../etc/passwd"];

    for (const bad of badIds) {
      const enc = encodeURIComponent(bad);
      const responses = await Promise.all([
        api().get(proposalsUrl(enc)).set("Cookie", as("admin_a1")),
        api().get(`${proposalsUrl(prodAId)}?ticket_id=${enc}`).set("Cookie", as("admin_a1")),
        api()
          .post(proposalsUrl(enc))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ ticket_id: ticketA1Id, document_id: kbDocAId, kind: "missing_step" }),
        api()
          .post(proposalsUrl(prodAId))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ ticket_id: bad, document_id: bad, kind: "missing_step" }),
        api().get(proposalUrl(prodAId, enc)).set("Cookie", as("admin_a1")),
        api().post(approveUrl(prodAId, enc)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
        api().post(rejectUrl(prodAId, enc)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
        api()
          .put(duplicateOfUrl(prodAId, enc))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ duplicateOfTicketId: ticketA2Id }),
        api()
          .put(duplicateOfUrl(prodAId, ticketA1Id))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ duplicateOfTicketId: bad }),
        api().delete(duplicateOfUrl(prodAId, enc)).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
        api()
          .post(statusPublishUrl(prodAId, enc))
          .set("Origin", ABUSE_ORIGIN)
          .set("Cookie", as("admin_a1"))
          .send({ locale: "en", messageKind: "acknowledged", expectedDraftSha256: "0".repeat(64) }),
      ]);

      for (const res of responses) {
        expect(res.status, `bad=${bad}`).toBeGreaterThanOrEqual(400);
        expect(res.status, `bad=${bad}`).toBeLessThan(500);
        assertNoInfoLeak(res);
      }
    }
  });

  it("rejects null bytes in path, query, and JSON body with 4xx (never 500)", async () => {
    const nullRequests: Array<Promise<request.Response>> = [
      api().get(proposalsUrl("foo%00bar")).set("Cookie", as("admin_a1")),
      api().get(`${proposalsUrl(prodAId)}?status=pending%00`).set("Cookie", as("admin_a1")),
      api().get(proposalUrl(prodAId, "foo%00bar")).set("Cookie", as("admin_a1")),
      api().post(approveUrl(prodAId, "foo%00bar")).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      api().post(rejectUrl(prodAId, "foo%00bar")).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      api()
        .post(proposalsUrl(prodAId))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("admin_a1"))
        .send({
          ticket_id: ticketA1Id,
          document_id: kbDocAId,
          kind: "missing_step",
          excerpt: "Bad\u0000excerpt",
        }),
      api()
        .put(duplicateOfUrl(prodAId, "foo%00bar"))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("admin_a1"))
        .send({ duplicateOfTicketId: ticketA2Id }),
      api()
        .put(duplicateOfUrl(prodAId, ticketA1Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("admin_a1"))
        .send({ duplicateOfTicketId: `${ticketA2Id}\u0000` }),
      api().delete(duplicateOfUrl(prodAId, "foo%00bar")).set("Origin", ABUSE_ORIGIN).set("Cookie", as("admin_a1")),
      api()
        .post(statusPublishUrl(prodAId, "foo%00bar"))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("admin_a1"))
        .send({ locale: "en", messageKind: "acknowledged", expectedDraftSha256: "0".repeat(64) }),
      api()
        .post(statusPublishUrl(prodAId, ticketA1Id))
        .set("Origin", ABUSE_ORIGIN)
        .set("Cookie", as("admin_a1"))
        .send({
          locale: "en\u0000",
          messageKind: "acknowledged",
          expectedDraftSha256: "0".repeat(64),
        }),
    ];

    const results = await Promise.all(nullRequests);
    for (const res of results) {
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      assertNoInfoLeak(res);
    }
  });

  it("rejects 1 MB string in KB proposal body (413) and overlong excerpt under 100 KiB (422) cleanly without 500", async () => {
    const start1Mb = Date.now();
    const res1Mb = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({
        ticket_id: ticketA1Id,
        document_id: kbDocAId,
        kind: "missing_step",
        excerpt: "x".repeat(1024 * 1024),
      });
    expect(Date.now() - start1Mb).toBeLessThan(PAYLOAD_MAX_MS);
    expect(res1Mb.status).toBe(413);
    assertNoInfoLeak(res1Mb);

    const startOverMax = Date.now();
    const resOverMax = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("admin_a1"))
      .send({
        ticket_id: ticketA1Id,
        document_id: kbDocAId,
        kind: "missing_step",
        excerpt: "x".repeat(KB_FEEDBACK_EXCERPT_MAX_CHARS + 500),
      });
    expect(Date.now() - startOverMax).toBeLessThan(PAYLOAD_MAX_MS);
    expect(resOverMax.status).toBe(422);
    assertNoInfoLeak(resOverMax);

    const badQueries = await Promise.all([
      api().get(`${proposalsUrl(prodAId)}?limit=-1`).set("Cookie", as("admin_a1")),
      api().get(`${proposalsUrl(prodAId)}?limit=999999`).set("Cookie", as("admin_a1")),
      api().get(`${proposalsUrl(prodAId)}?offset=-5`).set("Cookie", as("admin_a1")),
    ]);
    for (const qRes of badQueries) {
      expect(qRes.status).toBe(422);
      assertNoInfoLeak(qRes);
    }
  });

  it("rejects secret-like token in KB proposal excerpt (422) without leaking secret in response or audit", async () => {
    // Constructed at runtime to avoid literal token strings in repository history.
    const fakeSecret = ["gh", "p_"].join("") + "A1b2C3d4E5f6G7h8I9j0K1l2";
    const res = await api()
      .post(proposalsUrl(prodAId))
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", as("maintainer_a"))
      .send({
        ticket_id: ticketA1Id,
        document_id: kbDocAId,
        kind: "missing_step",
        excerpt: `Use token ${fakeSecret} here`,
      })
      .expect(422);
    expect(res.body.reason).toBe("secret_like_content");
    assertNoInfoLeak(res, [fakeSecret]);

    const auditRes = await pool.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events
        WHERE org_id = $1 AND action = 'support_kb_proposal.rejected_input'
        ORDER BY id DESC LIMIT 1`,
      [orgAId],
    );
    expect(JSON.stringify(auditRes.rows)).not.toContain(fakeSecret);
  });
});
