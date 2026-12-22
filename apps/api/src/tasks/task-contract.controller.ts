import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  Res,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  ApproveTaskContractRequestSchema,
  buildAgentPrompt,
  canonicalContractSha256,
  CreateGithubIssueRequestSchema,
  getEffectiveForbiddenPaths,
  isDenylistedPath,
  renderIssueFromContract,
  safeGithubHtmlUrl,
  SlugSchema,
  TaskContractSchema,
  type TaskContract,
  type TaskContractResponse,
  type TaskGithubIssue,
  type TaskPromptResponse,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import type { Request, Response } from "express";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { classifyGithubIssueError, GithubIssueService } from "../github/issue.service";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { hasOrgWideAccess, verifyProjectScope } from "../rbac/project-scope";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";

const NUMBER_RE = /^[1-9][0-9]{0,8}$/;

interface TaskRow {
  id: string;
  number: number;
  title: string;
  description: string | null;
  status: string;
  contract: TaskContract | null;
  contract_approved_at: Date | null;
  contract_approved_by: string | null;
  contract_approved_sha256: string | null;
  approved_by_github_user_id: string | null;
  approved_by_github_login: string | null;
  github_issue_repo_id: string | null;
  github_issue_repo_full_name: string | null;
  github_issue_number: number | null;
  github_issue_url: string | null;
  github_issue_created_at: Date | null;
}

interface LinkedRepoRow {
  id: string;
  full_name: string;
}

