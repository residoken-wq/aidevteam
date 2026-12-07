import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import { createPool, type Pool } from "@aidevteam/db";
import { readSmtpPassword } from "./config";
import { loadNotifierConfig, type NotifierConfig } from "./notifier-config";
import {
  createSmtpEmailTransport,
  NotificationEmailSender,
  type EmailTransport,
  type SmtpTransportOptions,
} from "./notifications/email-sender";
import { NotificationOutboxLoop } from "./notifications/notification-outbox-loop";
import { NotificationOutboxService } from "./notifications/notification-outbox.service";
import { NotificationRulesLoop } from "./notifications/rules/notification-rules-loop";
import { NotificationRulesService } from "./notifications/rules/notification-rules.service";

const DEFAULT_IDLE_KEEPALIVE_MS = 3_600_000;

export interface OutboxLoopHandle {
  start(): boolean;
  stop(): Promise<{ drained: boolean }>;
}

export interface RulesLoopHandle {
  start(): boolean;
  stop(): Promise<{ drained: boolean }>;
}

export interface NotifierRuntimeHandle {
  mode: "idle" | "active";
  stop(): Promise<void>;
}

export interface NotifierRuntimeDeps {
  log?: (message: string) => void;
  createPoolFn?: (connectionString: string) => Pool;
  readSmtpPasswordFn?: (config: NotifierConfig) => string | null;
  createTransportFn?: (options: SmtpTransportOptions) => EmailTransport;
  createOutboxLoopFn?: (service: NotificationOutboxService) => OutboxLoopHandle;
  createRulesLoopFn?: (service: NotificationRulesService, config: NotifierConfig) => RulesLoopHandle;
  keepAliveIntervalMs?: number;
}

export interface NotifierCliOptions extends NotifierRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  logError?: (message: string) => void;
  processEvents?: NodeJS.EventEmitter;
  exit?: (code: number) => void;
}

/**
 * Start either the idle sleep loop (when email notifications are disabled) or
 * the NotificationOutboxLoop (when enabled). Never runs worker, sync, reconcile,
 * PR review, or approval verification loops.
 */
export async function startNotifierRuntime(
  env: NodeJS.ProcessEnv,
  deps: NotifierRuntimeDeps = {},
): Promise<NotifierRuntimeHandle> {
  const logger = new Logger("notifier");
  const log = deps.log ?? ((msg: string) => logger.log(msg));
  const createPoolFn = deps.createPoolFn ?? createPool;
  const readSmtpPasswordFn = deps.readSmtpPasswordFn ?? readSmtpPassword;
  const createTransportFn = deps.createTransportFn ?? createSmtpEmailTransport;
  const createOutboxLoopFn =
    deps.createOutboxLoopFn ??
    ((service: NotificationOutboxService) => new NotificationOutboxLoop(service, { enabled: true }));
  const createRulesLoopFn =
    deps.createRulesLoopFn ??
    ((service: NotificationRulesService, cfg: NotifierConfig) =>
      new NotificationRulesLoop(service, {
        enabled: true,
        intervalMs: cfg.notificationRules.intervalMs,
      }));

  const config = loadNotifierConfig(env);
  if (!config.notificationEmail.enabled) {
    log("notifier idle: email disabled");
    const keepAliveTimer = setInterval(() => {}, deps.keepAliveIntervalMs ?? DEFAULT_IDLE_KEEPALIVE_MS);
    let stopped = false;
    return {
      mode: "idle",
      async stop(): Promise<void> {
        if (stopped) return;
        stopped = true;
        clearInterval(keepAliveTimer);
      },
    };
  }

  const smtpPassword = readSmtpPasswordFn(config);
  const email = config.notificationEmail;
  if (
    smtpPassword === null ||
    !email.host ||
    !email.port ||
    !email.user ||
    !email.from ||
    email.to.length === 0
  ) {
    throw new Error("incomplete notification email configuration");
  }

  const pool = createPoolFn(config.databaseUrl);
  let emailTransport: EmailTransport | null = null;
  let outboxLoop: OutboxLoopHandle | null = null;
  let rulesLoop: RulesLoopHandle | null = null;
  try {
    emailTransport = createTransportFn({
      host: email.host,
      port: email.port,
      secure: email.secure,
      requireTLS: email.requireTls,
      user: email.user,
      pass: smtpPassword,
    });
    const emailSender = new NotificationEmailSender({
      from: email.from,
      to: email.to,
      transport: emailTransport,
    });
    const outboxService = new NotificationOutboxService(pool, emailSender);
    outboxLoop = createOutboxLoopFn(outboxService);
    outboxLoop.start();
    log("notifier started: notification outbox loop active (interval=5000ms)");

    if (config.notificationRules.enabled) {
      const rulesService = new NotificationRulesService(pool, {
        thresholds: config.notificationRules.runAlerts,
        digestTimeLocal: config.notificationRules.digestTimeLocal,
        staleMs: config.notificationRules.agentMonitorStaleMs,
        logError: (msg) => logger.error(msg),
      });
      rulesLoop = createRulesLoopFn(rulesService, config);
      rulesLoop.start();
      log(
        `notifier started: notification rules loop active (interval=${config.notificationRules.intervalMs}ms, digest=${config.notificationRules.digestTimeLocal ?? "disabled"})`,
      );
    }
  } catch (err) {
    await rulesLoop?.stop().catch(() => undefined);
    await outboxLoop?.stop().catch(() => undefined);
    emailTransport?.close?.();
    await pool.end().catch(() => undefined);
    throw err;
  }

  let stopPromise: Promise<void> | null = null;
  return {
    mode: "active",
    async stop(): Promise<void> {
      if (stopPromise) {
        return stopPromise;
      }
      stopPromise = (async () => {
        try {
          if (rulesLoop) {
            await rulesLoop.stop();
          }
          if (outboxLoop) {
            await outboxLoop.stop();
          }
        } finally {
          emailTransport?.close?.();
          await pool.end();
        }
      })();
      return stopPromise;
    },
  };
}

