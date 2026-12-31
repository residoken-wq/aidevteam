import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import {
  createPool,
  purgeExpiredSupportData,
  purgeExpiredWorkerInstances,
  sealAuditTables,
  type Pool,
} from "@aidevteam/db";
import { GithubAppJwtSigner } from "./github/client/app-jwt";
import { GithubHttpClient } from "./github/client/github-http";
import { InstallationTokenProvider } from "./github/client/installation-token";
import { legacyInstallationFallbackFromConfig } from "./github/org-installation";
import { PrReviewLoop } from "./github/pr-review/pr-review-loop";
import { createPrReviewGithubClient, PrReviewService } from "./github/pr-review/pr-review.service";
import { GithubReconcileLoop } from "./github/reconcile/reconcile-loop";
import { createGithubReconcileClient, GithubReconcileService } from "./github/reconcile/reconcile.service";
import { GithubSyncLoop } from "./github/sync/sync-loop";
import { GithubSyncService } from "./github/sync/sync.service";
import { ClaudeManager } from "./manager/claude-manager";
import { ApprovalVerifyLoop } from "./release-approvals/approval-verify-loop";
import {
  ApprovalVerifyService,
  createApprovalVerifyGithubClient,
} from "./release-approvals/approval-verify.service";
import { OutboxApprovalNotificationPort } from "./release-approvals/notification.port";
import {
  createSmtpEmailTransport,
  NotificationEmailSender,
  type EmailTransport,
} from "./notifications/email-sender";
import { NotificationOutboxLoop } from "./notifications/notification-outbox-loop";
import { NotificationOutboxService } from "./notifications/notification-outbox.service";
import { readSmtpPassword, type AppConfig } from "./config";
import { ClaudeCodingAdapter } from "./providers/claude-coding-adapter";
import { createCodingAdapterResolver } from "./providers/coding-adapters";
import { GithubRepoSyncer, GithubRunPublisher } from "./github/repo-sync";
import { CodingRunner } from "./runs/coding-runner";
import type { MockRunner } from "./runs/mock-runner";
import { WorkerProcess } from "./runs/worker-process";
import { AuditSealLoop } from "./runs/audit-seal-loop";
import { WorkerInstanceRetentionLoop } from "./runs/worker-instance-retention-loop";
import { SupportRetentionLoop } from "./support/retention/support-retention-loop";
import { loadWorkerConfig, readGithubAppPrivateKey, type WorkerConfig } from "./worker-config";

const logger = new Logger("worker");

/** Build the Control Center worker process, forwarding workerApi flags so the reaper honours D-6 retry gates. */
export function createWorkerMainProcess(
  pool: Pool,
  config: WorkerConfig,
  options?: { runner?: MockRunner },
): WorkerProcess {
  return new WorkerProcess(pool, config, {
    ...(options?.runner ? { runner: options.runner } : {}),
    runQueueConfig: { workerApi: config.workerApi },
  });
}

let worker: WorkerProcess | null = null;
let githubSyncLoop: GithubSyncLoop | null = null;
let githubReconcileLoop: GithubReconcileLoop | null = null;
let prReviewLoop: PrReviewLoop | null = null;
let approvalVerifyLoop: ApprovalVerifyLoop | null = null;
let notificationOutboxLoop: NotificationOutboxLoop | null = null;
let supportRetentionLoop: SupportRetentionLoop | null = null;
let workerInstanceRetentionLoop: WorkerInstanceRetentionLoop | null = null;
let auditSealLoop: AuditSealLoop | null = null;
let emailTransport: EmailTransport | null = null;
let pool: Pool | null = null;

async function shutdown(signal: string): Promise<void> {
  logger.log(`Received ${signal}, shutting down worker gracefully...`);
  try {
    await Promise.all([
      worker ? worker.stop() : Promise.resolve(),
      githubSyncLoop ? githubSyncLoop.stop() : Promise.resolve(),
      githubReconcileLoop ? githubReconcileLoop.stop() : Promise.resolve(),
      prReviewLoop ? prReviewLoop.stop() : Promise.resolve(),
      approvalVerifyLoop ? approvalVerifyLoop.stop() : Promise.resolve(),
      notificationOutboxLoop ? notificationOutboxLoop.stop() : Promise.resolve(),
      supportRetentionLoop ? supportRetentionLoop.stop() : Promise.resolve(),
      workerInstanceRetentionLoop ? workerInstanceRetentionLoop.stop() : Promise.resolve(),
      auditSealLoop ? auditSealLoop.stop() : Promise.resolve(),
    ]);
  } finally {
    emailTransport?.close?.();
    if (pool) {
      await pool.end();
    }
  }
  process.exit(0);
}

