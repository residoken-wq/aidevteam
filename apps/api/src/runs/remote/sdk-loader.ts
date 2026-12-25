import path from "node:path";
import { pathToFileURL } from "node:url";
import { sdkProxyBaseUrl, type RemoteWorkerConfig } from "../../remote-worker-config";
import type { CodingRunnerOptions } from "../coding-runner";
import { createRemoteSdkAgentRunner, type RemoteRunQueue } from "./remote-worker";
import type { SdkAgentRunner, SdkQueryFn } from "./sdk-agent-runner";
import type { WorkerApiClient } from "./worker-api-client";

export type DynamicSdkImporter = (specifier: string) => Promise<unknown>;

const defaultImporter: DynamicSdkImporter = (specifier) => import(specifier);

/**
 * SDK-2c: dynamically loads `@anthropic-ai/claude-agent-sdk` (or an explicit `sdkPath`) only when
 * `SDK_AGENT_ENABLED=true`, so the worker and `apps/api` start cleanly without the SDK installed.
 */
export async function loadSdkQuery(
  options: { sdkPath?: string | null; importer?: DynamicSdkImporter } = {},
): Promise<SdkQueryFn> {
  const importer = options.importer ?? defaultImporter;
  let specifier = "@anthropic-ai/claude-agent-sdk";
  if (options.sdkPath) {
    if (!path.isAbsolute(options.sdkPath)) {
      throw new Error("SDK_AGENT_SDK_PATH must be an absolute path");
    }
    specifier = pathToFileURL(options.sdkPath).href;
  }

  const mod = (await importer(specifier)) as { query?: unknown } | null | undefined;
  if (!mod || typeof mod.query !== "function") {
    throw new Error("Loaded SDK module does not export query()");
  }
  const queryFn = mod.query as SdkQueryFn;
  return (params) => queryFn(params);
}

/**
 * Builds the `sdk_agent` runner only when `SDK_AGENT_ENABLED=true` and never touches the SDK package otherwise.
 */
export async function createConfiguredSdkRunner(options: {
  config: RemoteWorkerConfig;
  queue: RemoteRunQueue;
  client: WorkerApiClient;
  runTests?: CodingRunnerOptions["runTests"];
  importer?: DynamicSdkImporter;
}): Promise<SdkAgentRunner | null> {
  const { config, queue, client } = options;
  if (!config.sdkAgent.enabled || !config.sdkAgent.sandbox) {
    return null;
  }

  const sdkQuery = await loadSdkQuery({
    sdkPath: config.sdkAgent.sdkPath,
    importer: options.importer,
  });

  return createRemoteSdkAgentRunner(queue, client, {
    repoRoot: config.repoRoot,
    worktreeRoot: config.worktreeRoot,
    publish: config.publishEnabled,
    runTests: options.runTests,
    proxyBaseUrl: sdkProxyBaseUrl(config.controlCenterUrl),
    sandbox: config.sdkAgent.sandbox,
    sdkQuery,
    model: config.sdkAgent.model,
    maxTurns: config.sdkAgent.maxTurns,
    maxBudgetUsd: config.sdkAgent.maxBudgetUsd,
  });
}