/**
 * CLI entrypoint lifecycle: registers uncaught error and SIGTERM/SIGINT handlers
 * and awaits graceful shutdown.
 */
export async function runNotifierCli(options: NotifierCliOptions = {}): Promise<void> {
  const logger = new Logger("notifier");
  const log = options.log ?? ((msg: string) => logger.log(msg));
  const logError = options.logError ?? ((msg: string) => console.error(msg));
  const processEvents = options.processEvents ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const env = options.env ?? process.env;

  let runtime: NotifierRuntimeHandle | null = null;
  let shuttingDown = false;

  await new Promise<void>((resolve) => {
    const cleanupListeners = () => {
      processEvents.off("SIGTERM", onSigterm);
      processEvents.off("SIGINT", onSigint);
      processEvents.off("uncaughtException", onUncaught);
      processEvents.off("unhandledRejection", onUnhandled);
    };

    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      cleanupListeners();
      log(`Received ${signal}, shutting down notifier gracefully...`);
      try {
        if (runtime) {
          await runtime.stop();
        }
        exit(0);
      } catch (err: unknown) {
        logError(
          `notifier error during ${signal} shutdown: ${err instanceof Error ? redact(err.message) : "unknown error"}`,
        );
        exit(1);
      } finally {
        resolve();
      }
    };

    const onSigterm = () => {
      void shutdown("SIGTERM");
    };
    const onSigint = () => {
      void shutdown("SIGINT");
    };
    const onFatal = (event: string, err: unknown) => {
      cleanupListeners();
      logError(`notifier ${event}: ${err instanceof Error ? redact(err.message) : "unknown error"}`);
      exit(1);
      resolve();
    };
    const onUncaught = (err: unknown) => onFatal("uncaughtException", err);
    const onUnhandled = (err: unknown) => onFatal("unhandledRejection", err);

    processEvents.on("SIGTERM", onSigterm);
    processEvents.on("SIGINT", onSigint);
    processEvents.on("uncaughtException", onUncaught);
    processEvents.on("unhandledRejection", onUnhandled);

    startNotifierRuntime(env, { ...options, log })
      .then((handle) => {
        runtime = handle;
        if (shuttingDown) {
          void handle.stop().catch(() => undefined);
        }
      })
      .catch((err: unknown) => {
        cleanupListeners();
        // Do not print stack traces with environment details in production logs.
        logError(`notifier failed to start: ${err instanceof Error ? redact(err.message) : "unknown error"}`);
        exit(1);
        resolve();
      });
  });
}

const isEntrypoint =
  typeof require !== "undefined" && typeof module !== "undefined" && require.main === module;

if (isEntrypoint) {
  void runNotifierCli();
}
