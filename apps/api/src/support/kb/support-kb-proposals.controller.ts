import type {
  SupportKbProposalListResponse,
  SupportKbProposalRecord,
} from "@aidevteam/contracts";
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { getAuth, getOrg } from "../../rbac/auth-context";
import { RequirePermission } from "../../rbac/decorators";
import { SupportKbProposalsService } from "./support-kb-proposals.service";

/**
 * Operator endpoints for Support KB edit proposals from CSKH feedback (P9-06B).
 * - maintainer & org_admin may read and create proposals; viewer & project_member are denied.
 * - only org_admin may approve or reject proposals (four-eyes enforced against created_by_github_user_id).
 * - org scope comes strictly from session (getOrg); cross-org resources return 404.
 */
@Controller("support/products/:id/kb/proposals")
export class SupportKbProposalsController {
  constructor(private readonly proposalsService: SupportKbProposalsService) {}

  @RequirePermission("support_kb_proposal:create")
  @Post()
  @HttpCode(201)
  async createProposal(
    @Req() req: Request,
    @Param("id") productId: string,
    @Body() body: unknown,
  ): Promise<SupportKbProposalRecord> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.proposalsService.createProposal(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      body,
    );
  }

  @RequirePermission("support_kb_proposal:read")
  @Get()
  async listProposals(
    @Req() req: Request,
    @Param("id") productId: string,
    @Query() query: unknown,
  ): Promise<SupportKbProposalListResponse> {
    const org = getOrg(req);
    return this.proposalsService.listProposals(org.orgId, productId, query);
  }

  @RequirePermission("support_kb_proposal:read")
  @Get(":proposalId")
  async getProposal(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("proposalId") proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const org = getOrg(req);
    return this.proposalsService.getProposal(org.orgId, productId, proposalId);
  }

  @RequirePermission("support_kb_proposal:review")
  @Post(":proposalId/approve")
  @HttpCode(200)
  async approveProposal(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("proposalId") proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.proposalsService.approveProposal(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      proposalId,
    );
  }

  @RequirePermission("support_kb_proposal:review")
  @Post(":proposalId/reject")
  @HttpCode(200)
  async rejectProposal(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("proposalId") proposalId: string,
  ): Promise<SupportKbProposalRecord> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.proposalsService.rejectProposal(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      proposalId,
    );
  }
}
