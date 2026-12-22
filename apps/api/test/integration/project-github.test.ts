import type { INestApplication } from "@nestjs/common";
import {
  LinkableGithubReposResponseSchema,
  LinkableGithubReposSyncResultSchema,
  ProjectGithubConnectionStatusSchema,
  ProjectGithubRepoLinkResultSchema,
  ProjectGithubResponseSchema,
} from "@aidevteam/contracts";
import { createPool, grantRole, migrateUp, seed, type Pool } from "@aidevteam/db";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GithubOAuthClient } from "../../src/auth/github-client";
import { createApp } from "../../src/bootstrap";
import { SESSION_COOKIE } from "../../src/cookies";
import { testConfig } from "../helpers";

/**
 * P5-11 Project GitHub read-only API integration tests (AC-2).
 * Fake data only: example-org/* repositories and 9000000xxx IDs.
 */

const ORIGIN = "https://cc.example.com";
const noGithub: GithubOAuthClient = {
  exchangeCodeForIdentity: async () => {
    throw new Error("not used");
  },
};

const SHA_BASE = "0".repeat(40);
const SHA_PR1_CURRENT = "a".repeat(40);
const SHA_PR1_OLD = "b".repeat(40);
const SHA_PR2_MERGED = "c".repeat(40);
const SHA_OTHER_PROJ = "d".repeat(40);
const SHA_UNLINKED = "e".repeat(40);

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

