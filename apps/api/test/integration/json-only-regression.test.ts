import { type INestApplication } from "@nestjs/common";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { API_OPERATIONS } from "@aidevteam/contracts";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * P10-02D: JSON-only Content-Type regression over every mutating operation in API_OPERATIONS.
 *
 * jsonOnlyContentTypeMiddleware (F-05, PR #418) must answer 415 for any POST/PUT/PATCH/DELETE that carries a
 * non-JSON body, before auth, CSRF/Origin checks, body parsing or handlers run. The only non-JSON exception is
 * `POST /auth/active-org` with application/x-www-form-urlencoded.
 *
 * Actor: 900000001 = org_admin in org-test-a with a fresh step-up, so a request that slipped past the middleware
 * would reach a handler that is allowed to write.
 */

const ORIGIN = "https://cc.example.com";
const ADMIN_ID = 900000001;
const PROJECT_SLUG = "proj-json-only";
const UNSUPPORTED = { statusCode: 415, message: "unsupported_media_type" };
const EXPECTED_NON_JSON_ALLOWLIST = ["POST /auth/active-org"];

const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used in tests");
  },
};

type Method = "post" | "put" | "patch" | "delete";
interface MutatingOp {
  key: string;
  method: Method;
  path: string;
}

let pool: Pool;
let app: INestApplication;
let adminToken = "";
let taskNumber = 1;

const api = () => request(app.getHttpServer());
const adminCookie = () => `${SESSION_COOKIE}=${adminToken}`;

const MUTATING_OPS: MutatingOp[] = API_OPERATIONS.filter((op) => op.method !== "GET").map((op) => ({
  key: `${op.method} ${op.path}`,
  method: op.method.toLowerCase() as Method,
  path: op.path,
}));

/** Fill route params with real fixtures where they exist so a leaked request would hit a live resource. */
function concretePath(template: string): string {
  return template.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    switch (name) {
      case "slug":
      case "projectSlug":
        return PROJECT_SLUG;
      case "number":
        return String(taskNumber);
      case "orgSlug":
        return "org-test-a";
      case "prNumber":
        return "1";
      case "owner":
        return "example-owner";
      case "name":
        return "example-repo";
      case "env":
        return "staging";
      default:
        return "00000000-0000-4000-8000-000000000001";
    }
  });
}

/** Row count of every base table in the public schema (cheap on a test DB). */
async function snapshotAllTables(): Promise<Record<string, number>> {
  const tables = (
    await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    )
  ).rows.map((r) => r.table_name);
  const sql = tables
    .map((t) => `SELECT '${t}' AS t, count(*)::int AS n FROM "${t}"`)
    .join(" UNION ALL ");
  const rows = (await pool.query<{ t: string; n: number }>(sql)).rows;
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
}

async function auditCount(): Promise<number> {
  const r = await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events");
  return r.rows[0]!.n;
}

