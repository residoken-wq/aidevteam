import type { INestApplication } from "@nestjs/common";
import { grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GithubOAuthError, type GithubIdentity, type GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { OAUTH_STATE_COOKIE, SESSION_COOKIE } from "../../src/cookies";
import {
  ABUSE_ORIGIN,
  assertNoInfoLeak,
  createAbuseTestPool,
  createSessionToken,
  extractCookieValue,
  extractSetCookieLine,
  sessionCookieHeader,
} from "../abuse-helpers";
import { testConfig } from "../helpers";

/**
 * P10-01A Group 1 (Session & CSRF) and Group 2 (OAuth) abuse tests.
 * Covers cases NOT already covered in auth.test.ts / authz-matrix.test.ts.
 */
class AbuseFakeGithub implements GithubOAuthClient {
  identities = new Map<string, GithubIdentity>();
  calls: Array<{ code: string; codeVerifier: string; redirectUri: string }> = [];

  async exchangeCodeForIdentity(input: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<GithubIdentity> {
    this.calls.push(input);
    const id = this.identities.get(input.code);
    if (!id) throw new GithubOAuthError("exchange_failed");
    return id;
  }
}

let pool: Pool;
let app: INestApplication;
const github = new AbuseFakeGithub();
let adminToken = "";
let projectSlug = "";
let taskNumber = 0;

beforeAll(async () => {
  pool = createAbuseTestPool(10);
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");

  github.identities.set("code-allowed-01", { id: 900000001, login: "test-user-01" });

  app = await createApp({ config: testConfig(), pool, githubClient: github });
  await app.init();

  adminToken = await createSessionToken(pool, 900000001, "org-test-a");
  projectSlug = "abuse-csrf-proj";

  const projRes = await request(app.getHttpServer())
    .post("/projects")
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ slug: projectSlug, name: "Abuse CSRF Project" })
    .expect(201);
  expect(projRes.body.slug).toBe(projectSlug);

  const taskRes = await request(app.getHttpServer())
    .post(`/projects/${projectSlug}/tasks`)
    .set("Origin", ABUSE_ORIGIN)
    .set("Cookie", sessionCookieHeader(adminToken))
    .send({ title: "Abuse CSRF Task", priority: "medium" })
    .expect(201);
  taskNumber = taskRes.body.number;
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  github.calls = [];
  await pool.query("DELETE FROM rate_limit_hits");
});