let orgAId: string;
let orgBId: string;
let projMainId: string;
let projOtherId: string;

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !/_test$/.test(new URL(url).pathname.slice(1))) {
    throw new Error("TEST_DATABASE_URL with a *_test database is required");
  }
  pool = createPool(url, { max: 5 });
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrateUp(pool);
  await seed(pool, { NODE_ENV: "test" });

  // Verify seed is idempotent (calling twice succeeds without duplicating)
  await seed(pool, { NODE_ENV: "test" });

  for (const id of [900000003, 900000004, 900000005, 900000006, 900000007]) {
    await pool.query("INSERT INTO user_allowlist (github_user_id, note) VALUES ($1, 'fake') ON CONFLICT DO NOTHING", [id]);
    await pool.query("INSERT INTO users (github_user_id, github_login) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
      id,
      `test-user-${id}`,
    ]);
  }

  await grantRole(pool, 900000001, "org-test-a", "org_admin");
  await grantRole(pool, 900000002, "org-test-a", "viewer");
  await grantRole(pool, 900000003, "org-test-a", "maintainer");
  await grantRole(pool, 900000004, "org-test-b", "org_admin");
  await grantRole(pool, 900000005, "org-test-a", "project_member"); // assigned to proj-gh-main
  await grantRole(pool, 900000006, "org-test-a", "project_member"); // unassigned
  // 900000007 has no org roles

  for (const [who, id] of [
    ["adminA", 900000001],
    ["viewerA", 900000002],
    ["maintA", 900000003],
    ["adminB", 900000004],
    ["pmAssigned", 900000005],
    ["pmUnassigned", 900000006],
    ["noRole", 900000007],
  ] as const) {
    tokens[who] = await sessionFor(id);
  }

  app = await createApp({
    config: testConfig({ databaseUrl: url }),
    githubClient: noGithub,
    pool,
  });
  await app.init();

  orgAId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-a'")).rows[0]!.id;
  orgBId = (await pool.query<{ id: string }>("SELECT id FROM orgs WHERE slug = 'org-test-b'")).rows[0]!.id;

  // Create projects in org-test-a and org-test-b
  projMainId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gh-main', 'Proj GH Main') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  projOtherId = (
    await pool.query<{ id: string }>(
      "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gh-other', 'Proj GH Other') RETURNING id",
      [orgAId],
    )
  ).rows[0]!.id;
  await pool.query(
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gh-empty', 'Proj GH Empty')",
    [orgAId],
  );
  await pool.query(
    "INSERT INTO projects (org_id, slug, name) VALUES ($1, 'proj-gh-b', 'Proj GH B')",
    [orgBId],
  );

  // Assign pmAssigned to proj-gh-main (read)
  const pmAssignedUserId = (
    await pool.query<{ id: string }>("SELECT id FROM users WHERE github_user_id = 900000005")
  ).rows[0]!.id;
  await pool.query(
    "INSERT INTO project_assignments (org_id, project_id, user_id, access) VALUES ($1, $2, $3, 'read')",
    [orgAId, projMainId, pmAssignedUserId],
  );

  // Insert 3 fake repos:
  // 9000000910 -> linked to proj-gh-main
  // 9000000911 -> linked to proj-gh-other
  // 9000000912 -> unlinked
  await pool.query(
    `INSERT INTO github_repositories (id, full_name, private, archived, removed_at)
     VALUES
       (9000000910, 'example-org/repo-main', false, false, NULL),
       (9000000911, 'example-org/repo-other', true, false, now()),
       (9000000912, 'example-org/repo-unlinked', false, false, NULL)`,
  );

  await pool.query(
    `INSERT INTO project_repositories (org_id, project_id, repo_id)
     VALUES
       ($1, $2, 9000000910),
       ($1, $3, 9000000911)`,
    [orgAId, projMainId, projOtherId],
  );

  // Insert PRs:
  // - repo-main #1 (open, valid https://github.com/ url)
  // - repo-main #2 (open, untrusted javascript: url -> must become null)
  // - repo-main #3 (closed + merged, untrusted https://evil.example/ url -> must become null)
  // - repo-other #1 (open, belongs to proj-gh-other -> must not appear in proj-gh-main)
  // - repo-unlinked #1 (open, unlinked -> must not appear anywhere)
  await pool.query(
    `INSERT INTO github_pull_requests (
       repo_id, number, gh_id, title, state, merged, draft,
       head_ref, head_sha, base_ref, base_sha, author_login, html_url, gh_updated_at
     )
     VALUES
       (9000000910, 1, 9000000951, 'PR #1 <img src=x onerror=alert(1)>', 'open', false, false,
        'feat/one', $1, 'main', $5, 'test-user-01', 'https://github.com/example-org/repo-main/pull/1', '2026-12-01T12:00:00Z'),
       (9000000910, 2, 9000000952, 'PR #2 bad js url', 'open', false, true,
        'feat/two', $2, 'main', $5, NULL, 'javascript:alert(1)', '2026-12-01T11:00:00Z'),
       (9000000910, 3, 9000000953, 'PR #3 merged evil url', 'closed', true, false,
        'fix/three', $3, 'main', $5, 'test-user-02', 'https://evil.example/phish', '2026-12-01T10:00:00Z'),
       (9000000911, 1, 9000000954, 'Other project PR', 'open', false, false,
        'feat/other', $4, 'main', $5, 'test-user-01', 'https://github.com/example-org/repo-other/pull/1', '2026-12-01T13:00:00Z'),
       (9000000912, 1, 9000000955, 'Unlinked repo PR', 'open', false, false,
        'feat/unlinked', $6, 'main', $5, 'test-user-01', 'https://github.com/example-org/repo-unlinked/pull/1', '2026-12-01T14:00:00Z')`,
    [SHA_PR1_CURRENT, SHA_PR1_OLD, SHA_PR2_MERGED, SHA_OTHER_PROJ, SHA_BASE, SHA_UNLINKED],
  );

  // Check runs for repo-main PR #1:
  // - 9000000961: current head_sha -> must appear
  // - 9000000962: old SHA (different from PR #1 head_sha, wait: PR #2 has SHA_PR1_OLD, so use another SHA for PR #1 stale check!)
  const SHA_PR1_STALE = "f".repeat(40);
  await pool.query(
    `INSERT INTO github_check_runs (id, repo_id, head_sha, name, status, conclusion, app_id, app_slug, completed_at)
     VALUES
       (9000000961, 9000000910, $1, 'ci', 'completed', 'success', 9000000971, 'example-app', '2026-12-01T11:55:00Z'),
       (9000000962, 9000000910, $1, 'claude-review', 'completed', 'failure', 9000000971, 'example-app', '2026-12-01T11:56:00Z'),
       (9000000963, 9000000910, $2, 'stale-old-commit-check', 'completed', 'failure', 9000000971, 'example-app', '2026-12-01T08:00:00Z')`,
    [SHA_PR1_CURRENT, SHA_PR1_STALE],
  );

  // Commit statuses for repo-main PR #1 (SHA_PR1_CURRENT):
  // - context 'ci/deploy' has two rows at different gh_updated_at -> only newest ('success') must appear!
  // - context 'ci/lint' has one row ('pending')
  await pool.query(
    `INSERT INTO github_commit_statuses (id, repo_id, sha, context, state, gh_updated_at)
     VALUES
       (9000000981, 9000000910, $1, 'ci/deploy', 'failure', '2026-12-01T11:00:00Z'),
       (9000000982, 9000000910, $1, 'ci/deploy', 'success', '2026-12-01T11:59:00Z'),
       (9000000983, 9000000910, $1, 'ci/lint', 'pending', '2026-12-01T11:50:00Z')`,
    [SHA_PR1_CURRENT],
  );
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("P5-11 GET /projects/:slug/github", () => {
  it("AC-2: maintainer, viewer, and assigned project_member can read; unassigned project_member and cross-org user get 404", async () => {
    for (const who of ["maintA", "viewerA", "pmAssigned"]) {
      const res = await api().get("/projects/proj-gh-main/github").set("Cookie", as(who)).expect(200);
      const parsed = ProjectGithubResponseSchema.parse(res.body);
      expect(parsed.repos).toHaveLength(1);
      expect(parsed.repos[0]?.fullName).toBe("example-org/repo-main");
      expect(parsed.pulls).toHaveLength(2); // default state=open excludes PR #3
    }

    // Unassigned project_member -> 404
    await api().get("/projects/proj-gh-main/github").set("Cookie", as("pmUnassigned")).expect(404);

    // Other org user -> 404
    await api().get("/projects/proj-gh-main/github").set("Cookie", as("adminB")).expect(404);
    await api().get("/projects/proj-gh-b/github").set("Cookie", as("adminA")).expect(404);

    // Unauthenticated -> 401, no org role -> 403
    await api().get("/projects/proj-gh-main/github").expect(401);
    await api().get("/projects/proj-gh-main/github").set("Cookie", as("noRole")).expect(403);
  });

  it("AC-2: excludes repos linked to other projects and unlinked repos", async () => {
    const res = await api().get("/projects/proj-gh-main/github?state=all").set("Cookie", as("maintA")).expect(200);
    const body = ProjectGithubResponseSchema.parse(res.body);

    const repoFullNames = body.repos.map((r) => r.fullName);
    expect(repoFullNames).toEqual(["example-org/repo-main"]);
    expect(repoFullNames).not.toContain("example-org/repo-other");
    expect(repoFullNames).not.toContain("example-org/repo-unlinked");

    const prRepos = body.pulls.map((p) => p.repoFullName);
    expect(prRepos.every((name) => name === "example-org/repo-main")).toBe(true);

    // Verify repo-other is visible under its own project proj-gh-other, with removed=true
    const otherRes = await api().get("/projects/proj-gh-other/github").set("Cookie", as("maintA")).expect(200);
    const otherBody = ProjectGithubResponseSchema.parse(otherRes.body);
    expect(otherBody.repos).toEqual([
      {
        id: 9000000911,
        fullName: "example-org/repo-other",
        private: true,
        archived: false,
        removed: true,
      },
    ]);
    expect(otherBody.pulls).toHaveLength(1);
    expect(otherBody.pulls[0]?.title).toBe("Other project PR");
  });

  it("AC-2: filters checks by exact head_sha, returns only latest commit status per context, and sanitizes htmlUrl", async () => {
    const res = await api().get("/projects/proj-gh-main/github?state=all").set("Cookie", as("maintA")).expect(200);
    const body = ProjectGithubResponseSchema.parse(res.body);

    // Sorted by ghUpdatedAt DESC: PR #1 (12:00), PR #2 (11:00), PR #3 (10:00)
    expect(body.pulls.map((p) => p.number)).toEqual([1, 2, 3]);

    const pr1 = body.pulls[0]!;
    expect(pr1.htmlUrl).toBe("https://github.com/example-org/repo-main/pull/1");
    expect(pr1.checks.map((c) => c.name)).toEqual(["ci", "claude-review"]);
    expect(pr1.checks.map((c) => c.name)).not.toContain("stale-old-commit-check");
    expect(pr1.statuses).toEqual([
      {
        context: "ci/deploy",
        state: "success",
        ghUpdatedAt: "2026-12-01T11:59:00.000Z",
      },
      {
        context: "ci/lint",
        state: "pending",
        ghUpdatedAt: "2026-12-01T11:50:00.000Z",
      },
    ]);
    expect(pr1.summary).toBe("failure");

    const pr2 = body.pulls[1]!;
    expect(pr2.htmlUrl).toBeNull(); // javascript:alert(1) sanitized to null
    expect(pr2.draft).toBe(true);
    expect(pr2.summary).toBe("none");

    const pr3 = body.pulls[2]!;
    expect(pr3.htmlUrl).toBeNull(); // https://evil.example/phish sanitized to null
    expect(pr3.state).toBe("closed");
    expect(pr3.merged).toBe(true);
  });

  it("AC-2: supports state=closed, limit, empty repo state, and 422 on invalid query params", async () => {
    const closedRes = await api().get("/projects/proj-gh-main/github?state=closed").set("Cookie", as("maintA")).expect(200);
    const closedBody = ProjectGithubResponseSchema.parse(closedRes.body);
    expect(closedBody.pulls.map((p) => p.number)).toEqual([3]);

    const limitRes = await api().get("/projects/proj-gh-main/github?state=all&limit=1").set("Cookie", as("maintA")).expect(200);
    expect(limitRes.body.pulls).toHaveLength(1);
    expect(limitRes.body.pulls[0].number).toBe(1);

    const emptyRes = await api().get("/projects/proj-gh-empty/github").set("Cookie", as("maintA")).expect(200);
    expect(emptyRes.body).toEqual({ repos: [], pulls: [] });

    // Validation failures -> 422
    await api().get("/projects/proj-gh-main/github?limit=101").set("Cookie", as("maintA")).expect(422);
    await api().get("/projects/proj-gh-main/github?limit=0").set("Cookie", as("maintA")).expect(422);
    await api().get("/projects/proj-gh-main/github?state=invalid").set("Cookie", as("maintA")).expect(422);
    await api().get("/projects/proj-gh-main/github?extra=1").set("Cookie", as("maintA")).expect(422);
  });

  it("reads seeded fake project and repo data", async () => {
    const openRes = await api().get("/projects/example-project/github").set("Cookie", as("maintA")).expect(200);
    const openBody = ProjectGithubResponseSchema.parse(openRes.body);
    expect(openBody.repos).toEqual([
      {
        id: 9000000901,
        fullName: "example-org/example-repo",
        private: false,
        archived: false,
        removed: false,
      },
    ]);
    expect(openBody.pulls).toHaveLength(1);
    expect(openBody.pulls[0]).toMatchObject({
      number: 1,
      state: "open",
      summary: "failure",
    });

    const allRes = await api().get("/projects/example-project/github?state=all").set("Cookie", as("viewerA")).expect(200);
    const allBody = ProjectGithubResponseSchema.parse(allRes.body);
    expect(allBody.pulls.map((p) => p.number)).toEqual([1, 2]);
    expect(allBody.pulls[1]).toMatchObject({
      number: 2,
      state: "closed",
      merged: true,
    });
  });

  it("is strictly read-only on base /github path (no write routes)", async () => {
    await api().post("/projects/proj-gh-main/github").set("Origin", ORIGIN).set("Cookie", as("adminA")).send({}).expect(404);
    await api().patch("/projects/proj-gh-main/github").set("Origin", ORIGIN).set("Cookie", as("adminA")).send({}).expect(404);
    await api().delete("/projects/proj-gh-main/github").set("Origin", ORIGIN).set("Cookie", as("adminA")).expect(404);
  });
});

