import { Controller, Get, Inject, NotFoundException, Param, Query, Req } from "@nestjs/common";
import {
  computeContractState,
  ProjectContractsQuerySchema,
  SlugSchema,
  truncateContractObjective,
  type ProjectContractsCounts,
  type ProjectContractsResponse,
  type ProjectContractSummary,
  type TaskStatus,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";

interface ProjectTaskContractRow {
  number: number;
  title: string;
  status: TaskStatus;
  contract: unknown;
  contract_approved_at: Date | null;
  contract_approved_sha256: string | null;
  approved_by_github_login: string | null;
  updated_at: Date;
}

@Controller("projects/:projectSlug/contracts")
export class ProjectContractsController {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  @RequirePermission("task:read")
  @Get()
  async list(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Query() query: unknown,
  ): Promise<ProjectContractsResponse> {
    if (!SlugSchema.safeParse(projectSlug).success) {
      throw new NotFoundException();
    }
    const q = parseOr422(ProjectContractsQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug,
    });

    const res = await this.pool.query<ProjectTaskContractRow>(
      `SELECT t.number,
              t.title,
              t.status,
              t.contract,
              t.contract_approved_at,
              t.contract_approved_sha256,
              u.github_login AS approved_by_github_login,
              t.updated_at
         FROM tasks t
         LEFT JOIN users u ON u.id = t.contract_approved_by
        WHERE t.org_id = $1 AND t.project_id = $2
        ORDER BY t.number ASC`,
      [org.orgId, project.id],
    );

    const counts: ProjectContractsCounts = {
      pending: 0,
      approved: 0,
      stale: 0,
      missing: 0,
      all: res.rows.length,
    };

    const cursorNum = q.cursor ? Number(q.cursor) : null;
    const filtered: ProjectContractSummary[] = [];

    for (const row of res.rows) {
      const { contractState, contractSha256, parsedContract } = computeContractState(
        row.contract,
        row.contract_approved_at,
        row.contract_approved_sha256,
      );
      counts[contractState] += 1;

      if (q.status !== "all" && contractState !== q.status) {
        continue;
      }
      if (cursorNum !== null && row.number <= cursorNum) {
        continue;
      }

      filtered.push({
        number: row.number,
        title: row.title,
        taskStatus: row.status,
        contractState,
        contractSha256,
        objective: parsedContract ? truncateContractObjective(parsedContract.objective) : null,
        acceptanceCriteria: parsedContract ? parsedContract.acceptanceCriteria : [],
        allowedPaths: parsedContract ? parsedContract.allowedPaths : [],
        forbiddenPaths: parsedContract ? parsedContract.forbiddenPaths : [],
        testCommands: parsedContract ? parsedContract.testCommands : [],
        approvedAt: row.contract_approved_at ? row.contract_approved_at.toISOString() : null,
        approvedByGithubLogin: row.approved_by_github_login ?? null,
        updatedAt: row.updated_at.toISOString(),
      });
    }

    const hasMore = filtered.length > q.limit;
    const items = hasMore ? filtered.slice(0, q.limit) : filtered;
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? String(last.number) : null;

    return { items, nextCursor, counts };
  }
}
