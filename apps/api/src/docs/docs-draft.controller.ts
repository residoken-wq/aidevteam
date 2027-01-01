import type { DocsDraft, DocsDraftListResponse } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { verifyProjectScope } from "../rbac/project-scope";
import { DB_POOL } from "../tokens";
import { DocsDraftService } from "./docs-draft.service";

/**
 * Release documentation draft endpoints (P9-01B / P9-01C).
 * - org_id comes strictly from session (`getOrg(req)`), never from request body.
 * - project scope is verified via `verifyProjectScope` (cross-org / unknown project returns 404).
 * - review/publish are bound to the content digest and refused for authors (P9-05C); PUBLISHED marks DB only.
 */
@Controller("projects/:slug/docs-drafts")
export class DocsDraftController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly docsDraftService: DocsDraftService,
  ) {}

  @RequirePermission("docs_draft:generate")
  @Post()
  @HttpCode(201)
  async generate(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Body() body: unknown,
  ): Promise<DocsDraft> {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    return this.docsDraftService.generateDraft({
      orgId: org.orgId,
      projectId: project.id,
      actor: { userId: auth.userId, githubUserId: auth.githubUserId },
      body,
    });
  }

  @RequirePermission("docs_draft:read")
  @Get()
  async list(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Query() query: unknown,
  ): Promise<DocsDraftListResponse> {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug: slug,
    });

    return this.docsDraftService.listDrafts(org.orgId, project.id, query);
  }

  @RequirePermission("docs_draft:read")
  @Get(":id")
  async get(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("id") id: string,
  ): Promise<DocsDraft> {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "read",
      projectSlug: slug,
    });

    return this.docsDraftService.getDraft(org.orgId, project.id, id);
  }

  @RequirePermission("docs_draft:review")
  @Post(":id/review")
  @HttpCode(200)
  async review(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ): Promise<DocsDraft> {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    return this.docsDraftService.reviewDraft(
      org.orgId,
      project.id,
      id,
      { userId: auth.userId, githubUserId: auth.githubUserId },
      body,
    );
  }

  @RequirePermission("docs_draft:publish")
  @Post(":id/publish")
  @HttpCode(200)
  async publish(
    @Req() req: Request,
    @Param("slug") slug: string,
    @Param("id") id: string,
  ): Promise<DocsDraft> {
    const org = getOrg(req);
    const auth = getAuth(req);
    const project = await verifyProjectScope({
      pool: this.pool,
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      requiredAccess: "write",
      projectSlug: slug,
    });

    return this.docsDraftService.publishDraft(org.orgId, project.id, id, {
      userId: auth.userId,
      githubUserId: auth.githubUserId,
    });
  }
}
