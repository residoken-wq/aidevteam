import { redact } from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import type { NotificationEmailSender } from "./email-sender";
import { renderNotificationEmail } from "./email-template";
import { type NotificationChannel, type NotificationEventKind } from "./types";

export const NOTIFICATION_LEASE_MINUTES = 5;
export const NOTIFICATION_MAX_ATTEMPTS = 5;
export const DEFAULT_NOTIFICATION_BATCH_SIZE = 10;

export function defaultNotificationBackoffMs(attemptsAfterFailure: number): number {
  return Math.min(900_000, 30_000 * 2 ** Math.max(0, attemptsAfterFailure - 1));
}

export interface ClaimedOutboxNotification {
  id: string;
  orgId: string | null;
  channel: NotificationChannel;
  eventKind: NotificationEventKind;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface NotificationOutboxServiceOptions {
  leaseMinutes?: number;
  maxAttempts?: number;
  backoffMs?: (attemptsAfterFailure: number) => number;
}

function safeErrorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(code)) {
    return redact(code).slice(0, 64);
  }
  return "smtp_send_error";
}

export class NotificationOutboxService {
  private readonly leaseMinutes: number;
  private readonly maxAttempts: number;
  private readonly backoffMs: (attemptsAfterFailure: number) => number;

  constructor(
    private readonly pool: Pool,
    private readonly sender: Pick<NotificationEmailSender, "send">,
    options?: NotificationOutboxServiceOptions,
  ) {
    this.leaseMinutes = options?.leaseMinutes ?? NOTIFICATION_LEASE_MINUTES;
    this.maxAttempts = options?.maxAttempts ?? NOTIFICATION_MAX_ATTEMPTS;
    this.backoffMs = options?.backoffMs ?? defaultNotificationBackoffMs;
  }

  async reapExpiredSending(reason: "interrupted" | "lease_expired" = "lease_expired"): Promise<number> {
    return this.inTransaction(async (client) => {
      const retryDelayMs = Math.max(0, Math.floor(this.backoffMs(1)));
      const res = await client.query<{
        id: string;
        org_id: string | null;
        channel: string;
        event_kind: string;
        state: string;
        attempts: number;
      }>(
        `UPDATE notification_outbox
            SET attempts = attempts + 1,
                state = CASE WHEN attempts + 1 < $1 THEN 'pending' ELSE 'failed' END,
                last_error_code = $2,
                next_attempt_at = CASE
                  WHEN attempts + 1 < $1 THEN now() + ($3 || ' milliseconds')::interval
                  ELSE next_attempt_at
                END,
                lease_until = NULL
          WHERE state = 'sending'
            AND (lease_until IS NULL OR lease_until < now())
          RETURNING id, org_id, channel, event_kind, state, attempts`,
        [this.maxAttempts, redact(reason).slice(0, 64), String(retryDelayMs)],
      );

      for (const row of res.rows) {
        if (row.state === "failed") {
          await writeAudit(client, {
            action: "notification.email_failed",
            orgId: row.org_id,
            targetType: "notification_outbox",
            targetId: row.id,
            metadata: {
              channel: row.channel,
              event_kind: row.event_kind,
              attempts: row.attempts,
              error_code: redact(reason).slice(0, 64),
            },
          });
        }
      }

      return res.rows.length;
    });
  }

