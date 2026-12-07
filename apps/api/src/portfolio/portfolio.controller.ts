import { Controller, Get, Query, Req } from "@nestjs/common";
import { PortfolioQuerySchema, type PortfolioResponse } from "@aidevteam/contracts";
import type { Request } from "express";
import { getAuth, getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { parseOr422 } from "../validation";
import { PortfolioService } from "./portfolio.service";

/**
 * Read-only executive portfolio dashboard endpoint (P7-04).
 * Org is always derived from the caller session; unknown query fields including org/org_id are rejected.
 */
@Controller("portfolio")
export class PortfolioController {
  constructor(private readonly portfolioService: PortfolioService) {}

  @RequirePermission("dashboard:read")
  @Get()
  async get(@Req() req: Request, @Query() query: unknown): Promise<PortfolioResponse> {
    const q = parseOr422(PortfolioQuerySchema, query);
    const org = getOrg(req);
    const auth = getAuth(req);
    return this.portfolioService.getPortfolio({
      orgId: org.orgId,
      userId: auth.userId,
      roles: org.roles,
      window: q.window,
      projectSlugs: q.project,
    });
  }
}