async function main(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  const githubPrivateKeyPem = readGithubAppPrivateKey(config);
  const smtpPassword = readSmtpPassword(config);

  pool = createPool(config.databaseUrl);
  const coding = config.codingRunner;
  if (coding?.enabled && config.claudeManager && coding.repoRoot !== null && coding.worktreeRoot !== null) {
    // D-6 (D6-1): every run this worker claims becomes a real coding run; the mock runner is not used.
    // AGT-1 + GEM-2: the agent's provider account picks the adapter; google only when GEMINI_CODING_ENABLED=true.
    const adapter = createCodingAdapterResolver(
      pool,
      config,
      new ClaudeCodingAdapter(pool, {
        claudeManager: config.claudeManager,
        defaultBudgetOrg: config.defaultBudgetOrg ?? null,
        codingModels: config.codingModels,
        providerSecretKek: config.providerSecretKek,
      }),
    );
    const legacyFallback = legacyInstallationFallbackFromConfig(config);
    const sync = coding.repoSync;
    let syncer: GithubRepoSyncer | null = null;
    let publisher: GithubRunPublisher | null = null;
    if (sync.enabled && githubPrivateKeyPem !== null && sync.appId !== null) {
      const httpClient = new GithubHttpClient();
      const tokenProvider = new InstallationTokenProvider({
        installationId: sync.installationId,
        signer: new GithubAppJwtSigner(sync.appId, githubPrivateKeyPem),
        httpClient,
      });
      syncer = new GithubRepoSyncer(pool, tokenProvider, legacyFallback);
      if (coding.publishEnabled) {
        publisher = new GithubRunPublisher(pool, tokenProvider, httpClient, legacyFallback);
      }
    }
    if (coding.publishEnabled && !publisher) {
      throw new Error("CODING_RUNNER_PUBLISH_ENABLED is true but repo sync / the GitHub App is not configured");
    }
    if (sync.enabled && !syncer) {
      throw new Error("CODING_RUNNER_REPO_SYNC_ENABLED is true but the GitHub App is not configured");
    }
    const runner = new CodingRunner(pool, adapter, {
      repoRoot: coding.repoRoot,
      worktreeRoot: coding.worktreeRoot,
      baseRef: coding.baseRef,
      ...(syncer ? { syncRepo: (target) => syncer.sync(target) } : {}),
      ...(publisher ? { publish: (target) => publisher.publish(target) } : {}),
    });
    worker = createWorkerMainProcess(pool, config, { runner });
    logger.log(
      `coding runner enabled (repo_sync=${syncer ? "on" : "off"}, publish=${publisher ? "draft PR" : "off"}, base_ref=${syncer ? "repo default" : coding.baseRef})`,
    );
  } else {
    worker = createWorkerMainProcess(pool, config);
  }
  const instanceId = await worker.start();
  if (config.githubSyncEnabled) {
    const syncService = new GithubSyncService(pool);
    githubSyncLoop = new GithubSyncLoop(syncService, { enabled: true });
    githubSyncLoop.start();
    logger.log("github sync loop started (interval=5000ms)");
  }
  if (
    config.githubReconcile?.enabled &&
    githubPrivateKeyPem !== null &&
    config.githubReconcile.appId !== null
  ) {
    const signer = new GithubAppJwtSigner(config.githubReconcile.appId, githubPrivateKeyPem);
    const httpClient = new GithubHttpClient();
    const tokenProvider = new InstallationTokenProvider({
      installationId: config.githubReconcile.installationId,
      signer,
      httpClient,
    });
    const reconcileClient = createGithubReconcileClient(httpClient, tokenProvider);
    const reconcileService = new GithubReconcileService(
      pool,
      reconcileClient,
      legacyInstallationFallbackFromConfig(config),
    );
    githubReconcileLoop = new GithubReconcileLoop(reconcileService, {
      enabled: true,
      intervalMs: config.githubReconcile.intervalSeconds * 1000,
    });
    githubReconcileLoop.start();
    logger.log(`github reconcile loop started (interval=${config.githubReconcile.intervalSeconds}s)`);
  }
  if (
    config.claudePrReview?.enabled &&
    config.claudeManager?.enabled &&
    githubPrivateKeyPem !== null &&
    config.claudePrReview.appId !== null
  ) {
    const signer = new GithubAppJwtSigner(config.claudePrReview.appId, githubPrivateKeyPem);
    const httpClient = new GithubHttpClient();
    const tokenProvider = new InstallationTokenProvider({
      installationId: config.claudePrReview.installationId,
      signer,
      httpClient,
    });
    const prReviewGithub = createPrReviewGithubClient(httpClient, tokenProvider);
    const managerConfig = {
      claudeManager: config.claudeManager,
      defaultBudgetOrg: config.defaultBudgetOrg ?? null,
      codingModels: config.codingModels,
    } as AppConfig;
    const claudeManager = new ClaudeManager(pool, managerConfig);
    const prReviewService = new PrReviewService(pool, prReviewGithub, claudeManager, {
      maxAttempts: config.fixLoopMaxAttempts ?? 2,
      installationFallback: legacyInstallationFallbackFromConfig(config),
    });
    prReviewLoop = new PrReviewLoop(prReviewService, { enabled: true });
    prReviewLoop.start();
    logger.log("claude pr review loop started (interval=5000ms)");
  }
  if (
    config.releaseApprovalVerify?.enabled &&
    githubPrivateKeyPem !== null &&
    config.releaseApprovalVerify.appId !== null &&
    config.releaseApprovalVerify.installationId !== null
  ) {
    const signer = new GithubAppJwtSigner(config.releaseApprovalVerify.appId, githubPrivateKeyPem);
    const httpClient = new GithubHttpClient();
    const tokenProvider = new InstallationTokenProvider({
      installationId: config.releaseApprovalVerify.installationId,
      signer,
      httpClient,
    });
    const approvalGithub = createApprovalVerifyGithubClient(httpClient, tokenProvider);
    const notificationPort = new OutboxApprovalNotificationPort();
    const approvalVerifyService = new ApprovalVerifyService(
      pool,
      approvalGithub,
      notificationPort,
      config.releaseApprovalVerify.approverGithubIds,
    );
    approvalVerifyLoop = new ApprovalVerifyLoop(approvalVerifyService, { enabled: true });
    approvalVerifyLoop.start();
    logger.log("release approval verify loop started (interval=5000ms)");
  }
  if (
    config.notificationEmail?.enabled &&
    smtpPassword !== null &&
    config.notificationEmail.host &&
    config.notificationEmail.port &&
    config.notificationEmail.user &&
    config.notificationEmail.from &&
    config.notificationEmail.to.length > 0
  ) {
    emailTransport = createSmtpEmailTransport({
      host: config.notificationEmail.host,
      port: config.notificationEmail.port,
      secure: config.notificationEmail.secure,
      requireTLS: config.notificationEmail.requireTls,
      user: config.notificationEmail.user,
      pass: smtpPassword,
    });
    const emailSender = new NotificationEmailSender({
      from: config.notificationEmail.from,
      to: config.notificationEmail.to,
      transport: emailTransport,
    });
    const outboxService = new NotificationOutboxService(pool, emailSender);
    notificationOutboxLoop = new NotificationOutboxLoop(outboxService, { enabled: true });
    notificationOutboxLoop.start();
    logger.log("notification outbox loop started (interval=5000ms)");
  }
  if (config.supportRetention?.enabled) {
    const retentionPool = pool;
    const { retentionDays, intervalSeconds } = config.supportRetention;
    supportRetentionLoop = new SupportRetentionLoop(
      () => purgeExpiredSupportData(retentionPool, { retentionDays, source: "worker" }),
      { intervalMs: intervalSeconds * 1000 },
    );
    supportRetentionLoop.start();
    logger.log(`support retention loop started (days=${retentionDays}, interval=${intervalSeconds}s)`);
  }
  if (config.workerInstanceRetention?.enabled) {
    const retentionPool = pool;
    const { retentionDays, intervalSeconds } = config.workerInstanceRetention;
    workerInstanceRetentionLoop = new WorkerInstanceRetentionLoop(
      () => purgeExpiredWorkerInstances(retentionPool, { retentionDays, source: "worker" }),
      { intervalMs: intervalSeconds * 1000 },
    );
    workerInstanceRetentionLoop.start();
    logger.log(`worker instance retention loop started (days=${retentionDays}, interval=${intervalSeconds}s)`);
  }
  if (config.auditSeal?.enabled) {
    const sealPool = pool;
    const { intervalSeconds } = config.auditSeal;
    auditSealLoop = new AuditSealLoop((signal) => sealAuditTables(sealPool, { signal }), {
      intervalMs: intervalSeconds * 1000,
    });
    auditSealLoop.start();
    logger.log(`audit seal loop started (interval=${intervalSeconds}s)`);
  }
  logger.log(`worker started: instance=${instanceId} label=${config.workerLabel} concurrency=${config.concurrency}`);
}

const isEntrypoint =
  typeof require !== "undefined" && typeof module !== "undefined" && require.main === module;

if (isEntrypoint) {
  // Last line of defence: never let Node print raw error objects (they can contain connection details);
  // log a redacted message and exit so the container restarts cleanly.
  for (const event of ["uncaughtException", "unhandledRejection"] as const) {
    process.on(event, (err: unknown) => {
      console.error(`worker ${event}:`, err instanceof Error ? redact(err.message) : "unknown error");
      process.exit(1);
    });
  }

  process.on("SIGTERM", () => {
    shutdown("SIGTERM").catch((err) => {
      console.error("worker error during SIGTERM shutdown:", err instanceof Error ? redact(err.message) : "unknown error");
      process.exit(1);
    });
  });

  process.on("SIGINT", () => {
    shutdown("SIGINT").catch((err) => {
      console.error("worker error during SIGINT shutdown:", err instanceof Error ? redact(err.message) : "unknown error");
      process.exit(1);
    });
  });

  main().catch((err: unknown) => {
    // Do not print stack traces with environment details in production logs.
    console.error("worker failed to start:", err instanceof Error ? redact(err.message) : "unknown error");
    process.exit(1);
  });
}
