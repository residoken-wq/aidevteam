import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type {
  SupportEmbedFramePolicyResponse,
  SupportEmbedHandshakeResponse,
  SupportEmbedMessageCreateResponse,
  SupportEmbedMessageListResponse,
  SupportEmbedTicket,
  SupportEmbedTicketListResponse,
} from "@aidevteam/contracts";
import type { Request, Response } from "express";
import type { AppConfig } from "../config";
import { Public } from "../rbac/decorators";
import { APP_CONFIG } from "../tokens";
import { SupportEmbedService } from "./support-embed.service";
import { SupportTicketsService } from "./tickets/support-tickets.service";

function singleHeader(req: Request, name: string): string | undefined {
  const val = req.headers[name];
  return typeof val === "string" ? val : undefined;
}

/**
 * Public widget gateway endpoints (P8-02A).
 * Disabled by default: returns 404 unless SUPPORT_GATEWAY_ENABLED=true.
 */
@Controller("support/embed")
export class SupportEmbedController {
  constructor(
    private readonly embedService: SupportEmbedService,
    private readonly ticketsService: SupportTicketsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private ensureEnabled(): void {
    if (!this.config.supportGateway?.enabled) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }
  }

  @Public()
  @Get("frame-policy")
  async framePolicy(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query() query: unknown,
  ): Promise<SupportEmbedFramePolicyResponse> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.embedService.framePolicy(query);
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }

  @Public()
  @Post("handshake")
  @HttpCode(200)
  async handshake(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<SupportEmbedHandshakeResponse> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.embedService.handshake(body, req.ip ?? "unknown");
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }

  @Public()
  @Post("messages")
  @HttpCode(201)
  async postMessage(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<SupportEmbedMessageCreateResponse> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.embedService.postMessage(
      singleHeader(req, "authorization"),
      body,
      req.ip ?? "unknown",
    );
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }

  @Public()
  @Get("messages")
  async listMessages(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query() query: unknown,
  ): Promise<SupportEmbedMessageListResponse> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.embedService.listMessages(
      singleHeader(req, "authorization"),
      query,
      req.ip ?? "unknown",
    );
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }

  @Public()
  @Post("tickets")
  @HttpCode(201)
  async createTicket(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<SupportEmbedTicket> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.ticketsService.createEmbedTicket(
      singleHeader(req, "authorization"),
      body,
      req.ip ?? "unknown",
    );
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }

  @Public()
  @Get("tickets")
  async listTickets(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query() query: unknown,
  ): Promise<SupportEmbedTicketListResponse> {
    this.ensureEnabled();
    res.setHeader("Cache-Control", "no-store");
    const result = await this.ticketsService.listEmbedTickets(
      singleHeader(req, "authorization"),
      query,
      req.ip ?? "unknown",
    );
    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return result.body;
  }
}
