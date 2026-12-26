import { redact } from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { readSmtpPassword, type AppConfig } from "../config";
import {
  createSmtpEmailTransport,
  NotificationEmailSender,
  type EmailTransport,
} from "../notifications/email-sender";
import {
  NOTICE_INFO_ONLY_NO_APPROVAL,
  NOTICE_SECURITY_INCIDENT,
} from "../notifications/email-template";
import { APP_CONFIG, DB_POOL, PROVIDER_SECRET_EMAIL_TRANSPORT } from "../tokens";

export type ProviderSecretChangeAction =
  | "provider.secret_set"
  | "provider.secret_rotated"
  | "provider.secret_cleared";

export interface ProviderSecretNotificationInput {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly accountId: string;
  readonly accountSlug: string;
  readonly provider: string;
  readonly action: ProviderSecretChangeAction;
  readonly keyHint: string | null;
  readonly actorGithubUserId: number;
  readonly occurredAt: string;
}

export interface ProviderSecretNotificationOutcome {
  readonly sent: boolean;
  readonly skipped?: boolean;
  readonly error?: boolean;
}

const ACTION_LABELS: Readonly<Record<ProviderSecretChangeAction, string>> = {
  "provider.secret_set": "đã đặt key",
  "provider.secret_rotated": "đã thay key",
  "provider.secret_cleared": "đã xoá key",
};

function sanitizeLine(value: string): string {
  return redact(value).replace(/[\r\n\0]+/g, " ").trim();
}

/**
 * Informational email notification when a provider API key is set, rotated, or cleared (SEC-3, ADR-015 §2.5).
 * When no email notification channel is configured (e.g., notificationEmail disabled or empty recipients),
 * skips silently without error while audit remains recorded. Never includes any secret value.
 */
@Injectable()
export class ProviderSecretNotificationService {
  private readonly logger = new Logger(ProviderSecretNotificationService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DB_POOL) private readonly pool: Pool,
    @Optional()
    @Inject(PROVIDER_SECRET_EMAIL_TRANSPORT)
    private readonly injectedTransport?: EmailTransport | null,
  ) {}

  isChannelConfigured(): boolean {
    const email = this.config.notificationEmail;
    return Boolean(
      email?.enabled &&
        email.host &&
        email.port &&
        email.user &&
        email.from &&
        email.to.length > 0,
    );
  }

  async notifyKeyChanged(
    input: ProviderSecretNotificationInput,
  ): Promise<ProviderSecretNotificationOutcome> {
    if (!this.isChannelConfigured()) {
      return { sent: false, skipped: true };
    }
    const email = this.config.notificationEmail!;
    let transport: EmailTransport | null = null;
    let ownsTransport = false;

    try {
      const adminsRes = await this.pool.query<{ github_user_id: number }>(
        `SELECT u.github_user_id
           FROM role_bindings rb
           JOIN roles r ON r.id = rb.role_id AND r.org_id = rb.org_id
           JOIN users u ON u.id = rb.user_id
          WHERE rb.org_id = $1
            AND r.key = 'org_admin'
            AND u.disabled_at IS NULL
          ORDER BY u.github_user_id ASC`,
        [input.orgId],
      );
      const orgAdminIds = adminsRes.rows.map((r) => r.github_user_id);

      const actionLabel = ACTION_LABELS[input.action];
      const orgSlug = sanitizeLine(input.orgSlug);
      const accountSlug = sanitizeLine(input.accountSlug);
      const subject = `[Control Center] ${actionLabel} (${orgSlug}/${accountSlug})`;
      const text = [
        `Event: ${input.action} (${actionLabel})`,
        `Org: ${orgSlug}`,
        `Provider Account: ${accountSlug} (${input.accountId})`,
        `Provider: ${sanitizeLine(input.provider)}`,
        `Key Hint: ${input.keyHint ? `...${sanitizeLine(input.keyHint)}` : "none"}`,
        `Actor GitHub User ID: ${input.actorGithubUserId}`,
        `Org Admins (GitHub User IDs): ${orgAdminIds.length > 0 ? orgAdminIds.join(", ") : "none"}`,
        `Time (UTC): ${sanitizeLine(input.occurredAt)}`,
        "",
        NOTICE_INFO_ONLY_NO_APPROVAL,
        NOTICE_SECURITY_INCIDENT,
      ].join("\n");

      if (this.injectedTransport) {
        transport = this.injectedTransport;
      } else {
        const pass = readSmtpPassword(this.config);
        if (!pass) {
          return { sent: false, skipped: true };
        }
        transport = createSmtpEmailTransport({
          host: email.host!,
          port: email.port!,
          secure: email.secure,
          requireTLS: email.requireTls,
          user: email.user!,
          pass,
        });
        ownsTransport = true;
      }

      const sender = new NotificationEmailSender({
        from: email.from!,
        to: email.to,
        transport,
      });
      await sender.send({ subject, text });
      return { sent: true };
    } catch (err) {
      const msg = err instanceof Error ? redact(err.message) : "unknown_error";
      this.logger.warn(`provider secret notification failed: ${msg}`);
      return { sent: false, error: true };
    } finally {
      if (ownsTransport && transport?.close) {
        transport.close();
      }
    }
  }
}
