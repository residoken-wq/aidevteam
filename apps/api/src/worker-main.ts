import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import { createPool, type Pool } from "@aidevteam/db";
import { GithubAppJwtSigner } from "./github/client/app-jwt";
import { GithubHttpClient } from "./github/client/github-http";
import { InstallationTokenProvider } from "./github/client/installation-token";
import { GithubReconcileLoop } from "./github/reconcile/reconcile-loop";
import { createGithubReconcileClient, GithubReconcileService } from "./github/reconcile/reconcile.service";
import { GithubSyncLoop } from "./github/sync/sync-loop";
import { GithubSyncService } from "./github/sync/sync.service";
import { WorkerProcess } from "./runs/worker-process";
import { loadWorkerConfig, readGithubAppPrivateKey } from "./worker-config";

const logger = new Logger("worker");

// Last line of defence: never let Node print raw error objects (they can contain connection details);
// log a redacted message and exit so the container restarts cleanly.
for (const event of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(event, (err: unknown) => {
    console.error(`worker ${event}:`, err instanceof Error ? redact(err.message) : "unknown error");
    process.exit(1);
  });
}

let worker: WorkerProcess | null = null;
let githubSyncLoop: GithubSyncLoop | null = null;
let githubReconcileLoop: GithubReconcileLoop | null = null;
let pool: Pool | null = null;

async function shutdown(signal: string): Promise<void> {
  logger.log(`Received ${signal}, shutting down worker gracefully...`);
  try {
    await Promise.all([
      worker ? worker.stop() : Promise.resolve(),
      githubSyncLoop ? githubSyncLoop.stop() : Promise.resolve(),
      githubReconcileLoop ? githubReconcileLoop.stop() : Promise.resolve(),
    ]);
  } finally {
    if (pool) {
      await pool.end();
    }
  }
  process.exit(0);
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

async function main(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  const githubPrivateKeyPem = readGithubAppPrivateKey(config);

  pool = createPool(config.databaseUrl);
  worker = new WorkerProcess(pool, config);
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
    config.githubReconcile.appId !== null &&
    config.githubReconcile.installationId !== null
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
      config.githubReconcile.installationId,
    );
    githubReconcileLoop = new GithubReconcileLoop(reconcileService, {
      enabled: true,
      intervalMs: config.githubReconcile.intervalSeconds * 1000,
    });
    githubReconcileLoop.start();
    logger.log(`github reconcile loop started (interval=${config.githubReconcile.intervalSeconds}s)`);
  }
  logger.log(`worker started: instance=${instanceId} label=${config.workerLabel} concurrency=${config.concurrency}`);
}

main().catch((err: unknown) => {
  // Do not print stack traces with environment details in production logs.
  console.error("worker failed to start:", err instanceof Error ? redact(err.message) : "unknown error");
  process.exit(1);
});
