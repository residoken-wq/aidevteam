import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import { runTestCommands } from "@aidevteam/worker-runtime";
import { loadRemoteWorkerConfig, readWorkerToken } from "./remote-worker-config";
import { createRemoteCodingRunner, RemoteRunQueue } from "./runs/remote/remote-worker";
import { WorkerApiClient } from "./runs/remote/worker-api-client";
import { WorkerProcess } from "./runs/worker-process";

/**
 * D-6 slice D6-4c: entry point of the worker on the runner VPS (`node dist/remote-worker-main.js`).
 * Claims coding runs through the Worker API; Control Center keeps the DB, the GitHub App key and the Anthropic key.
 */
async function main(): Promise<void> {
  const logger = new Logger("RemoteWorker");
  const config = loadRemoteWorkerConfig(process.env);
  const client = new WorkerApiClient({ baseUrl: config.controlCenterUrl, token: readWorkerToken(config.tokenFile) });

  const registered = await client.register(config.workerLabel, config.concurrency);
  const queue = new RemoteRunQueue(client, { instanceId: registered.instanceId });
  const sandbox = config.testSandbox;
  const runner = createRemoteCodingRunner(queue, client, {
    repoRoot: config.repoRoot,
    worktreeRoot: config.worktreeRoot,
    publish: config.publishEnabled,
    runTests: sandbox ? (input) => runTestCommands({ config: sandbox, ...input }) : undefined,
  });
  const worker = new WorkerProcess(
    null,
    {
      workerLabel: `remote:${config.workerLabel}`,
      concurrency: config.concurrency,
      heartbeatMs: registered.heartbeatMs,
      leaseMs: registered.leaseMs,
      runnerTimeoutMs: config.runnerTimeoutMs,
    },
    { runQueue: queue, runner },
  );
  const instanceId = await worker.start();

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.log(`${signal} received, draining`);
    worker
      .stop()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  logger.log(
    `remote worker started: instance=${instanceId} label=${config.workerLabel} concurrency=${config.concurrency} publish=${config.publishEnabled} tests=${config.testSandbox ? "sandbox" : "off"}`,
  );
}

main().catch((err: unknown) => {
  // Never print stack traces or values that could carry the token or URLs with credentials.
  console.error("remote worker failed to start:", err instanceof Error ? redact(err.message) : "unknown error");
  process.exit(1);
});