async function sessionFor(githubUserId: number, activeOrgSlug: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const cred = await pool.query<{ id: string }>(
    `INSERT INTO webauthn_credentials (user_id, credential_id, label, public_key, sign_count)
     SELECT id, $2, 'json-only-test-passkey', '\\x01020304'::bytea, 1 FROM users WHERE github_user_id = $1
     RETURNING id`,
    [githubUserId, `json-only-cred-${randomBytes(8).toString("hex")}`],
  );
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, active_org_id, step_up_at, step_up_credential_id)
     SELECT u.id, $2, now() + interval '1 hour', o.id, now(), $4
       FROM users u, orgs o WHERE u.github_user_id = $1 AND o.slug = $3`,
    [githubUserId, createHash("sha256").update(token).digest(), activeOrgSlug, cred.rows[0]!.id],
  );
  return token;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required for integration tests");
  }
  pool = createPool(url, { max: 5 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  await pool.query(
    "INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake-json-only-test') ON CONFLICT DO NOTHING",
    [ADMIN_ID],
  );
  await pool.query(
    "INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT (github_user_id) DO NOTHING",
    [ADMIN_ID, `test-user-${ADMIN_ID}`],
  );
  await grantRole(pool, ADMIN_ID, "org-test-a", "org_admin");
  adminToken = await sessionFor(ADMIN_ID, "org-test-a");

  app = await createApp({ config: testConfig({ databaseUrl: url }), pool, githubClient: noGithub });
  await app.init();

  // Real fixtures created through the JSON API (also proves JSON writes work for this actor).
  await api()
    .post("/projects")
    .set("Origin", ORIGIN)
    .set("Cookie", adminCookie())
    .send({ slug: PROJECT_SLUG, name: "JSON-only Project" })
    .expect(201);
  const task = await api()
    .post(`/projects/${PROJECT_SLUG}/tasks`)
    .set("Origin", ORIGIN)
    .set("Cookie", adminCookie())
    .send({ title: "JSON-only Task" })
    .expect(201);
  taskNumber = task.body.number as number;
}, 120_000);

afterAll(async () => {
  if (app) await app.close();
  if (pool) await pool.end();
});

describe("P10-02D: registry sanity", () => {
  it("API_OPERATIONS exposes the mutating operations this suite iterates", () => {
    expect(MUTATING_OPS.length).toBeGreaterThan(50);
    const keys = MUTATING_OPS.map((o) => o.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("POST /auth/active-org");
    expect(keys).toContain("POST /projects");
    expect(keys).toContain("POST /webhooks/github");
  });
});

describe("P10-02D: non-JSON bodies are rejected with 415 on every mutating operation", () => {
  const NON_JSON_TYPES = ["text/plain", "application/x-www-form-urlencoded"] as const;

  it("authenticated org_admin (step-up, valid Origin): 415 everywhere, zero DB rows and zero audit events written", async () => {
    const before = await snapshotAllTables();
    const auditBefore = await auditCount();
    const failures: string[] = [];
    let cases = 0;

    for (const op of MUTATING_OPS) {
      for (const ct of NON_JSON_TYPES) {
        // The allowlisted route is exercised unauthenticated below: with a session it would really switch org.
        if (op.key === "POST /auth/active-org" && ct === "application/x-www-form-urlencoded") continue;
        cases++;
        const res = await api()[op.method](concretePath(op.path))
          .set("Origin", ORIGIN)
          .set("Cookie", adminCookie())
          .set("Content-Type", ct)
          .send(ct === "text/plain" ? "hello=world" : "slug=sneaky&name=Sneaky");
        if (res.status !== 415 || JSON.stringify(res.body) !== JSON.stringify(UNSUPPORTED)) {
          failures.push(`${op.key} [${ct}] -> ${res.status} ${JSON.stringify(res.body)}`);
        }
      }
    }

    expect(failures).toEqual([]);
    expect(cases).toBe(MUTATING_OPS.length * NON_JSON_TYPES.length - 1);
    expect(await snapshotAllTables()).toEqual(before);
    expect(await auditCount()).toBe(auditBefore);
  });

  it("unauthenticated, no Origin: 415 (not 401/403) — the content-type gate runs before auth and CSRF", async () => {
    const failures: string[] = [];
    for (const op of MUTATING_OPS) {
      if (op.key === "POST /auth/active-org") continue;
      const res = await api()[op.method](concretePath(op.path))
        .set("Content-Type", "text/plain")
        .send("x=1");
      if (res.status !== 415) failures.push(`${op.key} -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it("urlencoded passes the gate on exactly one operation: POST /auth/active-org (allowlist cannot grow silently)", async () => {
    const passing: string[] = [];
    for (const op of MUTATING_OPS) {
      const res = await api()[op.method](concretePath(op.path))
        .set("Content-Type", "application/x-www-form-urlencoded")
        .send("orgSlug=org-test-a");
      if (res.status !== 415) passing.push(op.key);
    }
    expect(passing).toEqual(EXPECTED_NON_JSON_ALLOWLIST);
  });

  it("the allowlisted route still rejects other non-JSON types", async () => {
    for (const ct of ["text/plain", "multipart/form-data; boundary=xyz", "application/xml"]) {
      const res = await api().post("/auth/active-org").set("Content-Type", ct).send("orgSlug=org-test-a");
      expect(res.status, ct).toBe(415);
      expect(res.body).toEqual(UNSUPPORTED);
    }
  });

  it("control: a JSON body is never 415 on any mutating operation (routes are live, rejection is content-type only)", async () => {
    const got415: string[] = [];
    for (const op of MUTATING_OPS) {
      // Unauthenticated so no handler can write; we only care that the gate lets JSON through.
      const res = await api()[op.method](concretePath(op.path))
        .set("Content-Type", "application/json")
        .send("{}");
      if (res.status === 415) got415.push(op.key);
    }
    expect(got415).toEqual([]);
  });
});