describe("UXR-13 project repo link/unlink API", () => {
  it("denies maintainer, viewer, project_member, noRole (403) and unauthenticated (401)", async () => {
    await api().get("/projects/proj-gh-main/github/linkable-repos").expect(401);
    await api()
      .post("/projects/proj-gh-main/github/repos")
      .set("Origin", ORIGIN)
      .send({ fullName: "example-org/repo-unlinked" })
      .expect(401);
    await api()
      .delete("/projects/proj-gh-main/github/repos/example-org/repo-unlinked")
      .set("Origin", ORIGIN)
      .expect(401);

    for (const who of ["maintA", "viewerA", "pmAssigned", "pmUnassigned", "noRole"]) {
      await api().get("/projects/proj-gh-main/github/linkable-repos").set("Cookie", as(who)).expect(403);
      await api()
        .post("/projects/proj-gh-main/github/repos")
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send({ fullName: "example-org/repo-unlinked" })
        .expect(403);
      await api()
        .delete("/projects/proj-gh-main/github/repos/example-org/repo-unlinked")
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .expect(403);
    }
  });

  it("rejects cross-org project access (404) and orgId injection in body (422 strict)", async () => {
    await api().get("/projects/proj-gh-b/github/linkable-repos").set("Cookie", as("adminA")).expect(404);
    await api()
      .post("/projects/proj-gh-b/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-unlinked" })
      .expect(404);
    await api()
      .delete("/projects/proj-gh-b/github/repos/example-org/repo-main")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(404);

    await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-unlinked", orgId: orgBId })
      .expect(422);
  });

  it("enforces cross-org repo isolation in linkable-repos and POST, handles errors, and records audits", async () => {
    await pool.query(
      `INSERT INTO github_repositories (id, full_name, private, archived, removed_at)
       VALUES
         (9000000913, 'example-org/repo-org-b', true, false, NULL),
         (9000000914, 'example-org/repo-link-uxr13', false, false, NULL)
       ON CONFLICT (id) DO NOTHING`,
    );

    // Link repo-org-b to Org B's project
    const linkOrgBRes = await api()
      .post("/projects/proj-gh-b/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminB"))
      .send({ fullName: "example-org/repo-org-b" })
      .expect(200);
    expect(ProjectGithubRepoLinkResultSchema.parse(linkOrgBRes.body)).toEqual({ changed: true });

    // Org A linkable-repos MUST NOT include Org B's repo (9000000913) or removed repo (9000000911),
    // and MUST include linkedProjectSlug for repos linked in Org A
    const listRes = await api()
      .get("/projects/proj-gh-empty/github/linkable-repos")
      .set("Cookie", as("adminA"))
      .expect(200);
    const linkable = LinkableGithubReposResponseSchema.parse(listRes.body);
    const names = linkable.repos.map((r) => r.fullName);
    expect(names).not.toContain("example-org/repo-org-b");
    expect(names).not.toContain("example-org/repo-other");
    expect(linkable.repos.find((r) => r.fullName === "example-org/repo-main")).toEqual({
      fullName: "example-org/repo-main",
      private: false,
      linkedProjectSlug: "proj-gh-main",
    });
    expect(linkable.repos.find((r) => r.fullName === "example-org/repo-link-uxr13")).toEqual({
      fullName: "example-org/repo-link-uxr13",
      private: false,
      linkedProjectSlug: null,
    });

    // Org A cannot link Org B's repo even by direct POST -> 409 repo_linked_other_org
    const crossOrgLink = await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-org-b" })
      .expect(409);
    expect(crossOrgLink.body.message).toBe("repo_linked_other_org");

    // Org A cannot link repo already linked to another project in Org A -> 409 repo_linked_other_project
    const sameOrgConflict = await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-main" })
      .expect(409);
    expect(sameOrgConflict.body.message).toBe("repo_linked_other_project");

    // Missing repo -> 404 repo_not_found
    const missingRes = await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/does-not-exist" })
      .expect(404);
    expect(missingRes.body.message).toBe("repo_not_found");

    // Org A links repo-link-uxr13 to proj-gh-empty -> 200 { changed: true }, audit recorded with actor
    const linkRes = await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-link-uxr13" })
      .expect(200);
    expect(ProjectGithubRepoLinkResultSchema.parse(linkRes.body)).toEqual({ changed: true });

    // Idempotent second link -> { changed: false }
    const linkAgainRes = await api()
      .post("/projects/proj-gh-empty/github/repos")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ fullName: "example-org/repo-link-uxr13" })
      .expect(200);
    expect(ProjectGithubRepoLinkResultSchema.parse(linkAgainRes.body)).toEqual({ changed: false });

    const linkedAudits = await pool.query<{
      org_id: string;
      actor_github_user_id: string;
      actor_user_id: string;
      metadata: { repoFullName?: string; projectSlug?: string };
    }>(
      `SELECT org_id, actor_github_user_id::text, actor_user_id, metadata
         FROM audit_events
        WHERE action = 'project.repo_linked' AND org_id = $1
        ORDER BY id DESC`,
      [orgAId],
    );
    expect(linkedAudits.rows).toHaveLength(1);
    expect(linkedAudits.rows[0]!.actor_github_user_id).toBe("900000001");
    expect(linkedAudits.rows[0]!.actor_user_id).toBeTruthy();
    expect(linkedAudits.rows[0]!.metadata).toMatchObject({
      projectSlug: "proj-gh-empty",
      repoFullName: "example-org/repo-link-uxr13",
    });

    // Org A cannot unlink Org B's repo via Org A's project -> { changed: false } and Org B remains linked
    const crossUnlink = await api()
      .delete("/projects/proj-gh-empty/github/repos/example-org/repo-org-b")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(200);
    expect(ProjectGithubRepoLinkResultSchema.parse(crossUnlink.body)).toEqual({ changed: false });

    // Org A unlinks repo-link-uxr13 -> { changed: true }, audit recorded with actor
    const unlinkRes = await api()
      .delete("/projects/proj-gh-empty/github/repos/example-org/repo-link-uxr13")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .expect(200);
    expect(ProjectGithubRepoLinkResultSchema.parse(unlinkRes.body)).toEqual({ changed: true });

    const unlinkedAudits = await pool.query<{
      actor_github_user_id: string;
      actor_user_id: string;
      metadata: { repoFullName?: string; projectSlug?: string };
    }>(
      `SELECT actor_github_user_id::text, actor_user_id, metadata
         FROM audit_events
        WHERE action = 'project.repo_unlinked' AND org_id = $1
        ORDER BY id DESC`,
      [orgAId],
    );
    expect(unlinkedAudits.rows).toHaveLength(1);
    expect(unlinkedAudits.rows[0]!.actor_github_user_id).toBe("900000001");
    expect(unlinkedAudits.rows[0]!.actor_user_id).toBeTruthy();
    expect(unlinkedAudits.rows[0]!.metadata).toMatchObject({
      projectSlug: "proj-gh-empty",
      repoFullName: "example-org/repo-link-uxr13",
    });
  });
});