  async claimNextPending(excludeIds: readonly string[] = []): Promise<ClaimedOutboxNotification | null> {
    return this.inTransaction(async (client) => {
      const sel = await client.query<{
        id: string;
        org_id: string | null;
        channel: NotificationChannel;
        event_kind: NotificationEventKind;
        payload: Record<string, unknown>;
        attempts: number;
      }>(
        `SELECT id, org_id, channel, event_kind, payload, attempts
           FROM notification_outbox
          WHERE state = 'pending'
            AND next_attempt_at <= now()
            AND NOT (id = ANY($1::uuid[]))
          ORDER BY next_attempt_at ASC, created_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED`,
        [excludeIds],
      );

      if (sel.rows.length === 0) {
        return null;
      }

      const row = sel.rows[0]!;
      const upd = await client.query<{ id: string }>(
        `UPDATE notification_outbox
            SET state = 'sending',
                lease_until = now() + ($2 || ' minutes')::interval
          WHERE id = $1 AND state = 'pending'
          RETURNING id`,
        [row.id, String(this.leaseMinutes)],
      );

      if (upd.rows.length === 0) {
        return null;
      }

      return {
        id: row.id,
        orgId: row.org_id,
        channel: row.channel,
        eventKind: row.event_kind,
        payload: row.payload,
        attempts: row.attempts,
      };
    });
  }

  async processBatch(limit: number = DEFAULT_NOTIFICATION_BATCH_SIZE): Promise<number> {
    let processed = 0;
    const seenIds: string[] = [];
    for (let i = 0; i < limit; i++) {
      const claimedId = await this.processNext(seenIds);
      if (!claimedId) break;
      seenIds.push(claimedId);
      processed++;
    }
    return processed;
  }

  async processNext(excludeIds: readonly string[] = []): Promise<string | null> {
    const claimed = await this.claimNextPending(excludeIds);
    if (!claimed) {
      return null;
    }

    try {
      const email = renderNotificationEmail(claimed.eventKind, claimed.payload);
      await this.sender.send(email);
    } catch (err: unknown) {
      const errorCode = safeErrorCode(err);
      await this.recordRetryOrFail(claimed, errorCode);
      return claimed.id;
    }

    await this.markSent(claimed);
    return claimed.id;
  }

  private async markSent(claimed: ClaimedOutboxNotification): Promise<void> {
    await this.inTransaction(async (client) => {
      const upd = await client.query<{ id: string }>(
        `UPDATE notification_outbox
            SET state = 'sent',
                sent_at = now(),
                lease_until = NULL,
                last_error_code = NULL
          WHERE id = $1 AND state = 'sending'
          RETURNING id`,
        [claimed.id],
      );
      if (upd.rows.length === 0) {
        return;
      }
      await writeAudit(client, {
        action: "notification.email_sent",
        orgId: claimed.orgId,
        targetType: "notification_outbox",
        targetId: claimed.id,
        metadata: {
          channel: claimed.channel,
          event_kind: claimed.eventKind,
          attempts: claimed.attempts + 1,
        },
      });
    });
  }

  private async recordRetryOrFail(claimed: ClaimedOutboxNotification, errorCode: string): Promise<void> {
    const nextAttempts = claimed.attempts + 1;
    const delayMs = Math.max(0, Math.floor(this.backoffMs(nextAttempts)));

    await this.inTransaction(async (client) => {
      const upd = await client.query<{ state: string; attempts: number }>(
        `UPDATE notification_outbox
            SET attempts = attempts + 1,
                state = CASE WHEN attempts + 1 < $2 THEN 'pending' ELSE 'failed' END,
                last_error_code = $3,
                next_attempt_at = CASE
                  WHEN attempts + 1 < $2 THEN now() + ($4 || ' milliseconds')::interval
                  ELSE next_attempt_at
                END,
                lease_until = NULL
          WHERE id = $1 AND state = 'sending'
          RETURNING state, attempts`,
        [claimed.id, this.maxAttempts, errorCode, String(delayMs)],
      );

      const row = upd.rows[0];
      if (!row || row.state !== "failed") {
        return;
      }

      await writeAudit(client, {
        action: "notification.email_failed",
        orgId: claimed.orgId,
        targetType: "notification_outbox",
        targetId: claimed.id,
        metadata: {
          channel: claimed.channel,
          event_kind: claimed.eventKind,
          attempts: row.attempts,
          error_code: errorCode,
        },
      });
    });
  }

  private async inTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
