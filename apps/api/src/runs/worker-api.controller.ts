import { createHash, timingSafeEqual } from "node:crypto";
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  GoneException,
} from "@nestjs/common";
import {
  canonicalContractSha256,
  redact,
  TaskContractSchema,
  WorkerApiCompleteRequestSchema,
  WorkerApiHeartbeatRequestSchema,
  WorkerApiProposePatchRequestSchema,
  WorkerApiPullRequestRequestSchema,
  WorkerApiRegisterRequestSchema,
  WorkerApiRepoTokenRequestSchema,
  type WorkerApiClaimResponse,
  type WorkerApiCompleteResponse,
  type WorkerApiHeartbeatResponse,
  type WorkerApiProposePatchResponse,
  type WorkerApiPullRequestResponse,
  type WorkerApiRegisterResponse,
  type WorkerApiRepoTokenResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import { z } from "zod";
import type { AppConfig } from "../config";
import { Public } from "../rbac/decorators";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";
import { loadCodingRunContext } from "./coding-runner";
import { RunQueue } from "./run-queue.service";
import { WorkerRunService } from "./worker-run.service";

const UuidParam = z.string().uuid();
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]{32,256})$/;

/**
 * D-6 slice D6-4a (Q3, D-2026-12-12-14): API for workers on the isolated runner VPS.
 * - Off unless WORKER_API_ENABLED=true (404 otherwise, so the surface is invisible).
 * - Authenticated by a worker bearer token whose SHA-256 is configured; no session, no cookie, so the session CSRF
 *   check does not apply. Run calls additionally need the run's claim token and the owning instance id.
 * - Returns a task contract only when it is approved and unchanged since approval.
 */
