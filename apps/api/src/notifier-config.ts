import { z } from "zod";
import {
  buildNotificationEmailConfig,
  type NotificationEmailConfig,
  notificationEmailEnvShape,
  validateNotificationEmailEnv,
} from "./config";

const NotifierEnvSchema = z
  .object({
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    ...notificationEmailEnvShape,
  })
  .superRefine((e, ctx) => {
    validateNotificationEmailEnv(e, ctx);
  });

export interface NotifierConfig {
  databaseUrl: string;
  notificationEmail: NotificationEmailConfig;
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
  };
}