describe("P10-02D: media-type edge cases (POST /projects as authenticated org_admin)", () => {
  const post = (ct: string | null, body: string) => {
    let req = api().post("/projects").set("Origin", ORIGIN).set("Cookie", adminCookie());
    req = ct === null ? req.unset("Content-Type") : req.set("Content-Type", ct);
    return req.send(body);
  };

  it.each([
    ["application/json; charset=utf-8", "edge-charset"],
    ["application/json;charset=UTF-8", "edge-charset-nospace"],
    ["Application/JSON", "edge-casing"],
    ['APPLICATION/JSON; Charset="utf-8"', "edge-upper-quoted"],
    ["  application/json  ", "edge-whitespace"],
  ])("accepts %s", async (ct, slug) => {
    const res = await post(ct, JSON.stringify({ slug, name: `Edge ${slug}` }));
    expect(res.status).toBe(201);
    expect(res.body.slug).toBe(slug);
  });

  it.each([
    "application/jsonx",
    "application/json-patch+json",
    "application/merge-patch+json",
    "application/vnd.api+json",
    "application/json5",
    "text/json",
    "application/json, text/plain",
    "application/x-json",
    "json",
  ])("rejects %s with 415 and writes nothing (exact media-type match, no prefix/suffix match)", async (ct) => {
    const auditBefore = await auditCount();
    const slug = `edge-${createHash("sha256").update(ct).digest("hex").slice(0, 8)}`;
    const res = await post(ct, JSON.stringify({ slug, name: "Should Not Exist" }));
    expect(res.status).toBe(415);
    expect(res.body).toEqual(UNSUPPORTED);
    const rows = await pool.query("SELECT 1 FROM projects WHERE slug = $1", [slug]);
    expect(rows.rowCount).toBe(0);
    expect(await auditCount()).toBe(auditBefore);
  });

  it("rejects a JSON body sent without any Content-Type header", async () => {
    const res = await post(null, Buffer.from(JSON.stringify({ slug: "edge-no-ct", name: "No CT" })) as unknown as string);
    expect(res.status).toBe(415);
    const rows = await pool.query("SELECT 1 FROM projects WHERE slug = 'edge-no-ct'");
    expect(rows.rowCount).toBe(0);
  });

  it("allows bodyless DELETE with no Content-Type (reaches the handler, not 415)", async () => {
    const res = await api()
      .delete(`/projects/${PROJECT_SLUG}/tasks/${taskNumber}/contract/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie());
    expect(res.status).not.toBe(415);
    expect(res.headers["content-type"] ?? "").toMatch(/json/);
  });

  it("allows a non-JSON Content-Type when Content-Length is 0 (no body to parse)", async () => {
    const res = await api()
      .delete(`/projects/${PROJECT_SLUG}/tasks/${taskNumber}/contract/approve`)
      .set("Origin", ORIGIN)
      .set("Cookie", adminCookie())
      .set("Content-Type", "text/plain")
      .set("Content-Length", "0");
    expect(res.status).not.toBe(415);
  });
});
