import type { INestApplication } from "@nestjs/common";
import { clearProviderAccountSecretRef, createPool, grantRole, migrateUp, seed, setProviderAccountSecretRef, type Pool } from "@aidevteam/db";
import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * P2-07 + MO-06b provider accounts. Fake data only:
 *   900000001 org_admin  org-test-a
 *   900000002 viewer     org-test-a
 *   900000003 maintainer org-test-a
 *   900000004 maintainer org-test-b
 *   900000005 org_admin  org-test-b
 */
const ORIGIN = "https://cc.example.com";
const FAKE_KEY = ["sk", "-ant-", "api03-P207FakeFakeFakeFakeFakeFake"].join("");
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

let pool: Pool;
let app: INestApplication;
const tokens: Record<string, string> = {};

async function sessionFor(githubUserId: number): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at)
     SELECT id, $2, now() + interval '1 hour' FROM users WHERE github_user_id = $1`,
    [githubUserId, createHash("sha256").update(token).digest()],
  );
  return token;
}
const as = (who: string) => `${SESSION_COOKIE}=${tokens[who]}`;
const api = () => request(app.getHttpServer());
const write = (method: "post" | "patch", path: string, who: string) => api()[method](path).set("Origin", ORIGIN).set("Cookie", as(who));
const valid = (slug: string) => ({ slug, name: `Account ${slug}`, provider: "anthropic" });

async function dbDump(): Promise<string> {
  const r = await pool.query(
    `SELECT string_agg(t, '|') AS all_rows FROM (
       SELECT row_to_json(p)::text AS t FROM provider_accounts p
       UNION ALL SELECT row_to_json(a)::text FROM audit_events a) x`,
  );
  return String(r.rows[0].all_rows);
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) throw new Error("TEST_DATABASE_URL with a *_test database is required");
  pool = createPool(url, { max: 5 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });
  for (const id of [900000001, 900000003, 900000004, 900000005]) await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
  await pool.query("INSERT INTO users (github_user_id, github_login) VALUES (900000005, 'test-user-05') ON CONFLICT DO NOTHING");
  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "maintainer");
  await grantRole(pool, 900000005, "org-test-b", "org_admin");
  tokens.adminA = await sessionFor(900000001);
  tokens.adminB = await sessionFor(900000005);
  tokens.viewer = await sessionFor(900000002);
  tokens.maintA = await sessionFor(900000003);
  tokens.maintB = await sessionFor(900000004);
  app = await createApp({ config: testConfig(), pool, githubClient: noGithub });
  await app.init();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("AC-1 CRUD with the right role and operator-managed secret_ref (MO-06b)", () => {
  it("maintainer creates with missing secretRefStatus, operator sets/clears ref, response never contains secretRef", async () => {
    const created = await write("post", "/provider-accounts", "maintA").send(valid("claude-main")).expect(201);
    expect(created.body).toMatchObject({
      slug: "claude-main",
      provider: "anthropic",
      usageMode: "api",
      secretRefStatus: "missing",
      archivedAt: null,
    });
    expect(created.body).not.toHaveProperty("id");
    expect(created.body).not.toHaveProperty("secretRef");

    const edited = await write("patch", "/provider-accounts/claude-main", "maintA")
      .send({ name: "Claude Main Renamed", description: "Managed by operator" })
      .expect(200);
    expect(edited.body).toMatchObject({
      name: "Claude Main Renamed",
      description: "Managed by operator",
      secretRefStatus: "missing",
    });
    expect(edited.body).not.toHaveProperty("secretRef");

    const configuredRef = "env:AIDEV_SECRET_ANTHROPIC_ALPHA_TEST";
    await setProviderAccountSecretRef(pool, {
      orgSlug: "org-test-a",
      accountSlug: "claude-main",
      secretRef: configuredRef,
      githubUserId: 900000001,
    });

    const afterSet = await api().get("/provider-accounts/claude-main").set("Cookie", as("maintA")).expect(200);
    expect(afterSet.body.secretRefStatus).toBe("configured");
    expect(afterSet.body).not.toHaveProperty("secretRef");
    expect(JSON.stringify(afterSet.body)).not.toContain(configuredRef);

    const listAfterSet = await api().get("/provider-accounts").set("Cookie", as("maintA")).expect(200);
    expect(JSON.stringify(listAfterSet.body)).not.toContain(configuredRef);

    await clearProviderAccountSecretRef(pool, {
      orgSlug: "org-test-a",
      accountSlug: "claude-main",
      githubUserId: 900000001,
    });
    const afterClear = await api().get("/provider-accounts/claude-main").set("Cookie", as("maintA")).expect(200);
    expect(afterClear.body.secretRefStatus).toBe("missing");

    await write("post", "/provider-accounts/claude-main/archive", "maintA").expect(200);
    const list = await api().get("/provider-accounts").set("Cookie", as("maintA")).expect(200);
    expect(list.body.items.map((p: { slug: string }) => p.slug)).not.toContain("claude-main");
  });
});

describe("AC-2 missing permission", () => {
  it("viewer reads secretRefStatus only and cannot write", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("viewer-target")).expect(201);
    const got = await api().get("/provider-accounts/viewer-target").set("Cookie", as("viewer")).expect(200);
    expect(got.body.secretRefStatus).toBe("missing");
    expect(got.body).not.toHaveProperty("secretRef");
    await write("post", "/provider-accounts", "viewer").send(valid("by-viewer")).expect(403);
    await write("patch", "/provider-accounts/viewer-target", "viewer").send({ name: "Hijack" }).expect(403);
    await write("post", "/provider-accounts/viewer-target/archive", "viewer").expect(403);
  });

  it("401 without session, 403 without matching Origin", async () => {
    await api().get("/provider-accounts").expect(401);
    await api().post("/provider-accounts").set("Cookie", as("maintA")).send(valid("no-origin")).expect(403);
  });
});

describe("AC-3 cross-org isolation", () => {
  it("org B cannot see or touch org A's account", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("org-a-only")).expect(201);
    const list = await api().get("/provider-accounts?archived=true").set("Cookie", as("maintB")).expect(200);
    expect(JSON.stringify(list.body)).not.toContain("org-a-only");
    await api().get("/provider-accounts/org-a-only").set("Cookie", as("maintB")).expect(404);
    await write("patch", "/provider-accounts/org-a-only", "maintB").send({ name: "Stolen" }).expect(404);
    await write("post", "/provider-accounts/org-a-only/archive", "maintB").expect(404);
    const a = await api().get("/provider-accounts/org-a-only").set("Cookie", as("maintA")).expect(200);
    expect(a.body.secretRefStatus).toBe("missing");
  });

  it("org id in the body is rejected", async () => {
    await write("post", "/provider-accounts", "maintA").send({ ...valid("smuggle"), orgId: "x" }).expect(422);
  });
});

describe("P2-09 AC-2, AC-3, AC-6: license status management", () => {
  it("AC-2 RBAC: changing license requires provider_account:license (org_admin only)", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("pa-lic-rbac")).expect(201);
    // Unauthenticated -> 401
    await api().post("/provider-accounts/pa-lic-rbac/license").send({ licenseStatus: "approved" }).expect(401);
    // Viewer -> 403
    await write("post", "/provider-accounts/pa-lic-rbac/license", "viewer").send({ licenseStatus: "approved" }).expect(403);
    // Maintainer -> 403
    await write("post", "/provider-accounts/pa-lic-rbac/license", "maintA").send({ licenseStatus: "approved" }).expect(403);
    // Org admin -> 200
    const res = await write("post", "/provider-accounts/pa-lic-rbac/license", "adminA").send({ licenseStatus: "approved" }).expect(200);
    expect(res.body.licenseStatus).toBe("approved");
  });

  it("AC-3 Cross-org: org_admin of org A cannot change account of org B (404), body with orgId is rejected (422)", async () => {
    await write("post", "/provider-accounts", "maintB").send(valid("pa-org-b-lic")).expect(201);
    // Admin A tries to change account in org B -> 404
    await write("post", "/provider-accounts/pa-org-b-lic/license", "adminA").send({ licenseStatus: "approved" }).expect(404);
    // Account in org B is unchanged
    const bAcc = await api().get("/provider-accounts/pa-org-b-lic").set("Cookie", as("maintB")).expect(200);
    expect(bAcc.body.licenseStatus).toBe("unverified");
    // Body with orgId is rejected with 422 (strict)
    await write("post", "/provider-accounts/pa-lic-rbac/license", "adminA").send({ licenseStatus: "approved", orgId: "org-test-b" }).expect(422);
  });

  it("changing license of archived account returns 409 provider_account_archived", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("pa-archived-lic")).expect(201);
    await write("post", "/provider-accounts/pa-archived-lic/archive", "maintA").expect(200);
    const r = await write("post", "/provider-accounts/pa-archived-lic/license", "adminA").send({ licenseStatus: "approved" }).expect(409);
    expect(r.body.message).toBe("provider_account_archived");
  });

  it("AC-6 Audit: real license change writes 1 audit event; same status does not audit", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("pa-audit-lic")).expect(201);
    const paRow = (await pool.query<{ id: string }>("SELECT id FROM provider_accounts WHERE slug = 'pa-audit-lic'")).rows[0]!;

    // Change unverified -> approved
    const r1 = await write("post", "/provider-accounts/pa-audit-lic/license", "adminA").send({ licenseStatus: "approved" }).expect(200);
    expect(r1.body.licenseStatus).toBe("approved");

    const audit1 = await pool.query<{ action: string; metadata: Record<string, unknown>; actor_user_id: string }>(
      "SELECT action, metadata, actor_user_id FROM audit_events WHERE target_id = $1 AND action = 'provider_account.license_status_changed'",
      [paRow.id],
    );
    expect(audit1.rowCount).toBe(1);
    expect(audit1.rows[0]!.metadata).toEqual({ from: "unverified", to: "approved" });

    // Change again to approved (no change) -> no new audit event
    const r2 = await write("post", "/provider-accounts/pa-audit-lic/license", "adminA").send({ licenseStatus: "approved" }).expect(200);
    expect(r2.body.licenseStatus).toBe("approved");

    const audit2 = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM audit_events WHERE target_id = $1 AND action = 'provider_account.license_status_changed'",
      [paRow.id],
    );
    expect(audit2.rows[0]!.count).toBe(1);
  });
});

describe("AC-4 / AC-7 secrets and secretRef cannot be set via org API (MO-06b)", () => {
  it("org_admin sending secretRef on create or update gets 422 explaining Platform Operator / admin CLI", async () => {
    const createRes = await write("post", "/provider-accounts", "adminA")
      .send({ ...valid("admin-ref-blocked"), secretRef: "env:AIDEV_SECRET_ANTHROPIC_BY_ADMIN" })
      .expect(422);
    expect(createRes.body.issues[0]).toMatchObject({ path: "secretRef", problem: "operator_only" });
    expect(createRes.body.issues[0].message).toMatch(/Platform Operator.*admin CLI/);
    expect(JSON.stringify(createRes.body)).not.toContain("AIDEV_SECRET_ANTHROPIC_BY_ADMIN");

    await write("post", "/provider-accounts", "adminA").send(valid("admin-patch-target")).expect(201);
    const patchRes = await write("patch", "/provider-accounts/admin-patch-target", "adminA")
      .send({ secretRef: "env:AIDEV_SECRET_ANTHROPIC_BY_ADMIN" })
      .expect(422);
    expect(patchRes.body.issues[0]).toMatchObject({ path: "secretRef", problem: "operator_only" });
    expect(patchRes.body.issues[0].message).toMatch(/Platform Operator.*admin CLI/);
    const after = await api().get("/provider-accounts/admin-patch-target").set("Cookie", as("adminA")).expect(200);
    expect(after.body.secretRefStatus).toBe("missing");
  });

  it("a pasted credential is refused with secret_like; value absent from response, DB and logs; event audited", async () => {
    let logged = "";
    const capture = (chunk: unknown) => {
      logged += String(chunk);
      return true;
    };
    const a = vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
    const b = vi.spyOn(process.stderr, "write").mockImplementation(capture as never);
    let res: request.Response;
    try {
      res = await write("post", "/provider-accounts", "maintA").send({ ...valid("pasted"), secretRef: FAKE_KEY }).expect(422);
      await write("post", "/provider-accounts", "maintA").send(valid("rotate-me")).expect(201);
      await write("patch", "/provider-accounts/rotate-me", "maintA").send({ secretRef: FAKE_KEY }).expect(422);
    } finally {
      a.mockRestore();
      b.mockRestore();
    }
    expect(JSON.stringify(res.body)).not.toContain(FAKE_KEY);
    expect(res.body.issues[0]).toMatchObject({ path: "secretRef", problem: "secret_like" });
    expect(logged).not.toContain(FAKE_KEY);
    expect(await dbDump()).not.toContain(FAKE_KEY);
    const events = await pool.query("SELECT metadata FROM audit_events WHERE action = 'security.secret_like_rejected'");
    expect(events.rowCount).toBe(2);
    expect(events.rows[0].metadata).toEqual({ field: "secretRef" });
    expect((await api().get("/provider-accounts/rotate-me").set("Cookie", as("maintA")).expect(200)).body.secretRefStatus).toBe("missing");
  });

  it("accepts openai (Codex) and google as assisted by default, and rejects usageMode in create/update body", async () => {
    const res = await write("post", "/provider-accounts", "maintA").send({ ...valid("codex-main"), provider: "openai" }).expect(201);
    expect(res.body.provider).toBe("openai");
    expect(res.body.usageMode).toBe("assisted");
    expect(res.body.secretRefStatus).toBe("missing");

    const googleRes = await write("post", "/provider-accounts", "maintA").send({ ...valid("gemini-main"), provider: "google" }).expect(201);
    expect(googleRes.body.provider).toBe("google");
    expect(googleRes.body.usageMode).toBe("assisted");
    expect(googleRes.body.secretRefStatus).toBe("missing");

    // No write path for usageMode via org API
    await write("post", "/provider-accounts", "adminA")
      .send({ ...valid("try-usage-mode"), provider: "google", usageMode: "api" })
      .expect(422);
    await write("patch", "/provider-accounts/gemini-main", "adminA")
      .send({ usageMode: "api" })
      .expect(422);
  });

  it("unknown providers and extra fields such as apiKey are refused", async () => {
    await write("post", "/provider-accounts", "maintA").send({ ...valid("aws"), provider: "aws" }).expect(422);
    const res = await write("post", "/provider-accounts", "maintA").send({ ...valid("extra"), apiKey: FAKE_KEY }).expect(422);
    expect(JSON.stringify(res.body)).not.toContain(FAKE_KEY);
  });
});

describe("AC-5 audit and conflicts", () => {
  it("one event per change; update records field names only", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("audited")).expect(201);
    await write("patch", "/provider-accounts/audited", "maintA").send({ name: "Audited V2" }).expect(200);
    await write("post", "/provider-accounts/audited/archive", "maintA").expect(200);
    const r = await pool.query(
      "SELECT action, metadata FROM audit_events WHERE metadata->>'slug' = 'audited' AND action LIKE 'provider_account.%' ORDER BY id",
    );
    expect(r.rows.map((x) => x.action)).toEqual(["provider_account.created", "provider_account.updated", "provider_account.archived"]);
    expect(r.rows[1].metadata).toEqual({ slug: "audited", fields: "name" });
  });

  it("duplicate slug → 409; archived account cannot be edited or archived again", async () => {
    await write("post", "/provider-accounts", "maintA").send(valid("dup-pa")).expect(201);
    await write("post", "/provider-accounts", "maintA").send(valid("dup-pa")).expect(409);
    await write("post", "/provider-accounts/dup-pa/archive", "maintA").expect(200);
    await write("post", "/provider-accounts/dup-pa/archive", "maintA").expect(409);
    await write("patch", "/provider-accounts/dup-pa", "maintA").send({ name: "Revived" }).expect(409);
  });
});
