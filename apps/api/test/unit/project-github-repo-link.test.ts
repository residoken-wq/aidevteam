import { NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import type { Pool, PoolClient } from "@aidevteam/db";
import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { ProjectGithubController } from "../../src/github/project-github.controller";
import { setAuth } from "../../src/rbac/auth-context";
import { testConfig } from "../helpers";

function makeReq(orgId: string, userId = "user-1", githubUserId = 900000001): Request {
  const req = {} as Request;
  setAuth(req, {
    sessionId: "sess-1",
    userId,
    githubUserId,
    githubLogin: "test-user-01",
    memberships: [{ orgId, orgSlug: "org-test-a", timezone: "Asia/Ho_Chi_Minh", roles: ["org_admin"] }],
    platformAdmin: false,
    org: {
      orgId,
      orgSlug: "org-test-a",
      timezone: "Asia/Ho_Chi_Minh",
      roles: ["org_admin"],
      permissions: new Set(["project:repo_link", "project:read"]),
    },
  });
  return req;
}

describe("ProjectGithubController repo link/unlink (unit, UXR-13)", () => {
  const orgA = "a0000000-0000-4000-8000-000000000001";
  const orgB = "a0000000-0000-4000-8000-000000000002";
  const projA1 = "p0000000-0000-4000-8000-000000000001";
  const projA2 = "p0000000-0000-4000-8000-000000000002";
  const projB1 = "p0000000-0000-4000-8000-000000000003";
  const projArchived = "p0000000-0000-4000-8000-000000000004";

  function createMockPool() {
    const projects = [
      { id: projA1, org_id: orgA, slug: "proj-a1", archived_at: null },
      { id: projA2, org_id: orgA, slug: "proj-a2", archived_at: null },
      { id: projB1, org_id: orgB, slug: "proj-b1", archived_at: null },
      { id: projArchived, org_id: orgA, slug: "proj-archived", archived_at: new Date("2026-12-01T00:00:00Z") },
    ];
    const repos = [
      { id: 9001, full_name: "example-org/repo-free", private: false, removed_at: null },
      { id: 9002, full_name: "example-org/repo-a2", private: true, removed_at: null },
      { id: 9003, full_name: "example-org/repo-b1", private: true, removed_at: null },
      { id: 9004, full_name: "example-org/repo-removed", private: false, removed_at: new Date("2026-12-01T00:00:00Z") },
    ];
    const links: Array<{ org_id: string; project_id: string; repo_id: number }> = [
      { org_id: orgA, project_id: projA2, repo_id: 9002 },
      { org_id: orgB, project_id: projB1, repo_id: 9003 },
    ];
    const audits: Array<{ action: string; orgId: string; actorUserId: string | null; actorGithubUserId: number | null }> = [];

    const queryFn = async (sql: string, params: unknown[] = []) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };

      if (sql.includes("SELECT id, slug, archived_at FROM projects WHERE org_id = $1 AND slug = $2")) {
        const found = projects.find((p) => p.org_id === params[0] && p.slug === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes("SELECT archived_at FROM projects WHERE org_id = $1 AND id = $2")) {
        const found = projects.find((p) => p.org_id === params[0] && p.id === params[1]);
        return { rows: found ? [{ archived_at: found.archived_at }] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes("FROM github_repositories gr") && sql.includes("pr_other.org_id <> $1")) {
        const orgId = params[0] as string;
        const rows = repos
          .filter((r) => r.removed_at === null && !links.some((l) => l.repo_id === r.id && l.org_id !== orgId))
          .map((r) => {
            const selfLink = links.find((l) => l.repo_id === r.id && l.org_id === orgId);
            const selfProj = selfLink ? projects.find((p) => p.id === selfLink.project_id) : undefined;
            return {
              full_name: r.full_name,
              private: r.private,
              linked_project_slug: selfProj?.slug ?? null,
            };
          });
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM github_repositories WHERE full_name = $1")) {
        const found = repos.find((r) => r.full_name === params[0]);
        return { rows: found ? [{ id: String(found.id), installation_id: null }] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes("SELECT org_id, project_id FROM project_repositories WHERE repo_id = $1")) {
        const rows = links.filter((l) => l.repo_id === params[0]);
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("INSERT INTO project_repositories")) {
        links.push({ org_id: params[0] as string, project_id: params[1] as string, repo_id: params[2] as number });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("DELETE FROM project_repositories")) {
        const idx = links.findIndex(
          (l) => l.org_id === params[0] && l.project_id === params[1] && l.repo_id === params[2],
        );
        if (idx >= 0) {
          links.splice(idx, 1);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        audits.push({
          orgId: params[0] as string,
          actorUserId: params[1] as string | null,
          actorGithubUserId: params[2] as number | null,
          action: params[3] as string,
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("FROM github_pull_requests")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected SQL in mock: ${sql}`);
    };

    const client = {
      query: queryFn,
      release: () => undefined,
    } as unknown as PoolClient;

    const pool = {
      query: queryFn,
      connect: async () => client,
    } as unknown as Pool;

    return { pool, links, audits };
  }

  it("lists linkable repos excluding other-org and removed repos, showing same-org linkedProjectSlug", async () => {
    const { pool } = createMockPool();
    const ctrl = new ProjectGithubController(pool, testConfig());

    const res = await ctrl.listLinkableRepos(makeReq(orgA), "proj-a1");
    expect(res.repos).toEqual([
      { fullName: "example-org/repo-free", private: false, linkedProjectSlug: null },
      { fullName: "example-org/repo-a2", private: true, linkedProjectSlug: "proj-a2" },
    ]);

    await expect(ctrl.listLinkableRepos(makeReq(orgA), "proj-b1")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("blocks cross-org link (409 repo_linked_other_org), same-org conflict (409), missing repo (404), orgId in body (422)", async () => {
    const { pool, audits } = createMockPool();
    const ctrl = new ProjectGithubController(pool, testConfig());

    await expect(
      ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/repo-free", orgId: orgB }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    await expect(
      ctrl.linkRepo(makeReq(orgA), "proj-archived", { fullName: "example-org/repo-free" }),
    ).rejects.toMatchObject({ response: { message: "project_archived" } });

    await expect(
      ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/repo-b1" }),
    ).rejects.toMatchObject({ response: { message: "repo_linked_other_org" } });

    await expect(
      ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/repo-a2" }),
    ).rejects.toMatchObject({ response: { message: "repo_linked_other_project" } });

    await expect(
      ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/missing" }),
    ).rejects.toMatchObject({ response: { message: "repo_not_found" } });

    expect(await ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/repo-free" })).toEqual({
      changed: true,
    });
    expect(await ctrl.linkRepo(makeReq(orgA), "proj-a1", { fullName: "example-org/repo-free" })).toEqual({
      changed: false,
    });
    expect(audits).toEqual([
      { action: "project.repo_linked", orgId: orgA, actorUserId: "user-1", actorGithubUserId: 900000001 },
    ]);
  });

  it("unlinks repo with audit and prevents unlinking another org's repo", async () => {
    const { pool, links, audits } = createMockPool();
    const ctrl = new ProjectGithubController(pool, testConfig());

    await expect(ctrl.unlinkRepo(makeReq(orgA), "proj-a1", "..", "evil")).rejects.toBeInstanceOf(NotFoundException);
    await expect(ctrl.unlinkRepo(makeReq(orgA), "proj-a1", "example-org", "missing")).rejects.toMatchObject({
      response: { message: "repo_not_found" },
    });

    // Cannot unlink Org B's repo via Org A's project
    expect(await ctrl.unlinkRepo(makeReq(orgA), "proj-a1", "example-org", "repo-b1")).toEqual({ changed: false });
    expect(links.some((l) => l.org_id === orgB && l.repo_id === 9003)).toBe(true);

    // Unlink Org A's own repo
    expect(await ctrl.unlinkRepo(makeReq(orgA), "proj-a2", "example-org", "repo-a2")).toEqual({ changed: true });
    expect(audits).toEqual([
      { action: "project.repo_unlinked", orgId: orgA, actorUserId: "user-1", actorGithubUserId: 900000001 },
    ]);
  });
});