describe("Group 1: Session & CSRF abuse", () => {
  const maliciousOrigins = [
    { label: "missing Origin", origin: undefined },
    { label: "trailing slash", origin: `${ABUSE_ORIGIN}/` },
    { label: "prefix bypass", origin: `${ABUSE_ORIGIN}.evil.example.net` },
    { label: "different port", origin: `${ABUSE_ORIGIN}:8443` },
    { label: "http scheme downgrade", origin: "http://cc.example.com" },
    { label: "null origin", origin: "null" },
    { label: "uppercase origin", origin: ABUSE_ORIGIN.toUpperCase() },
  ];

  it("rejects POST, PATCH, PUT, and DELETE with missing/spoofed Origin or Referer-only bypass (403 + audited)", async () => {
    const mutatingEndpoints: Array<{ method: "post" | "patch" | "put" | "delete"; path: string; body: Record<string, unknown> }> = [
      { method: "post", path: "/projects", body: { slug: "csrf-should-fail", name: "CSRF Fail" } },
      { method: "patch", path: `/projects/${projectSlug}`, body: { name: "Tampered Name" } },
      {
        method: "put",
        path: `/projects/${projectSlug}/tasks/${taskNumber}/contract`,
        body: { goal: "tamper", acceptanceCriteria: ["x"], scope: { inScope: ["a"], outOfScope: [] } },
      },
      {
        method: "delete",
        path: "/org/members/roles",
        body: { githubUserId: 900000002, role: "viewer" },
      },
      { method: "post", path: "/auth/active-org", body: { orgSlug: "org-test-a" } },
    ];

    const beforeAudit = (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied' AND metadata->>'reason' = 'csrf_origin_mismatch'",
      )
    ).rows[0]!.n;

    let expectedAuditDelta = 0;
    for (const ep of mutatingEndpoints) {
      for (const { origin } of maliciousOrigins) {
        let req = request(app.getHttpServer())[ep.method](ep.path)
          .set("Cookie", sessionCookieHeader(adminToken))
          // Spoofed Referer must never satisfy the Origin check
          .set("Referer", `${ABUSE_ORIGIN}/projects`)
          .send(ep.body);
        if (origin !== undefined) {
          req = req.set("Origin", origin);
        }
        const res = await req.expect(403);
        assertNoInfoLeak(res);
        expectedAuditDelta += 1;
      }
    }

    const afterAudit = (
      await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM audit_events WHERE action = 'rbac.denied' AND metadata->>'reason' = 'csrf_origin_mismatch'",
      )
    ).rows[0]!.n;
    expect(afterAudit).toBe(beforeAudit + expectedAuditDelta);
  });

  it("sets __Host- cookie prefix with Path=/ and without Domain attribute on state and session cookies", async () => {
    const loginRes = await request(app.getHttpServer()).get("/auth/github/login").expect(302);
    const stateCookieLine = extractSetCookieLine(loginRes, OAUTH_STATE_COOKIE);
    expect(stateCookieLine).toMatch(/HttpOnly/i);
    expect(stateCookieLine).toMatch(/Secure/i);
    expect(stateCookieLine).toMatch(/SameSite=Lax/i);
    expect(stateCookieLine).toMatch(/Path=\//i);
    expect(stateCookieLine).not.toMatch(/;\s*Domain=/i);

    const state = extractCookieValue(loginRes, OAUTH_STATE_COOKIE)!;
    const cbRes = await request(app.getHttpServer())
      .get(`/auth/github/callback?code=code-allowed-01&state=${state}`)
      .set("Cookie", `${OAUTH_STATE_COOKIE}=${state}`)
      .expect(303);
    const sessionLine = extractSetCookieLine(cbRes, SESSION_COOKIE);
    expect(sessionLine).toMatch(/HttpOnly/i);
    expect(sessionLine).toMatch(/Secure/i);
    expect(sessionLine).toMatch(/SameSite=Lax/i);
    expect(sessionLine).toMatch(/Path=\//i);
    expect(sessionLine).not.toMatch(/;\s*Domain=/i);
  });

  it("immediately invalidates active sessions when user is disabled (revoked) or logged out on mutating routes", async () => {
    // Seed a temporary allowlisted user (900000010) and disable them mid-session
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES (900000010, 'fake') ON CONFLICT DO NOTHING");
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES (900000010, 'test-user-10') ON CONFLICT DO NOTHING");
    await grantRole(pool, 900000010, "org-test-a", "viewer");
    const tempToken = await createSessionToken(pool, 900000010, "org-test-a");

    await request(app.getHttpServer()).get("/auth/me").set("Cookie", sessionCookieHeader(tempToken)).expect(200);

    await pool.query("UPDATE users SET disabled_at = now() WHERE github_user_id = 900000010");
    const afterDisable = await request(app.getHttpServer())
      .get("/auth/me")
      .set("Cookie", sessionCookieHeader(tempToken))
      .expect(401);
    assertNoInfoLeak(afterDisable);

    const postAfterDisable = await request(app.getHttpServer())
      .post("/projects")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(tempToken))
      .send({ slug: "disabled-user-proj", name: "Should Fail" })
      .expect(401);
    assertNoInfoLeak(postAfterDisable);

    // Also verify logged-out session cannot access protected mutating routes even with valid Origin
    const tempToken2 = await createSessionToken(pool, 900000002, "org-test-a");
    await request(app.getHttpServer())
      .post("/auth/logout")
      .set("Origin", ABUSE_ORIGIN)
      .set("Cookie", sessionCookieHeader(tempToken2))
      .expect(303);

    await request(app.getHttpServer())
      .get("/projects")
      .set("Cookie", sessionCookieHeader(tempToken2))
      .expect(401);
  });

  it("rejects forged, malformed, non-__Host-, duplicate, and abnormal-length session cookies with 401 (never 500)", async () => {
    const abnormalCookieHeaders = [
      `${SESSION_COOKIE}=`,
      `${SESSION_COOKIE}=abc`,
      `${SESSION_COOKIE}=${"a".repeat(42)}`,
      `${SESSION_COOKIE}=${"a".repeat(44)}`,
      `${SESSION_COOKIE}=${"x".repeat(4096)}`,
      `${SESSION_COOKIE}=%ZZ%E0%A4%A`,
      `${SESSION_COOKIE}=abc%00def`,
      `${SESSION_COOKIE}=t%C3%A9st%F0%9F%98%80`,
      `${SESSION_COOKIE}=' OR '1'='1`,
      // Missing __Host- prefix must not be accepted
      `cc_session=${adminToken}`,
      // First-cookie-wins prevents cookie-tossing shadow bypass when forged cookie precedes valid one
      `${SESSION_COOKIE}=forged_first_value; ${SESSION_COOKIE}=${adminToken}`,
    ];

    for (const cookieHeader of abnormalCookieHeaders) {
      const res = await request(app.getHttpServer())
        .get("/auth/me")
        .set("Cookie", cookieHeader);
      expect(res.status, `cookie=${cookieHeader.slice(0, 40)}`).toBe(401);
      assertNoInfoLeak(res);
    }
  });
});

