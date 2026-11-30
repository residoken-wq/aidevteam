import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import { createPool, type Pool } from "@aidevteam/db";
import { WorkerProcess } from "./runs/worker-process";
import { loadWorkerConfig } from "./worker-config";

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
let pool: Pool | null = null;

async function shutdown(signal: string): Promise<void> {
  logger.log(`Received ${signal}, shutting down worker gracefully...`);
  try {
    if (worker) {
      await worker.stop();
    }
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
  pool = createPool(config.databaseUrl);
  worker = new WorkerProcess(pool, config);
  const instanceId = await worker.start();
  logger.log(`worker started: instance=${instanceId} label=${config.workerLabel} concurrency=${config.concurrency}`);
}

main().catch((err: unknown) => {
  // Do not print stack traces with environment details in production logs.
  console.error("worker failed to start:", err instanceof Error ? redact(err.message) : "unknown error");
  process.exit(1);
});
