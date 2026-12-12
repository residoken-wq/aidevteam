import {
  WorkerApiClaimResponseSchema,
  WorkerApiCompleteResponseSchema,
  WorkerApiHeartbeatResponseSchema,
  WorkerApiProposePatchResponseSchema,
  WorkerApiPullRequestResponseSchema,
  WorkerApiRegisterResponseSchema,
  WorkerApiRepoTokenResponseSchema,
  type CodingFile,
  type CodingPatchProposal,
  type WorkerApiClaimedRun,
  type WorkerApiCompleteRequest,
  type WorkerApiHeartbeatResponse,
  type WorkerApiRegisterResponse,
  type WorkerApiRepoTokenResponse,
} from "@aidevteam/contracts";
import type { z } from "zod";

const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DEFAULT_TIMEOUT_MS = 30_000;
// propose-patch waits for Claude (up to 32k output tokens); keep it below the runner timeout floor (5 minutes).
const PROPOSE_TIMEOUT_MS = 240_000;
const MAX_ERROR_BODY_CHARS = 200;

/** Error from the Worker API; `code` is the server's short message (e.g. `run_not_held`), never the token. */
export class WorkerApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`worker_api_${status}_${code}`);
    this.name = "WorkerApiError";
  }
}

export interface HeldRunRef {
  runId: string;
  instanceId: string;
  claimToken: string;
}

export interface WorkerApiClientOptions {
  /** Control Center base URL. HTTPS only; plain HTTP is allowed for loopback hosts (tests, SSH tunnel). */
  baseUrl: string;
  /** Worker bearer token (the server keeps only its SHA-256). */
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Validates the base URL: https, or http on loopback; no credentials, query or fragment. */
export function parseControlCenterUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("CONTROL_CENTER_URL is not a valid URL");
  }
  const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) {
    throw new Error("CONTROL_CENTER_URL must use https (http only for loopback)");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("CONTROL_CENTER_URL must not contain credentials, query or fragment");
  }
  return url;
}

/**
 * D-6 slice D6-4c: HTTP client for the Worker API (D6-4a/D6-4b), used by the worker on the runner VPS.
 * Never follows redirects (the bearer token must not reach another host) and never puts the token in errors.
 */
export class WorkerApiClient {
  private readonly base: URL;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: WorkerApiClientOptions) {
    if (!TOKEN_RE.test(options.token)) throw new Error("worker token has an invalid format");
    this.base = parseControlCenterUrl(options.baseUrl);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  register(label: string, maxConcurrency: number): Promise<WorkerApiRegisterResponse> {
    return this.post("instances", { label, maxConcurrency }, WorkerApiRegisterResponseSchema, 201);
  }

  heartbeat(instanceId: string, runs: { runId: string; claimToken: string }[]): Promise<WorkerApiHeartbeatResponse> {
    return this.post(`instances/${uuid(instanceId)}/heartbeat`, { runs }, WorkerApiHeartbeatResponseSchema, 200);
  }

  async stop(instanceId: string): Promise<void> {
    await this.send(`instances/${uuid(instanceId)}/stop`, undefined, 204, this.timeoutMs);
  }

  async claim(instanceId: string): Promise<WorkerApiClaimedRun | null> {
    return (await this.post(`instances/${uuid(instanceId)}/claim`, undefined, WorkerApiClaimResponseSchema, 200)).run;
  }

  async complete(runId: string, body: WorkerApiCompleteRequest): Promise<boolean> {
    return (await this.post(`runs/${uuid(runId)}/complete`, body, WorkerApiCompleteResponseSchema, 200)).applied;
  }

  repoToken(held: HeldRunRef, purpose: "fetch" | "push"): Promise<WorkerApiRepoTokenResponse> {
    return this.post(`runs/${uuid(held.runId)}/repo-token`, { ...heldBody(held), purpose }, WorkerApiRepoTokenResponseSchema, 200);
  }

  async proposePatch(held: HeldRunRef, files: CodingFile[]): Promise<CodingPatchProposal> {
    const res = await this.post(
      `runs/${uuid(held.runId)}/propose-patch`,
      { ...heldBody(held), files },
      WorkerApiProposePatchResponseSchema,
      200,
      PROPOSE_TIMEOUT_MS,
    );
    return res.proposal;
  }

  pullRequest(
    held: HeldRunRef,
    input: { branch: string; headSha: string; summary: string },
  ): Promise<{ prNumber: number; htmlUrl: string }> {
    return this.post(`runs/${uuid(held.runId)}/pull-request`, { ...heldBody(held), ...input }, WorkerApiPullRequestResponseSchema, 201);
  }

  private async post<S extends z.ZodTypeAny>(
    path: string,
    body: unknown,
    schema: S,
    expected: number,
    timeoutMs = this.timeoutMs,
  ): Promise<z.infer<S>> {
    const res = await this.send(path, body, expected, timeoutMs);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new WorkerApiError(res.status, "invalid_response");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new WorkerApiError(res.status, "invalid_response");
    return parsed.data;
  }

  private async send(path: string, body: unknown, expected: number, timeoutMs: number): Promise<Response> {
    const url = new URL(`worker-api/v1/${path}`, this.base.href.endsWith("/") ? this.base : `${this.base.href}/`);
    const headers: Record<string, string> = { Authorization: `Bearer ${this.options.token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new WorkerApiError(0, "network_error");
    }
    if (res.status !== expected) {
      throw new WorkerApiError(res.status, await errorCode(res));
    }
    return res;
  }
}

function heldBody(held: HeldRunRef): { instanceId: string; claimToken: string } {
  return { instanceId: held.instanceId, claimToken: held.claimToken };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value: string): string {
  if (!UUID_RE.test(value)) throw new WorkerApiError(0, "invalid_id");
  return value;
}

/** Keeps only a short `[a-z0-9_]` code from the error body; anything else becomes `http_error`. */
async function errorCode(res: Response): Promise<string> {
  try {
    const text = (await res.text()).slice(0, 4096);
    const message = (JSON.parse(text) as { message?: unknown }).message;
    if (typeof message === "string" && /^[a-z0-9_]{1,64}$/.test(message.slice(0, MAX_ERROR_BODY_CHARS))) return message;
  } catch {
    // fall through
  }
  return "http_error";
}
