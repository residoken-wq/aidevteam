import {
  computeRunMetrics,
  redact,
  RUN_METRICS_WINDOW_MS,
  type RunAlertRule,
  type RunAlertThresholds,
  type RunMetricRow,
} from "@aidevteam/contracts";
import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../../audit";
import { enqueueNotificationOutbox } from "../outbox";
import {
  buildDailyDigestDedupeKey,
  buildRunAlertDedupeKey,
  getLocalDateAndMinutes,
  shouldTriggerDailyDigest,
} from "./time";

export const DEFAULT_RULES_RUN_METRICS_ROW_LIMIT = 10_000;
export const DEFAULT_RULES_STALE_MS = 30_000;

export interface NotificationRulesOptions {
  thresholds: RunAlertThresholds;
  digestTimeLocal: string | null;
  staleMs?: number;
  rowLimit?: number;
  logError?: (message: string) => void;
}

export interface NotificationRulesEvaluationSummary {
  orgsEvaluated: number;
  alertsEnqueued: number;
  digestsEnqueued: number;
  orgErrors: number;
}

interface OrgRow {
  id: string;
  slug: string;
}

interface RunMetricsDbRow {
  status: string;
  queued_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  available_at: Date;
  error_code: string | null;
  lease_expires_at: Date | null;
  last_heartbeat_at: Date | null;
  stopped_at: Date | null;
}

interface ApprovalsCountRow {
  uat: number;
  production: number;
  rejected: number;
}

interface HotfixesCountRow {
  hotfixes_opened: number;
}

interface TrainsCountRow {
  open: number;
  manifest_attached: number;
}

/**
 * Evaluates informational run alert rules and daily digest summaries per non-archived org,
 * enqueuing deduplicated email events into notification_outbox. Never writes approvals,
 * hotfixes, or release trains, and never includes sensitive payloads or email addresses.
 */
export class NotificationRulesService {
  private readonly staleMs: number;
  private readonly rowLimit: number;
  private readonly logError: (message: string) => void;

  constructor(
    private readonly pool: Pool,
    private readonly options: NotificationRulesOptions,
  ) {
    this.staleMs = options.staleMs ?? DEFAULT_RULES_STALE_MS;
    this.rowLimit = options.rowLimit ?? DEFAULT_RULES_RUN_METRICS_ROW_LIMIT;
    this.logError = options.logError ?? (() => undefined);
  }

  async evaluateAll(nowOverride?: Date): Promise<NotificationRulesEvaluationSummary> {
    let now: Date;
    if (nowOverride) {
      now = nowOverride;
    } else {
      const nowRes = await this.pool.query<{ now: Date }>("SELECT now() AS now");
      now = nowRes.rows[0]!.now;
    }

    const orgsRes = await this.pool.query<OrgRow>(
      `SELECT id, slug
         FROM orgs
        WHERE archived_at IS NULL
        ORDER BY slug ASC, id ASC`,
    );

    const summary: NotificationRulesEvaluationSummary = {
      orgsEvaluated: 0,
      alertsEnqueued: 0,
      digestsEnqueued: 0,
      orgErrors: 0,
    };

    for (const org of orgsRes.rows) {
      try {
        const res = await this.evaluateOrg(org, now);
        summary.orgsEvaluated += 1;
        summary.alertsEnqueued += res.alertsEnqueued;
        summary.digestsEnqueued += res.digestsEnqueued;
      } catch (err: unknown) {
        summary.orgErrors += 1;
        const msg = err instanceof Error ? redact(err.message) : "unknown error";
        this.logError(`notification rules evaluation error for org=${org.id}: ${msg}`);
      }
    }

    return summary;
  }