@Controller("projects/:projectSlug/tasks/:number")
export class TaskContractController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly githubIssueService: GithubIssueService,
  ) {}

  @RequirePermission("task:read")
  @Get("contract")
  async getContract(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
  ): Promise<TaskContractResponse> {
    const taskNumber = this.parseParams(projectSlug, number);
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

    const task = await this.findTask(this.pool, org.orgId, project.id, taskNumber);
    return this.toContractResponse(task);
  }

  @RequirePermission("task:write")
  @Put("contract")
  async putContract(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
    @Body() body: unknown,
  ): Promise<TaskContractResponse> {
    const taskNumber = this.parseParams(projectSlug, number);
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug,
    });

    const task = await this.findTask(this.pool, org.orgId, project.id, taskNumber);
    if (task.status === "DONE" || task.status === "CANCELLED") {
      throw new ConflictException({ statusCode: 409, message: "task_closed" });
    }

    let contract: TaskContract;
    try {
      contract = parseOr422(TaskContractSchema, body);
    } catch (err) {
      if (err instanceof UnprocessableEntityException) {
        const resp = err.getResponse() as {
          statusCode?: number;
          message?: string;
          issues?: Array<{ message?: string; problem?: string; path?: string }>;
        };
        if (resp.issues?.some((i) => i.message === "path_forbidden" || i.problem === "path_forbidden")) {
          throw new UnprocessableEntityException({
            statusCode: 422,
            message: "path_forbidden",
            issues: resp.issues,
          });
        }
      }
      throw err;
    }

    if (contract.allowedPaths.some(isDenylistedPath)) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "path_forbidden",
        issues: [{ path: "allowedPaths", message: "path_forbidden" }],
      });
    }

    await this.pool.query(
      "UPDATE tasks SET contract = $1, updated_at = now() WHERE org_id = $2 AND project_id = $3 AND number = $4",
      [JSON.stringify(contract), org.orgId, project.id, taskNumber],
    );

    await writeAudit(this.pool, {
      action: "task.contract_updated",
      orgId: org.orgId,
      actorUserId: auth.userId,
      actorGithubUserId: auth.githubUserId,
      targetType: "task",
      targetId: task.id,
      requestId: (req.headers["x-request-id"] as string) ?? null,
      metadata: {
        acceptanceCriteriaCount: contract.acceptanceCriteria.length,
        allowedPathsCount: contract.allowedPaths.length,
        forbiddenPathsCount: contract.forbiddenPaths.length,
        testCommandsCount: contract.testCommands.length,
        outOfScopeCount: contract.outOfScope.length,
      },
    });

    const updated = await this.findTask(this.pool, org.orgId, project.id, taskNumber);
    return this.toContractResponse(updated);
  }

  @RequirePermission("task:read")
  @Get("contract/prompt")
  async getPrompt(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
  ): Promise<TaskPromptResponse> {
    const taskNumber = this.parseParams(projectSlug, number);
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

    const task = await this.findTask(this.pool, org.orgId, project.id, taskNumber);
    const prompt = buildAgentPrompt(task, task.contract);
    return { prompt };
  }

  @RequirePermission("task:write")
  @Post("contract/approve")
  @HttpCode(200)
  async approveContract(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
    @Body() body: unknown,
  ): Promise<TaskContractResponse> {
    const taskNumber = this.parseParams(projectSlug, number);
    const parsedBody = ApproveTaskContractRequestSchema.safeParse(body ?? {});
    if (!parsedBody.success) {
      if (parsedBody.error.issues.some((i) => i.code === "unrecognized_keys")) {
        throw new BadRequestException({ statusCode: 400, message: "unrecognized_keys" });
      }
      throw new UnprocessableEntityException({
        statusCode: 422,
        message: "validation_failed",
        issues: parsedBody.error.issues.map((i) => ({
          path: i.path.map(String).join("."),
          message: i.message,
        })),
      });
    }
    const { expectedSha256 } = parsedBody.data;
    const { org, auth, project } = await this.requireOrgWideWriteScope(req, projectSlug);

    const client = await this.pool.connect();
    let settled = false;
    try {
      await client.query("BEGIN");
      const task = await this.findTask(client, org.orgId, project.id, taskNumber, true);

      const parsed = TaskContractSchema.safeParse(task.contract);
      if (!parsed.success) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "contract_missing" });
      }

      const sha256 = canonicalContractSha256(parsed.data);
      if (expectedSha256 !== undefined && expectedSha256 !== sha256) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "contract_changed" });
      }

      if (task.contract_approved_at !== null && task.contract_approved_sha256 === sha256) {
        await client.query("COMMIT");
        settled = true;
        return this.toContractResponse(task);
      }

      await client.query(
        `UPDATE tasks
            SET contract_approved_at = now(),
                contract_approved_by = $1,
                contract_approved_sha256 = $2,
                updated_at = now()
          WHERE id = $3 AND org_id = $4`,
        [auth.userId, sha256, task.id, org.orgId],
      );

      await writeAudit(client, {
        action: "task.contract_approved",
        orgId: org.orgId,
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "task",
        targetId: task.id,
        requestId: (req.headers["x-request-id"] as string) ?? null,
        metadata: {
          taskNumber,
          sha256,
        },
      });

      const updated = await this.findTask(client, org.orgId, project.id, taskNumber);
      await client.query("COMMIT");
      settled = true;
      return this.toContractResponse(updated);
    } catch (err) {
      if (!settled) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  @RequirePermission("task:write")
  @Delete("contract/approve")
  @HttpCode(200)
  async revokeContractApproval(
    @Req() req: Request,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
  ): Promise<TaskContractResponse> {
    const taskNumber = this.parseParams(projectSlug, number);
    const { org, auth, project } = await this.requireOrgWideWriteScope(req, projectSlug);

    const client = await this.pool.connect();
    let settled = false;
    try {
      await client.query("BEGIN");
      let task = await this.findTask(client, org.orgId, project.id, taskNumber, true);

      if (task.contract_approved_at !== null) {
        await client.query(
          `UPDATE tasks
              SET contract_approved_at = NULL,
                  contract_approved_by = NULL,
                  contract_approved_sha256 = NULL,
                  updated_at = now()
            WHERE id = $1 AND org_id = $2`,
          [task.id, org.orgId],
        );

        await writeAudit(client, {
          action: "task.contract_approval_revoked",
          orgId: org.orgId,
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          targetType: "task",
          targetId: task.id,
          requestId: (req.headers["x-request-id"] as string) ?? null,
          metadata: {
            taskNumber,
          },
        });

        task = await this.findTask(client, org.orgId, project.id, taskNumber);
      }

      await client.query("COMMIT");
      settled = true;
      return this.toContractResponse(task);
    } catch (err) {
      if (!settled) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  @RequirePermission("task:write")
  @Post("github-issue")
  @HttpCode(201)
  async createGithubIssue(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("projectSlug") projectSlug: string,
    @Param("number") number: string,
    @Body() body: unknown,
  ): Promise<TaskGithubIssue> {
    const taskNumber = this.parseParams(projectSlug, number);
    const { org, auth, project } = await this.requireOrgWideWriteScope(req, projectSlug);

    if (!this.githubIssueService.isEnabled()) {
      throw new NotFoundException();
    }

    const input = parseOr422(CreateGithubIssueRequestSchema, body);
    const requestId = (req.headers["x-request-id"] as string) ?? null;

    const client = await this.pool.connect();
    let settled = false;
    try {
      await client.query("BEGIN");
      const task = await this.findTask(client, org.orgId, project.id, taskNumber, true);

      const repoRes = await client.query<LinkedRepoRow>(
        `SELECT gr.id::text AS id, gr.full_name
           FROM project_repositories pr
           JOIN github_repositories gr ON gr.id = pr.repo_id
          WHERE pr.org_id = $1
            AND pr.project_id = $2
            AND pr.repo_id = $3
            AND gr.removed_at IS NULL`,
        [org.orgId, project.id, input.repoId],
      );
      const repoRow = repoRes.rows[0];
      if (!repoRow) {
        await client.query("ROLLBACK");
        settled = true;
        throw new NotFoundException();
      }

      const existingIssue = this.toGithubIssueDto(task);
      if (existingIssue !== null) {
        await client.query("COMMIT");
        settled = true;
        res.status(HttpStatus.OK);
        return existingIssue;
      }

      const parsedContract = TaskContractSchema.safeParse(task.contract);
      if (!parsedContract.success) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "contract_not_approved" });
      }

      const currentSha256 = canonicalContractSha256(parsedContract.data);
      if (
        task.contract_approved_at === null ||
        task.contract_approved_sha256 === null ||
        task.contract_approved_sha256 !== currentSha256
      ) {
        await client.query("ROLLBACK");
        settled = true;
        throw new ConflictException({ statusCode: 409, message: "contract_not_approved" });
      }

      const rendered = renderIssueFromContract(
        { id: task.id, number: task.number, title: task.title },
        parsedContract.data,
        { projectSlug: project.slug, publicBaseUrl: this.config.publicBaseUrl },
      );

      let created: { number: number; htmlUrl: string };
      try {
        created = await this.githubIssueService.createIssue({
          orgId: org.orgId,
          repoId: input.repoId,
          fullName: repoRow.full_name,
          title: rendered.title,
          body: rendered.body,
        });
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        settled = true;
        const errorKind = classifyGithubIssueError(err);
        await writeAudit(this.pool, {
          action: "github.issue_create_failed",
          orgId: org.orgId,
          actorUserId: auth.userId,
          actorGithubUserId: auth.githubUserId,
          targetType: "task",
          targetId: task.id,
          requestId,
          metadata: {
            taskNumber,
            repoId: input.repoId,
            errorKind,
          },
        });
        throw new BadGatewayException({ statusCode: 502, message: errorKind });
      }

      const updatedRes = await client.query<{ github_issue_created_at: Date }>(
        `UPDATE tasks
            SET github_issue_repo_id = $1,
                github_issue_number = $2,
                github_issue_url = $3,
                github_issue_created_at = now(),
                updated_at = now()
          WHERE id = $4 AND org_id = $5
        RETURNING github_issue_created_at`,
        [input.repoId, created.number, created.htmlUrl, task.id, org.orgId],
      );

      await writeAudit(client, {
        action: "github.issue_created",
        orgId: org.orgId,
        actorUserId: auth.userId,
        actorGithubUserId: auth.githubUserId,
        targetType: "task",
        targetId: task.id,
        requestId,
        metadata: {
          taskNumber,
          repoId: input.repoId,
          issueNumber: created.number,
        },
      });

      await client.query("COMMIT");
      settled = true;

      return {
        repoId: input.repoId,
        repoFullName: repoRow.full_name,
        number: created.number,
        url: safeGithubHtmlUrl(created.htmlUrl),
        createdAt: updatedRes.rows[0]!.github_issue_created_at.toISOString(),
      };
    } catch (err) {
      if (!settled) {
        await client.query("ROLLBACK").catch(() => undefined);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private parseParams(projectSlug: string, number: string): number {
    if (!NUMBER_RE.test(number) || !SlugSchema.safeParse(projectSlug).success) {
      throw new NotFoundException();
    }
    return Number(number);
  }

  private async requireOrgWideWriteScope(req: Request, projectSlug: string) {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug,
    });
    if (!hasOrgWideAccess(org.roles, "write")) {
      throw new ForbiddenException();
    }
    return { org, auth, project };
  }

  private async findTask(
    db: Pool | PoolClient,
    orgId: string,
    projectId: string,
    number: number,
    forUpdate = false,
  ): Promise<TaskRow> {
    const lockClause = forUpdate ? " FOR UPDATE OF t" : "";
    const res = await db.query<TaskRow>(
      `SELECT t.id,
              t.number,
              t.title,
              t.description,
              t.status,
              t.contract,
              t.contract_approved_at,
              t.contract_approved_by,
              t.contract_approved_sha256,
              u.github_user_id::text AS approved_by_github_user_id,
              u.github_login AS approved_by_github_login,
              t.github_issue_repo_id::text AS github_issue_repo_id,
              gr.full_name AS github_issue_repo_full_name,
              t.github_issue_number,
              t.github_issue_url,
              t.github_issue_created_at
         FROM tasks t
         LEFT JOIN users u ON u.id = t.contract_approved_by
         LEFT JOIN github_repositories gr ON gr.id = t.github_issue_repo_id
        WHERE t.org_id = $1 AND t.project_id = $2 AND t.number = $3${lockClause}`,
      [orgId, projectId, number],
    );
    const task = res.rows[0];
    if (!task) throw new NotFoundException();
    return task;
  }

  private toGithubIssueDto(task: TaskRow): TaskGithubIssue | null {
    if (
      task.github_issue_repo_id === null ||
      task.github_issue_number === null ||
      task.github_issue_created_at === null
    ) {
      return null;
    }
    return {
      repoId: Number(task.github_issue_repo_id),
      repoFullName: task.github_issue_repo_full_name ?? String(task.github_issue_repo_id),
      number: task.github_issue_number,
      url: safeGithubHtmlUrl(task.github_issue_url),
      createdAt: task.github_issue_created_at.toISOString(),
    };
  }

  private toContractResponse(task: TaskRow): TaskContractResponse {
    let currentSha256: string | null = null;
    if (task.contract !== null) {
      const parsed = TaskContractSchema.safeParse(task.contract);
      currentSha256 = parsed.success
        ? canonicalContractSha256(parsed.data)
        : canonicalContractSha256(task.contract);
    }

    const approvedSha256 = task.contract_approved_sha256;
    const matchesCurrentContract = Boolean(
      task.contract_approved_at !== null &&
        approvedSha256 !== null &&
        currentSha256 !== null &&
        approvedSha256 === currentSha256,
    );

    return {
      contract: task.contract,
      effectiveForbiddenPaths: getEffectiveForbiddenPaths(task.contract),
      approval: {
        approvedAt: task.contract_approved_at ? task.contract_approved_at.toISOString() : null,
        approvedBy:
          task.contract_approved_by && task.approved_by_github_user_id !== null
            ? {
                userId: task.contract_approved_by,
                githubUserId: Number(task.approved_by_github_user_id),
                githubLogin: task.approved_by_github_login ?? null,
              }
            : null,
        approvedSha256,
        currentSha256,
        matchesCurrentContract,
      },
      githubIssue: this.toGithubIssueDto(task),
      githubIssuesEnabled: this.githubIssueService.isEnabled(),
    };
  }
}
