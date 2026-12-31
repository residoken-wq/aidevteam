import { Logger } from "@nestjs/common";
import { redact } from "@aidevteam/contracts";
import { runTestCommands } from "@aidevteam/worker-runtime";
import { loadRemoteWorkerConfig, readWorkerToken } from "./remote-worker-config";
import type { CodingRunnerOptions } from "./runs/coding-runner";
import type { MockRunner } from "./runs/mock-runner";
import { createRemoteCodingRunner, RemoteRunQueue } from "./runs/remote/remote-worker";
import { createConfiguredSdkRunner } from "./runs/remote/sdk-loader";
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
  const queue = new RemoteRunQueue(client, {
    instanceId: registered.instanceId,
    sdkAgentEnabled: config.sdkAgent.enabled,
  });
  const sandbox = config.testSandbox;
  const runTests: CodingRunnerOptions["runTests"] = sandbox
    ? (input) => runTestCommands({ config: sandbox, ...input })
    : undefined;
  const codingRunner = createRemoteCodingRunner(queue, client, {
    repoRoot: config.repoRoot,
    worktreeRoot: config.worktreeRoot,
    publish: config.publishEnabled,
    runTests,
  });
  const sdkRunner = await createConfiguredSdkRunner({ config, queue, client, runTests });
  const runner: MockRunner = {
    run: (input) => {
      if (queue.workerType(input.runId) === "sdk_agent") {
        if (!sdkRunner) return Promise.resolve({ status: "FAILED", summary: "sdk_agent_disabled" });
        return sdkRunner.run(input);
      }
      return codingRunner.run(input);
    },
  };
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
    `remote worker started: instance=${instanceId} label=${config.workerLabel} concurrency=${config.concurrency} publish=${config.publishEnabled} tests=${config.testSandbox ? "sandbox" : "off"} sdk_agent=${config.sdkAgent.enabled}`,
  );
}

main().catch((err: unknown) => {
  // Never print stack traces or values that could carry the token or URLs with credentials.
  console.error("remote worker failed to start:", err instanceof Error ? redact(err.message) : "unknown error");
  process.exit(1);
});
