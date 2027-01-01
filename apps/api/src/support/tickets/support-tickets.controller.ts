import type {
  SupportAdminTicketDetail,
  SupportAdminTicketListResponse,
  SupportAnswerSuggestResponse,
  SupportTicketDuplicateLinkResponse,
  SupportTicketDuplicateUnlinkResponse,
  SupportTicketFixVerificationCreateResponse,
  SupportTicketFixVerificationGetResponse,
  SupportTicketHotfixLinkResponse,
  SupportTicketHotfixUnlinkResponse,
  SupportTicketSeverityDecisionResponse,
  SupportTicketStatusChangeResponse,
  SupportTicketStatusFeedbackPublishResponse,
  SupportTicketStatusFeedbackResponse,
  SupportTicketSuggestionsResponse,
  SupportTicketTaskCreateResponse,
} from "@aidevteam/contracts";
import { Body, Controller, Delete, Get, HttpCode, HttpException, HttpStatus, Param, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { getAuth, getOrg } from "../../rbac/auth-context";
import { RequirePermission } from "../../rbac/decorators";
import { SupportAnswerService } from "./support-answer.service";
import { SupportTicketsService } from "./support-tickets.service";

/**
 * Operator endpoints for viewing support tickets (P8-04A).
 * Requires support_ticket:read (org_admin, maintainer — Owner decision D-2026-12-11-02); viewer and
 * project_member are denied because tickets may contain end-user data.
 * Org scope comes strictly from session (getOrg); cross-org products/tickets return 404.
 */
@Controller("support/products/:id/tickets")
export class SupportTicketsController {
  constructor(
    private readonly ticketsService: SupportTicketsService,
    private readonly answerService: SupportAnswerService,
  ) {}

  @RequirePermission("support_ticket:read")
  @Get()
  async listTickets(
    @Req() req: Request,
    @Param("id") productId: string,
    @Query() query: unknown,
  ): Promise<SupportAdminTicketListResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.listAdminTickets(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      query,
    );
  }

  @RequirePermission("support_ticket:read")
  @Get(":ticketId")
  async getTicket(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportAdminTicketDetail> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.getAdminTicket(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Get(":ticketId/suggestions")
  async getTicketSuggestions(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportTicketSuggestionsResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.getTicketSuggestions(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
      },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Get(":ticketId/status-feedback")
  async getTicketStatusFeedback(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Query() query: unknown,
  ): Promise<SupportTicketStatusFeedbackResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.getTicketStatusFeedback(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      ticketId,
      query,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/status-feedback/publish")
  @HttpCode(201)
  async publishTicketStatusFeedback(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketStatusFeedbackPublishResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.publishTicketStatusFeedback(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/task")
  async createTaskFromTicket(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketTaskCreateResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const result = await this.ticketsService.createTaskFromTicket(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
    res.status(result.created ? 201 : 200);
    return result;
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/severity")
  @HttpCode(201)
  async recordSeverityDecision(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketSeverityDecisionResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.recordSeverityDecision(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/answer-suggestion")
  @HttpCode(200)
  async suggestAnswer(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportAnswerSuggestResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const result = await this.answerService.suggestAnswer(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException(
        { statusCode: 429, message: "support_answer_rate_limited", reason: "rate_limited" },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return result.body;
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/status")
  @HttpCode(200)
  async changeTicketStatus(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketStatusChangeResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.changeTicketStatus(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
  }

  @RequirePermission("support_ticket:read")
  @Put(":ticketId/duplicate-of")
  async setDuplicateOf(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketDuplicateLinkResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.setDuplicateOf(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
  }

  @RequirePermission("support_ticket:read")
  @Delete(":ticketId/duplicate-of")
  @HttpCode(200)
  async removeDuplicateOf(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportTicketDuplicateUnlinkResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.removeDuplicateOf(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        permissions: org.permissions,
      },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/hotfix")
  async linkHotfix(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketHotfixLinkResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    const result = await this.ticketsService.linkTicketHotfix(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
    res.status(result.created ? 201 : 200);
    return result;
  }

  @RequirePermission("support_ticket:read")
  @Delete(":ticketId/hotfix")
  @HttpCode(200)
  async unlinkHotfix(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportTicketHotfixUnlinkResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.unlinkTicketHotfix(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
        permissions: org.permissions,
      },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Get(":ticketId/fix-verification")
  async getFixVerification(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportTicketFixVerificationGetResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.getFixVerification(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post(":ticketId/fix-verification")
  @HttpCode(201)
  async recordFixVerification(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketFixVerificationCreateResponse> {
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.ticketsService.recordFixVerification(
      org.orgId,
      {
        userId: actor.userId,
        githubUserId: actor.githubUserId,
        roles: org.roles,
        permissions: org.permissions,
      },
      productId,
      ticketId,
      body,
    );
  }
}
