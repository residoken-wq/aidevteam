import { z } from "zod";
import {
  AgentMonitorStaleMsSchema,
  buildNotificationEmailConfig,
  type NotificationEmailConfig,
  notificationEmailEnvShape,
  RunAlertFailureRateSchema,
  RunAlertQueuedMaxAgeMsSchema,
  RunAlertQueueWaitP95MsSchema,
  RunAlertRunningUnconfirmedSchema,
  validateNotificationEmailEnv,
} from "./config";

export const DEFAULT_NOTIFICATION_RULES_INTERVAL_MS = 300_000;
export const MIN_NOTIFICATION_RULES_INTERVAL_MS = 60_000;
export const MAX_NOTIFICATION_RULES_INTERVAL_MS = 3_600_000;

export const NotificationRulesEnabledSchema = z
  .string()
  .optional()
  .refine(
    (v) => v === undefined || v.trim() === "" || v === "true" || v === "false",
    "NOTIFICATION_RULES_ENABLED must be 'true' or 'false'",
  )
  .transform((v) => v === "true");

export const NotificationRulesIntervalMsSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v.trim() === "") return DEFAULT_NOTIFICATION_RULES_INTERVAL_MS;
    if (!/^\d+$/.test(v.trim())) return NaN;
    return Number(v.trim());
  })
  .refine(
    (n) =>
      Number.isInteger(n) &&
      n >= MIN_NOTIFICATION_RULES_INTERVAL_MS &&
      n <= MAX_NOTIFICATION_RULES_INTERVAL_MS,
    `NOTIFICATION_RULES_INTERVAL_MS must be an integer between ${MIN_NOTIFICATION_RULES_INTERVAL_MS} and ${MAX_NOTIFICATION_RULES_INTERVAL_MS} ms`,
  );

export const NotificationDigestTimeLocalSchema = z
  .string()
  .optional()
  .transform((v) => {
    if (v === undefined || v.trim() === "") return null;
    return v.trim();
  })
  .refine(
    (v) => v === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
    "NOTIFICATION_DIGEST_TIME_LOCAL must be in HH:MM format (00:00-23:59)",
  );

const NotifierEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    ...notificationEmailEnvShape,
    NOTIFICATION_RULES_ENABLED: NotificationRulesEnabledSchema,
    NOTIFICATION_RULES_INTERVAL_MS: NotificationRulesIntervalMsSchema,
    NOTIFICATION_DIGEST_TIME_LOCAL: NotificationDigestTimeLocalSchema,
    AGENT_MONITOR_STALE_MS: AgentMonitorStaleMsSchema,
    RUN_ALERT_FAILURE_RATE: RunAlertFailureRateSchema,
    RUN_ALERT_QUEUE_WAIT_P95_MS: RunAlertQueueWaitP95MsSchema,
    RUN_ALERT_QUEUED_MAX_AGE_MS: RunAlertQueuedMaxAgeMsSchema,
    RUN_ALERT_RUNNING_UNCONFIRMED: RunAlertRunningUnconfirmedSchema,
  })
  .superRefine((e, ctx) => {
    validateNotificationEmailEnv(e, ctx);
  });

export interface NotifierRulesConfig {
  enabled: boolean;
  intervalMs: number;
  digestTimeLocal: string | null;
  agentMonitorStaleMs: number;
  runAlerts: {
    failureRateAbove: number | null;
    queueWaitP95AboveMs: number | null;
    queuedMaxAgeMs: number | null;
    runningUnconfirmedAbove: number | null;
  };
}

export interface NotifierConfig {
  databaseUrl: string;
  notificationEmail: NotificationEmailConfig;
  notificationRules: NotifierRulesConfig;
}

/**
 * Load notifier configuration from the environment and fail closed on anything missing or malformed.
 * Error messages name the variable but never echo secret values or email addresses.
 */
export function loadNotifierConfig(env: NodeJS.ProcessEnv): NotifierConfig {
  const parsed = NotifierEnvSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`invalid notifier configuration: ${problems}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    notificationEmail: buildNotificationEmailConfig(e),
    notificationRules: {
      enabled: e.NOTIFICATION_RULES_ENABLED,
      intervalMs: e.NOTIFICATION_RULES_INTERVAL_MS,
      digestTimeLocal: e.NOTIFICATION_DIGEST_TIME_LOCAL,
      agentMonitorStaleMs: e.AGENT_MONITOR_STALE_MS,
      runAlerts: {
        failureRateAbove: e.RUN_ALERT_FAILURE_RATE,
        queueWaitP95AboveMs: e.RUN_ALERT_QUEUE_WAIT_P95_MS,
        queuedMaxAgeMs: e.RUN_ALERT_QUEUED_MAX_AGE_MS,
        runningUnconfirmedAbove: e.RUN_ALERT_RUNNING_UNCONFIRMED,
      },
    },
  };
}