  private async evaluateOrg(
    org: OrgRow,
    now: Date,
  ): Promise<{ alertsEnqueued: number; digestsEnqueued: number }> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const out = await this.evaluateOrgInTx(client, org, now);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async evaluateOrgInTx(
    client: PoolClient,
    org: OrgRow,
    now: Date,
  ): Promise<{ alertsEnqueued: number; digestsEnqueued: number }> {
    const windowMs = RUN_METRICS_WINDOW_MS["24h"];
    const rowsRes = await client.query<RunMetricsDbRow>(
      `SELECT ar.status,
              ar.queued_at,
              ar.started_at,
              ar.finished_at,
              ar.available_at,
              ar.error_code,
              ar.lease_expires_at,
              wi.last_heartbeat_at,
              wi.stopped_at
         FROM agent_runs ar
         LEFT JOIN worker_instances wi ON wi.id = ar.lease_owner
        WHERE ar.org_id = $1
          AND (
            ar.status IN ('QUEUED', 'RUNNING')
            OR ar.finished_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
            OR ar.started_at > $2::timestamptz - ($3::bigint * interval '1 millisecond')
          )
        ORDER BY CASE WHEN ar.status IN ('QUEUED', 'RUNNING') THEN 0 ELSE 1 END,
                 COALESCE(ar.finished_at, ar.started_at, ar.queued_at) DESC,
                 ar.id DESC
        LIMIT $4`,
      [org.id, now, windowMs, this.rowLimit],
    );

    const mappedRows: RunMetricRow[] = rowsRes.rows.map((r) => ({
      status: r.status,
      queued_at: r.queued_at,
      started_at: r.started_at,
      finished_at: r.finished_at,
      available_at: r.available_at,
      error_code: r.error_code,
      lease_expires_at: r.lease_expires_at,
      instance:
        r.last_heartbeat_at !== null
          ? {
              last_heartbeat_at: r.last_heartbeat_at,
              stopped_at: r.stopped_at,
            }
          : null,
    }));

    const metrics = computeRunMetrics(mappedRows, {
      now,
      windowMs,
      staleMs: this.staleMs,
      thresholds: this.options.thresholds,
      window: "24h",
    });

    const firingAlerts = metrics.alerts.filter(
      (a): a is typeof a & { value: number; threshold: number } =>
        a.state === "firing" && a.value !== null && a.threshold !== null,
    );

    let alertsEnqueued = 0;
    for (const alert of firingAlerts) {
      const dedupeKey = buildRunAlertDedupeKey(org.id, alert.rule, now);
      const outboxId = await enqueueNotificationOutbox(client, {
        orgId: org.id,
        eventKind: "run_alert_firing",
        orgSlug: org.slug,
        rule: alert.rule,
        value: alert.value,
        threshold: alert.threshold,
        window: "24h",
        evaluatedAt: now,
        dedupeKey,
      });
      if (outboxId !== null) {
        alertsEnqueued += 1;
        await writeAudit(client, {
          action: "notification.rule_enqueued",
          orgId: org.id,
          targetType: "notification_outbox",
          targetId: outboxId,
          metadata: {
            event_kind: "run_alert_firing",
            rule: alert.rule,
            org_id: org.id,
          },
        });
      }
    }

    let digestsEnqueued = 0;
    if (shouldTriggerDailyDigest(now, this.options.digestTimeLocal)) {
      const approvalsRes = await client.query<ApprovalsCountRow>(
        `SELECT
           COUNT(*) FILTER (WHERE environment = 'uat' AND decision = 'approved')::int AS uat,
           COUNT(*) FILTER (WHERE environment = 'production' AND decision = 'approved')::int AS production,
           COUNT(*) FILTER (WHERE decision = 'rejected')::int AS rejected
         FROM release_approvals
         WHERE org_id = $1
           AND decided_at > $2::timestamptz - interval '24 hours'
           AND decided_at <= $2::timestamptz`,
        [org.id, now],
      );
      const hotfixesRes = await client.query<HotfixesCountRow>(
        `SELECT COUNT(*)::int AS hotfixes_opened
         FROM hotfixes
         WHERE org_id = $1
           AND created_at > $2::timestamptz - interval '24 hours'
           AND created_at <= $2::timestamptz`,
        [org.id, now],
      );
      const trainsRes = await client.query<TrainsCountRow>(
        `SELECT
           COUNT(*) FILTER (WHERE state = 'open')::int AS open,
           COUNT(*) FILTER (WHERE state = 'manifest_attached')::int AS manifest_attached
         FROM release_trains
         WHERE org_id = $1
           AND updated_at > $2::timestamptz - interval '24 hours'
           AND updated_at <= $2::timestamptz`,
        [org.id, now],
      );

      const approvalsRow = approvalsRes.rows[0] ?? { uat: 0, production: 0, rejected: 0 };
      const hotfixesRow = hotfixesRes.rows[0] ?? { hotfixes_opened: 0 };
      const trainsRow = trainsRes.rows[0] ?? { open: 0, manifest_attached: 0 };

      const localDate = getLocalDateAndMinutes(now).date;
      const dedupeKey = buildDailyDigestDedupeKey(org.id, now);
      const alertsFiring: RunAlertRule[] = firingAlerts.map((a) => a.rule);

      const outboxId = await enqueueNotificationOutbox(client, {
        orgId: org.id,
        eventKind: "daily_digest",
        orgSlug: org.slug,
        date: localDate,
        runs: {
          succeeded: metrics.counts.SUCCEEDED,
          failed: metrics.counts.FAILED,
          cancelled: metrics.counts.CANCELLED,
        },
        approvals: {
          uat: approvalsRow.uat,
          production: approvalsRow.production,
          rejected: approvalsRow.rejected,
        },
        hotfixesOpened: hotfixesRow.hotfixes_opened,
        trains: {
          open: trainsRow.open,
          manifestAttached: trainsRow.manifest_attached,
        },
        alertsFiring,
        dedupeKey,
      });

      if (outboxId !== null) {
        digestsEnqueued += 1;
        await writeAudit(client, {
          action: "notification.rule_enqueued",
          orgId: org.id,
          targetType: "notification_outbox",
          targetId: outboxId,
          metadata: {
            event_kind: "daily_digest",
            digest: localDate,
            org_id: org.id,
          },
        });
      }
    }

    return { alertsEnqueued, digestsEnqueued };
  }
}