@Controller("worker-api/v1")
export class WorkerApiController {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly runQueue: RunQueue,
    private readonly runs: WorkerRunService,
  ) {}

  @Public()
  @Post("instances")
  @HttpCode(201)
  async register(@Req() req: Request, @Body() body: unknown): Promise<WorkerApiRegisterResponse> {
    const api = this.authorize(req);
    const input = parseOr422(WorkerApiRegisterRequestSchema, body);
    const instanceId = await this.runQueue.registerInstance(`remote:${input.label}`, input.maxConcurrency);
    return { instanceId, leaseMs: api.leaseMs, heartbeatMs: api.heartbeatMs };
  }

  @Public()
  @Post("instances/:instanceId/heartbeat")
  @HttpCode(200)
  async heartbeat(
    @Req() req: Request,
    @Param("instanceId") instanceId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiHeartbeatResponse> {
    const api = this.authorize(req);
    const id = parseOr422(UuidParam, instanceId);
    const input = parseOr422(WorkerApiHeartbeatRequestSchema, body);
    if (!(await this.runQueue.heartbeatInstance(id))) {
      throw new GoneException({ statusCode: 410, message: "instance_stopped" });
    }
    return this.runQueue.heartbeat(id, input.runs, api.leaseMs);
  }

  @Public()
  @Post("instances/:instanceId/stop")
  @HttpCode(204)
  async stop(@Req() req: Request, @Param("instanceId") instanceId: string): Promise<void> {
    this.authorize(req);
    await this.runQueue.stopInstance(parseOr422(UuidParam, instanceId));
  }

  @Public()
  @Post("instances/:instanceId/claim")
  @HttpCode(200)
  async claim(@Req() req: Request, @Param("instanceId") instanceId: string): Promise<WorkerApiClaimResponse> {
    const api = this.authorize(req);
    const id = parseOr422(UuidParam, instanceId);
    // D6-6a: the Worker API only hands out runs dispatched to "remote_coding" workers.
    const job = await this.runQueue.claim(id, api.leaseMs, undefined, "remote_coding");
    if (!job) return { run: null };
    const ctx = await loadCodingRunContext(this.pool, job.id);
    if (!ctx) return { run: null };
    const parsed = TaskContractSchema.safeParse(ctx.contract);
    const approved =
      parsed.success &&
      ctx.contractApprovedSha256 !== null &&
      canonicalContractSha256(parsed.data) === ctx.contractApprovedSha256;
    return {
      run: {
        runId: job.id,
        claimToken: job.claimToken,
        attempt: job.attempt,
        leaseExpiresAt: job.leaseExpiresAt ? new Date(job.leaseExpiresAt).toISOString() : null,
        orgSlug: ctx.orgSlug,
        projectSlug: ctx.projectSlug,
        taskNumber: ctx.taskNumber,
        title: ctx.title,
        description: ctx.description,
        contract: approved && parsed.success ? parsed.data : null,
      },
    };
  }

  @Public()
  @Post("runs/:runId/complete")
  @HttpCode(200)
  async complete(
    @Req() req: Request,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiCompleteResponse> {
    this.authorize(req);
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiCompleteRequestSchema, body);
    // Only the instance holding the lease may finish the run (the claim token is checked again on update).
    const owned = await this.pool.query(
      `SELECT 1 FROM agent_runs WHERE id = $1 AND lease_owner = $2 AND claim_token = $3 AND status = 'RUNNING'`,
      [id, input.instanceId, input.claimToken],
    );
    if ((owned.rowCount ?? 0) === 0) return { applied: false };
    const res = await this.runQueue.complete(id, input.claimToken, {
      status: input.status,
      summary: redact(input.summary).slice(0, 2000),
      log: redact(input.log).slice(0, 65_536),
      errorCode: input.errorCode,
    });
    return { applied: res.applied };
  }

  // D6-4b: run-scoped services (404 unless WORKER_API_CODING_ENABLED). Responses carry a short-lived token or
  // model output, so they must never be cached.
  @Public()
  @Post("runs/:runId/repo-token")
  @HttpCode(200)
  async repoToken(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiRepoTokenResponse> {
    this.authorize(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiRepoTokenRequestSchema, body);
    return this.runs.repoToken({ runId: id, instanceId: input.instanceId, claimToken: input.claimToken }, input.purpose);
  }

  @Public()
  @Post("runs/:runId/propose-patch")
  @HttpCode(200)
  async proposePatch(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiProposePatchResponse> {
    this.authorize(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiProposePatchRequestSchema, body);
    const proposal = await this.runs.proposePatch(
      { runId: id, instanceId: input.instanceId, claimToken: input.claimToken },
      input.files,
    );
    return { proposal };
  }

  @Public()
  @Post("runs/:runId/pull-request")
  @HttpCode(201)
  async pullRequest(
    @Req() req: Request,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiPullRequestResponse> {
    this.authorize(req);
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiPullRequestRequestSchema, body);
    return this.runs.pullRequest(
      { runId: id, instanceId: input.instanceId, claimToken: input.claimToken },
      { branch: input.branch, headSha: input.headSha, summary: input.summary },
    );
  }

  private authorize(req: Request): { leaseMs: number; heartbeatMs: number } {
    const api = this.config.workerApi;
    if (!api?.enabled || api.tokenSha256.length === 0) {
      throw new NotFoundException();
    }
    const header = req.headers.authorization;
    const match = typeof header === "string" ? BEARER_RE.exec(header) : null;
    if (!match) {
      throw new UnauthorizedException({ statusCode: 401, message: "worker_token_required" });
    }
    const presented = createHash("sha256").update(match[1]!).digest();
    let ok = false;
    for (const hex of api.tokenSha256) {
      const expected = Buffer.from(hex, "hex");
      // Compare every configured hash so timing does not reveal which one matched.
      if (expected.length === presented.length && timingSafeEqual(expected, presented)) ok = true;
    }
    if (!ok) {
      throw new UnauthorizedException({ statusCode: 401, message: "worker_token_invalid" });
    }
    return { leaseMs: api.leaseMs, heartbeatMs: api.heartbeatMs };
  }
}
