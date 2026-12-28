import type {
  SupportProductConnectorConfig,
  SupportTicketEvidenceLink,
  SupportTicketEvidenceLinkListResponse,
} from "@aidevteam/contracts";
import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { AppConfig } from "../../config";
import { getAuth, getOrg } from "../../rbac/auth-context";
import { RequirePermission } from "../../rbac/decorators";
import { APP_CONFIG } from "../../tokens";
import { SupportEvidenceService } from "./support-evidence.service";

/**
 * Admin endpoints for Sentry evidence connector config and ticket evidence links (P8-06C).
 * Disabled by default: returns 404 unless SUPPORT_EVIDENCE_CONNECTORS_ENABLED=true.
 * Org scope comes strictly from session (getOrg); cross-org/cross-product resources return 404.
 */
@Controller()
export class SupportEvidenceController {
  constructor(
    private readonly evidenceService: SupportEvidenceService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private ensureEnabled(): void {
    if (!this.config.supportEvidenceConnectors?.enabled) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }
  }

  @RequirePermission("support_product:read")
  @Get("support/products/:id/environments/:envId/connectors/sentry")
  async getSentryConnectorConfig(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("envId") envId: string,
  ): Promise<SupportProductConnectorConfig> {
    this.ensureEnabled();
    const org = getOrg(req);
    return this.evidenceService.getSentryConnectorConfig(org.orgId, productId, envId);
  }

  @RequirePermission("support_product:write")
  @Put("support/products/:id/environments/:envId/connectors/sentry")
  async putSentryConnectorConfig(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("envId") envId: string,
    @Body() body: unknown,
  ): Promise<SupportProductConnectorConfig> {
    this.ensureEnabled();
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.evidenceService.putSentryConnectorConfig(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      envId,
      body,
    );
  }

  @RequirePermission("support_ticket:read")
  @Get("support/products/:id/tickets/:ticketId/evidence-links")
  async listTicketEvidenceLinks(
    @Req() req: Request,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
  ): Promise<SupportTicketEvidenceLinkListResponse> {
    this.ensureEnabled();
    const org = getOrg(req);
    const actor = getAuth(req);
    return this.evidenceService.listTicketEvidenceLinks(
      org.orgId,
      { userId: actor.userId, githubUserId: actor.githubUserId },
      productId,
      ticketId,
    );
  }

  @RequirePermission("support_ticket:read")
  @Post("support/products/:id/tickets/:ticketId/evidence-links")
  async fetchAndLinkTicketEvidence(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("id") productId: string,
    @Param("ticketId") ticketId: string,
    @Body() body: unknown,
  ): Promise<SupportTicketEvidenceLink> {
    this.ensureEnabled();
    const org = getOrg(req);
    const actor = getAuth(req);
    const result = await this.evidenceService.fetchAndLinkTicketEvidence(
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
    res.status(result.created ? 201 : 200);
    return result.link;
  }
}
