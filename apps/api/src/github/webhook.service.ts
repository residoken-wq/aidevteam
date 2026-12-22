import {
  GithubWebhookHeadersSchema,
  isAllowedGithubWebhookEvent,
  redactDeep,
  type GithubWebhookResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  PayloadTooLargeException,
  UnauthorizedException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { RateLimitService, type RateLimitRule } from "../rate-limit";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { legacyInstallationFallbackFromConfig, orgForInstallation } from "./org-installation";
import { verifyGithubSignature } from "./signature";

export const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;

export const GITHUB_WEBHOOK_RATE_LIMIT: RateLimitRule = {
  scope: "github.webhook",
  limit: 600,
  windowSeconds: 60,
};

export interface ReceiveWebhookInput {
  rawBody: Buffer;
  signature256: string | undefined;
  event: string | undefined;
  deliveryId: string | undefined;
  targetType: string | undefined;
  targetId: string | undefined;
  hookId: string | undefined;
  clientIp: string;
}

export type ReceiveWebhookResult =
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "handled"; httpStatus: 200 | 202; body: GithubWebhookResponse };

@Injectable()
export class WebhookService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly rateLimit: RateLimitService,
  ) {}

  async receive(input: ReceiveWebhookInput): Promise<ReceiveWebhookResult> {
    if (input.rawBody.length > MAX_WEBHOOK_BODY_BYTES) {
      throw new PayloadTooLargeException({ statusCode: 413, message: "payload_too_large" });
    }

    const limit = await this.rateLimit.hit(GITHUB_WEBHOOK_RATE_LIMIT, input.clientIp);
    if (!limit.allowed) {
      return { kind: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds };
    }

    const parsedHeaders = GithubWebhookHeadersSchema.safeParse({
      signature256: input.signature256,
      event: input.event,
      deliveryId: input.deliveryId,
    });
    if (!parsedHeaders.success) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_webhook_headers" });
    }
    const headers = parsedHeaders.data;

    const secret = this.config.githubWebhook.secret;
    if (!secret || !verifyGithubSignature(input.rawBody, headers.signature256, secret)) {
      await writeAudit(this.pool, {
        action: "github.webhook_signature_invalid",
        targetType: "github_webhook",
        targetId: headers.deliveryId,
        requestId: headers.deliveryId,
        metadata: {
          ip: input.clientIp,
          event: headers.event,
          deliveryId: headers.deliveryId,
        },
      });
      throw new UnauthorizedException({ statusCode: 401, message: "invalid_signature" });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.rawBody.toString("utf8"));
    } catch {
      throw new BadRequestException({ statusCode: 400, message: "invalid_json" });
    }
    if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
      throw new BadRequestException({ statusCode: 400, message: "invalid_json" });
    }
    const payloadObj = parsedJson as Record<string, unknown>;

    // UNVERIFIED: GitHub App webhook docs indicate X-GitHub-Hook-Installation-Target-Type='integration'
    // and X-GitHub-Hook-Installation-Target-ID=<App ID> identify the target GitHub App.
    if (this.config.githubWebhook.appId !== null) {
      const expectedAppId = String(this.config.githubWebhook.appId);
      if (
        !input.targetType ||
        !input.targetId ||
        input.targetType !== "integration" ||
        input.targetId !== expectedAppId
      ) {
        await writeAudit(this.pool, {
          action: "github.webhook_app_mismatch",
          targetType: "github_webhook",
          targetId: headers.deliveryId,
          requestId: headers.deliveryId,
          metadata: {
            ip: input.clientIp,
            event: headers.event,
            deliveryId: headers.deliveryId,
            targetType: input.targetType ? input.targetType.slice(0, 64) : null,
            targetId: input.targetId ? input.targetId.slice(0, 64) : null,
          },
        });
        throw new ForbiddenException({ statusCode: 403, message: "app_mismatch" });
      }
    }

    const bodySha256 = createHash("sha256").update(input.rawBody).digest("hex");
    const action = typeof payloadObj.action === "string" ? payloadObj.action.slice(0, 128) : null;
    const installationId = extractPositiveInt(
      typeof payloadObj.installation === "object" && payloadObj.installation !== null
        ? (payloadObj.installation as { id?: unknown }).id
        : undefined,
    );
    // MO-07 (ADR-011 §2.3): route by the HMAC-verified payload's installation.id only, never by owner/repo name.
    // An installation not registered to any org is stored with org_id = NULL and not processed further.
    const orgId =
      installationId === null
        ? null
        : await orgForInstallation(
            this.pool,
            installationId,
            legacyInstallationFallbackFromConfig(this.config),
          );
    const allowed = isAllowedGithubWebhookEvent(headers.event) && orgId !== null;
    const status = allowed ? "received" : "ignored";
    const storedPayload = allowed ? redactDeep(payloadObj) : null;
    // UNVERIFIED: X-GitHub-Hook-ID header and payload.hook_id carry the webhook configuration ID.
    const hookId =
      extractPositiveIntHeader(input.hookId) ?? extractPositiveInt(payloadObj.hook_id);

    const inserted = await this.pool.query<{ id: string }>(
      `INSERT INTO github_webhook_deliveries (
         delivery_id, body_sha256, event, action, installation_id, hook_id, status, payload, org_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        headers.deliveryId,
        bodySha256,
        headers.event,
        action,
        installationId,
        hookId,
        status,
        storedPayload === null ? null : JSON.stringify(storedPayload),
        orgId,
      ],
    );

    if (
      inserted.rowCount !== 0 &&
      orgId === null &&
      isAllowedGithubWebhookEvent(headers.event)
    ) {
      await writeAudit(this.pool, {
        action: "github.webhook_unknown_installation",
        targetType: "github_webhook_delivery",
        targetId: inserted.rows[0]?.id ?? null,
        requestId: headers.deliveryId,
        metadata: { event: headers.event, installationId, deliveryId: headers.deliveryId },
      });
    }

    if (inserted.rowCount === 0) {
      const existing = await this.pool.query<{ id: string; delivery_id: string; body_sha256: string }>(
        `SELECT id, delivery_id, body_sha256
           FROM github_webhook_deliveries
          WHERE delivery_id = $1 OR body_sha256 = $2`,
        [headers.deliveryId, bodySha256],
      );
      const hasSameDeliveryId = existing.rows.some((r) => r.delivery_id === headers.deliveryId);
      const sameBodyRow = existing.rows.find((r) => r.body_sha256 === bodySha256);
      if (!hasSameDeliveryId && sameBodyRow) {
        await writeAudit(this.pool, {
          action: "github.webhook_replay_suspected",
          targetType: "github_webhook_delivery",
          targetId: sameBodyRow.id,
          requestId: headers.deliveryId,
          metadata: {
            ip: input.clientIp,
            event: headers.event,
            deliveryId: headers.deliveryId,
            originalDeliveryId: sameBodyRow.delivery_id,
            bodySha256,
          },
        });
      }
      return { kind: "handled", httpStatus: 200, body: { status: "duplicate" } };
    }

    return {
      kind: "handled",
      httpStatus: 202,
      body: { status: allowed ? "accepted" : "ignored" },
    };
  }
}

function extractPositiveInt(val: unknown): number | null {
  return typeof val === "number" && Number.isSafeInteger(val) && val > 0 ? val : null;
}

function extractPositiveIntHeader(val: string | undefined): number | null {
  if (!val || !/^[1-9]\d{0,15}$/.test(val)) return null;
  const n = Number(val);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
