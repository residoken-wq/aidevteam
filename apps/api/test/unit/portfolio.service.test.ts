import { PortfolioResponseSchema } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { describe, expect, it } from "vitest";
import { PortfolioService } from "../../src/portfolio/portfolio.service";
import { testConfig } from "../helpers";

interface MockProject {
  id: string;
  org_id: string;
  slug: string;
  name: string;
  archived_at: Date | null;
}

interface MockRun {
  org_id: string;
  project_id: string;
  status: string;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  available_at: Date;
  error_code: string | null;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

describe("PortfolioService (unit)", () => {
  const orgId = "a0000000-0000-4000-8000-000000000001";
  const otherOrgId = "a0000000-0000-4000-8000-000000000002";
  const proj1Id = "b0000000-0000-4000-8000-000000000001";
  const proj2Id = "b0000000-0000-4000-8000-000000000002";
  const assignedUserId = "c0000000-0000-4000-8000-000000000001";
  const now = new Date("2026-12-07T00:00:00.000Z");

  const projects: MockProject[] = [
    { id: proj1Id, org_id: orgId, slug: "alpha-proj", name: "Alpha", archived_at: null },
    { id: proj2Id, org_id: orgId, slug: "beta-proj", name: "Beta", archived_at: null },
  ];
  const assigned = new Set<string>([`${assignedUserId}:${proj1Id}`]);
  const runs: MockRun[] = [
    {
      org_id: otherOrgId,
      project_id: proj1Id,
      status: "FAILED",
      queued_at: new Date(now.getTime() - 600_000),
      started_at: new Date(now.getTime() - 500_000),
      finished_at: new Date(now.getTime() - 400_000),
      available_at: new Date(now.getTime() - 600_000),
      error_code: "cross_org_err",
      lease_expires_at: null,
      last_heartbeat_at: null,
      stopped_at: null,
    },
  ];

  function makeScopeAwarePool() {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        if (sql.includes("SELECT now()")) {
          return { rows: [{ now }] };
        }
        if (sql.includes("FROM projects p")) {
          const hasOrgFilter = sql.includes("p.org_id = $1");
          const hasAssignmentFilter = sql.includes("project_assignments");
          const filtered = projects.filter((p) => {
            if (hasOrgFilter && p.org_id !== params[0]) return false;
            if (p.archived_at !== null) return false;
            if (hasAssignmentFilter) {
              const uid = params[params.length - 1] as string;
              if (!assigned.has(`${uid}:${p.id}`)) return false;
            }
            return true;
          });
          return { rows: filtered.map((p) => ({ id: p.id, slug: p.slug, name: p.name })) };
        }
        if (sql.includes("FROM agent_runs ar")) {
          const hasRunOrgFilter = sql.includes("ar.org_id = $1");
          const projIds = (params.find((p) => Array.isArray(p)) ?? []) as string[];
          const filtered = runs.filter(
            (r) => (!hasRunOrgFilter || r.org_id === params[0]) && projIds.includes(r.project_id),
          );
          return { rows: filtered };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    return { pool, queries };
  }

  it("filters by project_assignments when roles lack org-wide read access (project_member)", async () => {
    const { pool, queries } = makeScopeAwarePool();
    const svc = new PortfolioService(pool, testConfig());

    const res = await svc.getPortfolio({
      orgId,
      userId: assignedUserId,
      roles: ["project_member"],
      window: "7d",
      projectSlugs: [],
    });

    expect(PortfolioResponseSchema.safeParse(res).success).toBe(true);
    expect(res.items.map((i) => i.project.slug)).toEqual(["alpha-proj"]);
    expect(res.items[0]!.runs.failure_rate).toBeNull();
    expect(res.items[0]!.links).toEqual({
      project: "/projects/alpha-proj/tasks",
      tasks: "/tasks?project=alpha-proj",
      metrics: "/metrics?window=7d",
      approvals: "/approvals",
    });

    const projectQuery = queries.find((q) => q.sql.includes("FROM projects p"));
    expect(projectQuery?.sql).toContain("project_assignments");
    expect(projectQuery?.params).toContain(assignedUserId);
  });

  it("returns all unarchived org projects for org-wide read role (viewer) without assignment filter", async () => {
    const { pool, queries } = makeScopeAwarePool();
    const svc = new PortfolioService(pool, testConfig());

    const res = await svc.getPortfolio({
      orgId,
      userId: assignedUserId,
      roles: ["viewer"],
      window: "30d",
      projectSlugs: [],
    });

    expect(res.items.map((i) => i.project.slug)).toEqual(["alpha-proj", "beta-proj"]);
    const projectQuery = queries.find((q) => q.sql.includes("FROM projects p"));
    expect(projectQuery?.sql).not.toContain("project_assignments");
    // Fixed query count (now + projects + 6 batched queries), never N+1
    expect(queries).toHaveLength(8);
  });

  it("returns empty items immediately when no projects match without querying child tables", async () => {
    const { pool, queries } = makeScopeAwarePool();
    const svc = new PortfolioService(pool, testConfig());

    const res = await svc.getPortfolio({
      orgId: "a0000000-0000-4000-8000-000000000099",
      userId: assignedUserId,
      roles: ["viewer"],
      window: "7d",
      projectSlugs: [],
    });

    expect(res.items).toEqual([]);
    expect(queries).toHaveLength(2);
  });
});