describe("UXR-16 POST /projects/:slug/github/linkable-repos/sync", () => {
  let syncApp: INestApplication;
  let tmpDir: string;
  let fetchMode: "ok" | "fail" = "ok";
  let repoCallCount = 0;
  let capturedTokenBody: unknown = null;
  const fakeInstallToken = ["gh", "s_"].join("") + "FakeIntegrationToken987654";

  const syncApi = () => request(syncApp.getHttpServer());

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "uxr16-int-"));
    const pemPath = path.join(tmpDir, "app.pem");
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    fs.writeFileSync(pemPath, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), "utf8");

    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/access_tokens")) {
        capturedTokenBody = init?.body ? JSON.parse(String(init.body)) : null;
        return new Response(
          JSON.stringify({ token: fakeInstallToken, expires_at: "2099-01-01T00:00:00Z" }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (u.includes("/installation/repositories")) {
        repoCallCount++;
        if (fetchMode === "fail") {
          return new Response(JSON.stringify({ message: "upstream github error" }), {
            status: 502,
            headers: { "content-type": "application/json" },
          });
        }
        if (!u.includes("page=2")) {
          return new Response(
            JSON.stringify({
              total_count: 3,
              repositories: [
                {
                  id: 9000000951,
                  full_name: "example-org/repo-synced-1",
                  private: true,
                  archived: false,
                  default_branch: "main",
                  updated_at: "2026-12-18T10:00:00Z",
                  description: "UNTRUSTED_BODY_FIELD",
                },
                {
                  // Re-sync a repo that had removed_at set (must clear removed_at)
                  id: 9000000911,
                  full_name: "example-org/repo-other",
                  private: true,
                  archived: false,
                  default_branch: "main",
                  updated_at: "2026-12-18T11:00:00Z",
                },
              ],
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
              },
            },
          );
        }
        return new Response(
          JSON.stringify({
            total_count: 3,
            repositories: [
              {
                id: 9000000952,
                full_name: "example-org/repo-synced-2",
                private: false,
                archived: false,
                default_branch: "develop",
                updated_at: "2026-12-18T12:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${u}`);
    }) as unknown as typeof fetch;

    syncApp = await createApp({
      config: testConfig({
        databaseUrl: process.env.TEST_DATABASE_URL!,
        githubIssues: {
          enabled: false,
          appId: 6002521,
          installationId: 187716338,
          privateKeyFile: pemPath,
        },
      }),
      githubClient: noGithub,
      githubRepoSyncFetch: fakeFetch,
      pool,
    });
    await syncApp.init();
  });

  afterAll(async () => {
    if (syncApp) await syncApp.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("denies unauthenticated (401) and non-admin roles (403); rejects cross-org (404) and extra body fields (400)", async () => {
    await api()
      .post("/projects/proj-gh-main/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .send({})
      .expect(401);

    for (const who of ["maintA", "viewerA", "pmAssigned", "pmUnassigned", "noRole"]) {
      await api()
        .post("/projects/proj-gh-main/github/linkable-repos/sync")
        .set("Origin", ORIGIN)
        .set("Cookie", as(who))
        .send({})
        .expect(403);
    }

    await api()
      .post("/projects/proj-gh-b/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(404);

    await api()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ extraField: "nope" })
      .expect(400);

    await api()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({ orgId: orgBId })
      .expect(400);
  });

  it("returns 503 github_app_not_configured when GitHub App is not configured", async () => {
    const res = await api()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(503);
    expect(res.body.message).toBe("github_app_not_configured");
  });

  it("returns 502 github_unavailable without partial writes when GitHub fails", async () => {
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, 187716338, 'example-org', 900000001)
       ON CONFLICT (installation_id) DO NOTHING`,
      [orgAId],
    );
    fetchMode = "fail";
    const res = await syncApi()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(502);
    expect(res.body.message).toBe("github_unavailable");
    expect(JSON.stringify(res.body)).not.toContain(fakeInstallToken);

    const auditCount = await pool.query<{ count: string }>(
      "SELECT count(*)::text FROM audit_events WHERE action = 'github.repos_synced'",
    );
    expect(Number(auditCount.rows[0]!.count)).toBe(0);
  });

  it("returns 409 sync_in_progress when advisory lock github_repo_sync is held", async () => {
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, 187716338, 'example-org', 900000001)
       ON CONFLICT (installation_id) DO NOTHING`,
      [orgAId],
    );
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      const lockRes = await holder.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired",
        [`github_repo_sync:${orgAId}`],
      );
      expect(lockRes.rows[0]!.acquired).toBe(true);

      const res = await syncApi()
        .post("/projects/proj-gh-empty/github/linkable-repos/sync")
        .set("Origin", ORIGIN)
        .set("Cookie", as("adminA"))
        .send({})
        .expect(409);
      expect(res.body.message).toBe("sync_in_progress");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("syncs paginated repos with minimal metadata:read token, records audit, updates linkable-repos, and enforces 30s cooldown (429)", async () => {
    await pool.query(
      `INSERT INTO org_github_installations (org_id, installation_id, account_login, created_by_github_user_id)
       VALUES ($1, 187716338, 'example-org', 900000001)
       ON CONFLICT (installation_id) DO NOTHING`,
      [orgAId],
    );
    fetchMode = "ok";
    const callsBefore = repoCallCount;

    const res = await syncApi()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(200);

    expect(LinkableGithubReposSyncResultSchema.parse(res.body)).toEqual({ seen: 3, upserted: 3 });
    expect(capturedTokenBody).toEqual({ permissions: { metadata: "read" } });
    expect(repoCallCount - callsBefore).toBe(2);

    // Newly synced repos and re-added repo-other (removed_at cleared) appear in linkable-repos;
    // absent repo-unlinked remains intact (not marked removed).
    const listRes = await syncApi()
      .get("/projects/proj-gh-empty/github/linkable-repos")
      .set("Cookie", as("adminA"))
      .expect(200);
    const linkable = LinkableGithubReposResponseSchema.parse(listRes.body);
    const names = linkable.repos.map((r) => r.fullName);
    expect(names).toContain("example-org/repo-synced-1");
    expect(names).toContain("example-org/repo-synced-2");
    expect(names).toContain("example-org/repo-other");
    expect(names).toContain("example-org/repo-unlinked");

    // Audit recorded with actor & counts, never containing token
    const auditRes = await pool.query<{
      org_id: string;
      actor_user_id: string;
      actor_github_user_id: string;
      target_type: string;
      target_id: string;
      metadata: { count_seen?: number; count_upserted?: number };
    }>(
      `SELECT org_id, actor_user_id, actor_github_user_id::text, target_type, target_id, metadata
         FROM audit_events
        WHERE action = 'github.repos_synced'
        ORDER BY id DESC`,
    );
    expect(auditRes.rows).toHaveLength(1);
    expect(auditRes.rows[0]!.org_id).toBe(orgAId);
    expect(auditRes.rows[0]!.actor_github_user_id).toBe("900000001");
    expect(auditRes.rows[0]!.actor_user_id).toBeTruthy();
    expect(auditRes.rows[0]!.target_type).toBe("github_installation");
    expect(auditRes.rows[0]!.target_id).toBe("187716338");
    expect(auditRes.rows[0]!.metadata).toMatchObject({ count_seen: 3, count_upserted: 3 });
    expect(JSON.stringify(auditRes.rows[0])).not.toContain(fakeInstallToken);

    // Immediate second sync within 30s -> 429 sync_cooldown without calling GitHub again
    const callsAfterSuccess = repoCallCount;
    const cdRes = await syncApi()
      .post("/projects/proj-gh-empty/github/linkable-repos/sync")
      .set("Origin", ORIGIN)
      .set("Cookie", as("adminA"))
      .send({})
      .expect(429);
    expect(cdRes.body.message).toBe("sync_cooldown");
    expect(repoCallCount).toBe(callsAfterSuccess);
  });
});

describe("UXR-19 GET /projects/:slug/github/status", () => {
  it("enforces 401, 403 for maintainer/viewer, and 404 for cross-org/missing project", async () => {
    await api().get("/projects/proj-gh-main/github/status").expect(401);

    for (const who of ["maintA", "viewerA"] as const) {
      await api().get("/projects/proj-gh-main/github/status").set("Cookie", as(who)).expect(403);
    }

    await api().get("/projects/proj-gh-b/github/status").set("Cookie", as("adminA")).expect(404);
    await api().get("/projects/does-not-exist/github/status").set("Cookie", as("adminA")).expect(404);
  });

  it("returns isolated org audit/repo counts, webhook timestamp, and never leaks App config secrets", async () => {
    const fakeKeyPath = "/fake/secret/github-app-key.pem";
    const fakeAppId = 999888777;
    const fakeInstallationId = 187716338;

    const statusApp = await createApp({
      config: testConfig({
        databaseUrl: process.env.TEST_DATABASE_URL!,
        githubWebhook: { enabled: true, secret: "a".repeat(32), appId: fakeAppId },
        githubIssues: {
          enabled: false,
          appId: fakeAppId,
          installationId: fakeInstallationId,
          privateKeyFile: fakeKeyPath,
        },
      }),
      pool,
      githubClient: noGithub,
    });
    await statusApp.init();

    try {
      // Seed webhook delivery
      const webhookTime = new Date("2026-12-19T07:30:00.000Z");
      await pool.query(
        `INSERT INTO github_webhook_deliveries (org_id, delivery_id, body_sha256, event, status, received_at)
         VALUES ($1, $2, $3, 'installation_repositories', 'received', $4)
         ON CONFLICT (delivery_id) DO NOTHING`,
        [orgAId, "uxr19-delivery-1", "1".repeat(64), webhookTime],
      );

      // Seed an older sync audit for Org A and a NEWER sync audit for Org B
      const orgASyncTime = new Date("2026-12-19T06:00:00.000Z");
      const orgBSyncTime = new Date("2026-12-19T09:00:00.000Z");
      await pool.query(
        `INSERT INTO audit_events (org_id, action, target_type, target_id, occurred_at)
         VALUES ($1, 'github.repos_synced', 'github_installation', '187716338', $2),
                ($3, 'github.repos_synced', 'github_installation', '187716338', $4)`,
        [orgAId, orgASyncTime, orgBId, orgBSyncTime],
      );

      // Query linkable-repos for Org A to verify exact count match
      const linkableRes = await request(statusApp.getHttpServer())
        .get("/projects/proj-gh-main/github/linkable-repos")
        .set("Cookie", as("adminA"))
        .expect(200);
      const expectedLinkableCount = LinkableGithubReposResponseSchema.parse(linkableRes.body).repos.length;

      const res = await request(statusApp.getHttpServer())
        .get("/projects/proj-gh-main/github/status")
        .set("Cookie", as("adminA"))
        .expect(200);

      const parsed = ProjectGithubConnectionStatusSchema.parse(res.body);
      expect(parsed.appConfigured).toBe(true);
      expect(parsed.webhookEnabled).toBe(true);
      expect(typeof parsed.syncEnabled).toBe("boolean");
      expect(parsed.lastWebhookAt).toBe(webhookTime.toISOString());
      // Must NOT return Org B's newer 09:00 sync audit (note: UXR-16 test above may have written a newer audit for Org A)
      expect(parsed.lastRepoSyncAt).not.toBe(orgBSyncTime.toISOString());
      expect(parsed.lastRepoSyncAt).not.toBeNull();
      expect(parsed.linkableRepoCount).toBe(expectedLinkableCount);
      expect(parsed.linkedRepoCount).toBeGreaterThanOrEqual(1);

      // Ensure no config IDs, paths, or secrets appear anywhere in the JSON response
      const rawJson = JSON.stringify(res.body);
      expect(rawJson).not.toContain(String(fakeAppId));
      expect(rawJson).not.toContain(String(fakeInstallationId));
      expect(rawJson).not.toContain(fakeKeyPath);
      expect(rawJson).not.toContain("appId");
      expect(rawJson).not.toContain("installationId");
      expect(rawJson).not.toContain("privateKeyFile");
    } finally {
      await statusApp.close();
    }
  });
});
