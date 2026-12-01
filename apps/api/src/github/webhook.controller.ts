import {
  Controller,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { GithubWebhookResponse } from "@aidevteam/contracts";
import type { Request, Response } from "express";
import type { AppConfig } from "../config";
import { Public } from "../rbac/decorators";
import { APP_CONFIG } from "../tokens";
import { WebhookService } from "./webhook.service";

function singleHeader(req: Request, name: string): string | undefined {
  const val = req.headers[name];
  return typeof val === "string" ? val : undefined;
}

/**
 * Receives GitHub webhooks. Authenticated solely by X-Hub-Signature-256 HMAC verification
 * (never session/cookie/CSRF/Origin).
 */
@Controller("webhooks")
export class WebhookController {
  constructor(
    private readonly webhookService: WebhookService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Post("github")
  async receive(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GithubWebhookResponse> {
    if (!this.config.githubWebhook.enabled) {
      throw new NotFoundException({ statusCode: 404, message: "not_found" });
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await this.webhookService.receive({
      rawBody,
      signature256: singleHeader(req, "x-hub-signature-256"),
      event: singleHeader(req, "x-github-event"),
      deliveryId: singleHeader(req, "x-github-delivery"),
      targetType: singleHeader(req, "x-github-hook-installation-target-type"),
      targetId: singleHeader(req, "x-github-hook-installation-target-id"),
      hookId: singleHeader(req, "x-github-hook-id"),
      clientIp: req.ip ?? "unknown",
    });

    if (result.kind === "rate_limited") {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException({ statusCode: 429, message: "rate_limited" }, HttpStatus.TOO_MANY_REQUESTS);
    }

    res.status(result.httpStatus);
    return result.body;
  }
}