describe("Group 2: OAuth state, param validation, and open redirect abuse", () => {
  it("rejects missing, malformed, or duplicated state/code query params and provider error without calling GitHub", async () => {
    const loginRes = await request(app.getHttpServer()).get("/auth/github/login").expect(302);
    const validState = extractCookieValue(loginRes, OAUTH_STATE_COOKIE)!;

    // Missing state query parameter
    const missingState = await request(app.getHttpServer())
      .get("/auth/github/callback?code=code-allowed-01")
      .set("Cookie", `${OAUTH_STATE_COOKIE}=${validState}`)
      .expect(303);
    expect(missingState.headers.location).toBe("/login?error=state");

    // Malformed state query parameter (traversal / SQLi / null byte / overlength)
    for (const badState of ["../../etc/passwd", "' OR 1=1", "abc%00def", "s".repeat(257)]) {
      const r = await request(app.getHttpServer())
        .get(`/auth/github/callback?code=code-allowed-01&state=${encodeURIComponent(badState)}`)
        .set("Cookie", `${OAUTH_STATE_COOKIE}=${validState}`)
        .expect(303);
      expect(r.headers.location).toBe("/login?error=state");
    }

    // Duplicate state query param (Express parses as string[])
    const dupState = await request(app.getHttpServer())
      .get(`/auth/github/callback?code=code-allowed-01&state=${validState}&state=${validState}`)
      .set("Cookie", `${OAUTH_STATE_COOKIE}=${validState}`)
      .expect(303);
    expect(dupState.headers.location).toBe("/login?error=state");

    // Missing/malformed/duplicate code param with valid state
    for (const query of [
      `state=${validState}`,
      `state=${validState}&code=bad/code`,
      `state=${validState}&code=${"c".repeat(257)}`,
      `state=${validState}&code=code-allowed-01&code=code-allowed-01`,
    ]) {
      const r = await request(app.getHttpServer())
        .get(`/auth/github/callback?${query}`)
        .set("Cookie", `${OAUTH_STATE_COOKIE}=${validState}`)
        .expect(303);
      expect(r.headers.location).toBe("/login?error=failed");
    }

    // OAuth error parameter
    const errRes = await request(app.getHttpServer())
      .get(`/auth/github/callback?error=access_denied&state=${validState}`)
      .set("Cookie", `${OAUTH_STATE_COOKIE}=${validState}`)
      .expect(303);
    expect(errRes.headers.location).toBe("/login?error=failed");

    // POST to GET-only OAuth endpoints must not succeed
    await request(app.getHttpServer()).post("/auth/github/login").set("Origin", ABUSE_ORIGIN).expect(404);
    await request(app.getHttpServer()).post("/auth/github/callback").set("Origin", ABUSE_ORIGIN).expect(404);

    expect(github.calls).toHaveLength(0);
  });

  it("ignores external redirect/return_to/next/Host/X-Forwarded-Host parameters (no open redirect)", async () => {
    const loginRes = await request(app.getHttpServer())
      .get(
        "/auth/github/login?redirect=https://evil.example.net&return_to=//evil.example.net&next=https://evil.example.net&redirect_uri=https://evil.example.net/cb",
      )
      .set("Host", "evil.example.net")
      .set("X-Forwarded-Host", "evil.example.net")
      .set("X-Forwarded-Proto", "http")
      .expect(302);

    const authorizeLoc = new URL(loginRes.headers.location as string);
    expect(authorizeLoc.origin + authorizeLoc.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authorizeLoc.searchParams.get("redirect_uri")).toBe(`${ABUSE_ORIGIN}/auth/github/callback`);

    const state = extractCookieValue(loginRes, OAUTH_STATE_COOKIE)!;
    const cbRes = await request(app.getHttpServer())
      .get(
        `/auth/github/callback?code=code-allowed-01&state=${state}&redirect=https://evil.example.net&next=//evil.example.net&returnTo=https://evil.example.net`,
      )
      .set("Host", "evil.example.net")
      .set("X-Forwarded-Host", "evil.example.net")
      .set("Cookie", `${OAUTH_STATE_COOKIE}=${state}`)
      .expect(303);
    expect(cbRes.headers.location).toBe("/");

    const sessionToken = extractCookieValue(cbRes, SESSION_COOKIE)!;

    const orgSwitchRes = await request(app.getHttpServer())
      .post("/auth/active-org?redirect=https://evil.example.net&next=//evil.example.net")
      .set("Origin", ABUSE_ORIGIN)
      .set("Host", "evil.example.net")
      .set("X-Forwarded-Host", "evil.example.net")
      .set("Cookie", sessionCookieHeader(sessionToken))
      .send({ orgSlug: "org-test-a", redirect: "https://evil.example.net" })
      .expect(303);
    expect(orgSwitchRes.headers.location).toBe("/");

    const logoutRes = await request(app.getHttpServer())
      .post("/auth/logout?redirect=https://evil.example.net&return_to=//evil.example.net")
      .set("Origin", ABUSE_ORIGIN)
      .set("Host", "evil.example.net")
      .set("Cookie", sessionCookieHeader(sessionToken))
      .expect(303);
    expect(logoutRes.headers.location).toBe("/login");
  });
});
