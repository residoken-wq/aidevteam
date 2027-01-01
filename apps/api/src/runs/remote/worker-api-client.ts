import {
  TOOL_APPROVAL_MAX_WAIT_SECONDS,
  WorkerApiClaimResponseSchema,
  WorkerApiCompleteResponseSchema,
  WorkerApiHeartbeatResponseSchema,
  WorkerApiProposePatchResponseSchema,
  WorkerApiPullRequestResponseSchema,
  WorkerApiRegisterResponseSchema,
  WorkerApiRepoTokenResponseSchema,
  WorkerApiRunEventsResponseSchema,
  WorkerApiToolApprovalCreateResponseSchema,
  WorkerApiToolApprovalStatusResponseSchema,
  type CodingFile,
  type CodingPatchProposal,
  type RunEventKind,
  type WorkerApiClaimedRun,
  type WorkerApiCompleteRequest,
  type WorkerApiHeartbeatResponse,
  type WorkerApiRegisterResponse,
  type WorkerApiRepoTokenResponse,
  type WorkerApiRunEventsResponse,
  type WorkerApiToolApprovalCreateResponse,
  type WorkerApiToolApprovalStatusResponse,
  type WorkerType,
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

  async claim(instanceId: string, workerType?: WorkerType): Promise<WorkerApiClaimedRun | null> {
    const body = workerType === undefined ? undefined : { workerType };
    return (await this.post(`instances/${uuid(instanceId)}/claim`, body, WorkerApiClaimResponseSchema, 200)).run;
  }

  async complete(runId: string, body: WorkerApiCompleteRequest): Promise<boolean> {
    return (await this.post(`runs/${uuid(runId)}/complete`, body, WorkerApiCompleteResponseSchema, 200)).applied;
  }

  repoToken(held: HeldRunRef, purpose: "fetch" | "push", signal?: AbortSignal): Promise<WorkerApiRepoTokenResponse> {
    return this.post(
      `runs/${uuid(held.runId)}/repo-token`,
      { ...heldBody(held), purpose },
      WorkerApiRepoTokenResponseSchema,
      200,
      this.timeoutMs,
      signal,
    );
  }

  async proposePatch(held: HeldRunRef, files: CodingFile[], signal?: AbortSignal): Promise<CodingPatchProposal> {
    const res = await this.post(
      `runs/${uuid(held.runId)}/propose-patch`,
      { ...heldBody(held), files },
      WorkerApiProposePatchResponseSchema,
      200,
      PROPOSE_TIMEOUT_MS,
      signal,
    );
    return res.proposal;
  }

  pullRequest(
    held: HeldRunRef,
    input: { branch: string; headSha: string; summary: string },
  ): Promise<{ prNumber: number; htmlUrl: string }> {
    return this.post(`runs/${uuid(held.runId)}/pull-request`, { ...heldBody(held), ...input }, WorkerApiPullRequestResponseSchema, 201);
  }

  createToolApproval(
    held: HeldRunRef,
    input: { tool: string; inputSummary: string; reason?: string },
  ): Promise<WorkerApiToolApprovalCreateResponse> {
    return this.post(
      `runs/${uuid(held.runId)}/tool-approvals`,
      { ...heldBody(held), ...input },
      WorkerApiToolApprovalCreateResponseSchema,
      201,
    );
  }

  async waitToolApproval(
    held: HeldRunRef,
    approvalId: string,
    waitSeconds: number = TOOL_APPROVAL_MAX_WAIT_SECONDS,
    signal?: AbortSignal,
  ): Promise<WorkerApiToolApprovalStatusResponse> {
    const wait = Math.max(0, Math.min(TOOL_APPROVAL_MAX_WAIT_SECONDS, Math.floor(waitSeconds)));
    // Wait a little longer than `wait` seconds on the HTTP socket so the server finishes its long-poll cleanly.
    const timeoutMs = Math.max(this.timeoutMs, (wait + 5) * 1000);
    return this.requestJson(
      "GET",
      `runs/${uuid(held.runId)}/tool-approvals/${uuid(approvalId)}?wait=${wait}`,
      undefined,
      WorkerApiToolApprovalStatusResponseSchema,
      200,
      timeoutMs,
      { "X-Worker-Instance-Id": uuid(held.instanceId), "X-Claim-Token": uuid(held.claimToken) },
      signal,
    );
  }

  appendRunEvents(
    held: HeldRunRef,
    events: { seq: number; kind: RunEventKind; payload: Record<string, unknown> }[],
    signal?: AbortSignal,
  ): Promise<WorkerApiRunEventsResponse> {
    return this.post(
      `runs/${uuid(held.runId)}/events`,
      { ...heldBody(held), events },
      WorkerApiRunEventsResponseSchema,
      200,
      this.timeoutMs,
      signal,
    );
  }

  private async post<S extends z.ZodTypeAny>(
    path: string,
    body: unknown,
    schema: S,
    expected: number,
    timeoutMs = this.timeoutMs,
    signal?: AbortSignal,
  ): Promise<z.infer<S>> {
    return this.requestJson("POST", path, body, schema, expected, timeoutMs, undefined, signal);
  }

  private async requestJson<S extends z.ZodTypeAny>(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    schema: S,
    expected: number,
    timeoutMs = this.timeoutMs,
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<z.infer<S>> {
    const res = await this.send(path, body, expected, timeoutMs, method, extraHeaders, signal);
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

  private async send(
    path: string,
    body: unknown,
    expected: number,
    timeoutMs: number,
    method: "GET" | "POST" = "POST",
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const url = new URL(`worker-api/v1/${path}`, this.base.href.endsWith("/") ? this.base : `${this.base.href}/`);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.token}`,
      Accept: "application/json",
      ...extraHeaders,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: combinedSignal,
      });
    } catch {
      throw new WorkerApiError(0, signal?.aborted ? "aborted" : "network_error");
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
