import { Controller, Get, Req } from "@nestjs/common";
import type { OrgBudgetsResponse } from "@aidevteam/contracts";
import type { Request } from "express";
import { getOrg } from "../rbac/auth-context";
import { RequirePermission } from "../rbac/decorators";
import { BudgetsService } from "./budgets.service";

/**
 * Read-only budget dashboard endpoint for the active organization and its provider accounts (MO-15).
 * Scope (`orgId`) is taken exclusively from the authenticated session; query parameters are ignored.
 */
@Controller("budgets")
export class BudgetsController {
  constructor(private readonly budgetsService: BudgetsService) {}

  @RequirePermission("provider_account:read")
  @Get()
  async get(@Req() req: Request): Promise<OrgBudgetsResponse> {
    return this.budgetsService.getOrgBudgets(getOrg(req).orgId);
  }
}
