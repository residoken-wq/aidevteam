import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  GoneException,
} from "@nestjs/common";
import {
  canonicalContractSha256,
  redact,
  TaskContractSchema,
  WorkerApiClaimRequestSchema,
  WorkerApiCompleteRequestSchema,
  WorkerApiHeartbeatRequestSchema,
  WorkerApiMilestoneEventsSchema,
  WorkerApiProposePatchRequestSchema,
  WorkerApiPullRequestRequestSchema,
  WorkerApiRegisterRequestSchema,
  WorkerApiRepoTokenRequestSchema,
  WorkerApiRunEventsRequestSchema,
  WorkerApiToolApprovalCreateRequestSchema,
  WorkerApiToolApprovalWaitQuerySchema,
  type WorkerApiClaimResponse,
  type WorkerApiCompleteResponse,
  type WorkerApiHeartbeatResponse,
  type WorkerApiProposePatchResponse,
  type WorkerApiPullRequestResponse,
  type WorkerApiRegisterResponse,
  type WorkerApiRepoTokenResponse,
  type WorkerApiRunEventsResponse,
  type WorkerApiToolApprovalCreateResponse,
  type WorkerApiToolApprovalStatusResponse,
} from "@aidevteam/contracts";
import type { Pool } from "@aidevteam/db";
import type { Request, Response } from "express";
import { z } from "zod";
import { writeAudit } from "../audit";
import type { AppConfig } from "../config";
import { Public } from "../rbac/decorators";
import { APP_CONFIG, DB_POOL } from "../tokens";
import { parseOr422 } from "../validation";
import { loadCodingRunContext } from "./coding-runner";
import { isSdkAgentOrgEligible } from "../llm-proxy/sdk-agent-eligibility";
import {
  appendRunEvents,
  assertHeldSdkRun,
  createToolApproval,
  expireStaleToolApprovals,
  loadRunWorkerType,
  readToolApprovalStatus,
} from "./run-agent.service";
import { RunQueue } from "./run-queue.service";
import { WorkerRunService } from "./worker-run.service";

const UuidParam = z.string().uuid();
const BEARER_RE = /^Bearer ([A-Za-z0-9_-]{32,256})$/;
const LONG_POLL_STEP_MS = 1000;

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
    const api = await this.authorize(req);
    const input = parseOr422(WorkerApiRegisterRequestSchema, body);
    const instanceId = await this.runQueue.registerInstance(
      `remote:${input.label}`,
      input.maxConcurrency,
      api.orgId,
      api.credentialId,
    );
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
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, instanceId);
    const input = parseOr422(WorkerApiHeartbeatRequestSchema, body);
    await this.requireInstanceInOrg(id, api, "POST /worker-api/v1/instances/:instanceId/heartbeat");
    if (!(await this.runQueue.heartbeatInstance(id))) {
      throw new GoneException({ statusCode: 410, message: "instance_stopped" });
    }
    return this.runQueue.heartbeat(id, input.runs, api.leaseMs);
  }

  @Public()
  @Post("instances/:instanceId/stop")
  @HttpCode(204)
  async stop(@Req() req: Request, @Param("instanceId") instanceId: string): Promise<void> {
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, instanceId);
    await this.requireInstanceInOrg(id, api, "POST /worker-api/v1/instances/:instanceId/stop");
    await this.runQueue.stopInstance(id);
  }

  @Public()
  @Post("instances/:instanceId/claim")
  @HttpCode(200)
  async claim(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("instanceId") instanceId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiClaimResponse> {
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, instanceId);
    // SDK-1: an empty body keeps the D6-6a behaviour (remote_coding runs only).
    const input = parseOr422(WorkerApiClaimRequestSchema, body ?? {});
    await this.requireInstanceInOrg(id, api, "POST /worker-api/v1/instances/:instanceId/claim");
    let runToken: string | undefined;
    if (input.workerType === "sdk_agent") {
      // Invisible unless SDK_AGENT_ENABLED; only orgs allowed by ADR-013 §2.1/§2.8 get sdk_agent runs.
      if (!this.config.sdkAgent?.enabled) throw new NotFoundException();
      if (!(await isSdkAgentOrgEligible(this.pool, api.orgId, this.config.defaultBudgetOrg ?? null))) {
        return { run: null };
      }
      // The plaintext leaves the server once, in this response; only its SHA-256 is stored.
      runToken = randomBytes(32).toString("base64url");
      res.setHeader("Cache-Control", "no-store");
    }
    // D6-6a: the Worker API only hands out runs dispatched to "remote_coding" (or, SDK-1, "sdk_agent") workers.
    const job = await this.runQueue.claim(
      id,
      api.leaseMs,
      undefined,
      input.workerType,
      {
        orgId: api.orgId,
        orgMaxConcurrency: api.orgMaxConcurrency,
        globalMaxConcurrency: api.globalMaxConcurrency,
      },
      runToken ? { sha256: createHash("sha256").update(runToken).digest("hex") } : undefined,
    );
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
        ...(runToken ? { runToken } : {}),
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
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiCompleteRequestSchema, body);
    await this.requireRunInOrg(id, api, "POST /worker-api/v1/runs/:runId/complete");
    await this.requireInstanceInOrg(input.instanceId, api, "POST /worker-api/v1/runs/:runId/complete");
    // Only the instance holding the lease may finish the run (the claim token is checked again on update).
    const owned = await this.pool.query(
      `SELECT 1 FROM agent_runs WHERE id = $1 AND org_id = $4 AND lease_owner = $2 AND claim_token = $3 AND status = 'RUNNING'`,
      [id, input.instanceId, input.claimToken, api.orgId],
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
    const api = await this.authorize(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiRepoTokenRequestSchema, body);
    await this.requireRunInOrg(id, api, "POST /worker-api/v1/runs/:runId/repo-token");
    await this.requireInstanceInOrg(input.instanceId, api, "POST /worker-api/v1/runs/:runId/repo-token");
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
    const api = await this.authorize(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiProposePatchRequestSchema, body);
    await this.requireRunInOrg(id, api, "POST /worker-api/v1/runs/:runId/propose-patch");
    await this.requireInstanceInOrg(input.instanceId, api, "POST /worker-api/v1/runs/:runId/propose-patch");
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
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiPullRequestRequestSchema, body);
    await this.requireRunInOrg(id, api, "POST /worker-api/v1/runs/:runId/pull-request");
    await this.requireInstanceInOrg(input.instanceId, api, "POST /worker-api/v1/runs/:runId/pull-request");
    return this.runs.pullRequest(
      { runId: id, instanceId: input.instanceId, claimToken: input.claimToken },
      { branch: input.branch, headSha: input.headSha, summary: input.summary },
    );
  }

  // SDK-2a (ADR-013 §2.5, §2.6): tool approvals and events of sdk_agent runs. Invisible unless SDK_AGENT_ENABLED,
  // like the sdk_agent claim; only the instance holding the lease of an sdk_agent run may call them.
  @Public()
  @Post("runs/:runId/tool-approvals")
  @HttpCode(201)
  async requestToolApproval(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiToolApprovalCreateResponse> {
    const api = await this.authorizeSdk(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const input = parseOr422(WorkerApiToolApprovalCreateRequestSchema, body);
    const route = "POST /worker-api/v1/runs/:runId/tool-approvals";
    await this.requireRunInOrg(id, api, route);
    await this.requireInstanceInOrg(input.instanceId, api, route);
    const held = { runId: id, orgId: api.orgId, instanceId: input.instanceId, claimToken: input.claimToken };
    await assertHeldSdkRun(this.pool, held, true);
    const created = await createToolApproval(this.pool, held, input);
    return { id: created.id, status: "pending", expiresAt: created.expiresAt };
  }

  /**
   * Long-poll: answers as soon as the approval is no longer pending, or after `wait` seconds (max 25). The instance
   * id and claim token come in headers (X-Worker-Instance-Id, X-Claim-Token) so they never land in access logs.
   */
  @Public()
  @Get("runs/:runId/tool-approvals/:approvalId")
  async waitToolApproval(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("runId") runId: string,
    @Param("approvalId") approvalId: string,
    @Query() query: unknown,
  ): Promise<WorkerApiToolApprovalStatusResponse> {
    const api = await this.authorizeSdk(req);
    res.setHeader("Cache-Control", "no-store");
    const id = parseOr422(UuidParam, runId);
    const aid = parseOr422(UuidParam, approvalId);
    const q = parseOr422(WorkerApiToolApprovalWaitQuerySchema, query ?? {});
    const instanceId = parseOr422(UuidParam, req.headers["x-worker-instance-id"]);
    const claimToken = parseOr422(UuidParam, req.headers["x-claim-token"]);
    const route = "GET /worker-api/v1/runs/:runId/tool-approvals/:approvalId";
    await this.requireRunInOrg(id, api, route);
    await this.requireInstanceInOrg(instanceId, api, route);
    await assertHeldSdkRun(this.pool, { runId: id, orgId: api.orgId, instanceId, claimToken }, false);

    let closed = false;
    req.on("close", () => {
      closed = true;
    });
    const deadline = Date.now() + q.wait * 1000;
    for (;;) {
      await expireStaleToolApprovals(this.pool, { orgId: api.orgId, runId: id });
      const status = await readToolApprovalStatus(this.pool, api.orgId, id, aid);
      if (!status) throw new NotFoundException();
      const remaining = deadline - Date.now();
      if (status.status !== "pending" || remaining <= 0 || closed) return status;
      await new Promise((resolve) => setTimeout(resolve, Math.min(LONG_POLL_STEP_MS, remaining)));
    }
  }

  @Public()
  @Post("runs/:runId/events")
  @HttpCode(200)
  async appendEvents(
    @Req() req: Request,
    @Param("runId") runId: string,
    @Body() body: unknown,
  ): Promise<WorkerApiRunEventsResponse> {
    const api = await this.authorize(req);
    const id = parseOr422(UuidParam, runId);
    const route = "POST /worker-api/v1/runs/:runId/events";
    await this.requireRunInOrg(id, api, route);
    // RUN-PROGRESS-1: remote_coding runs may report milestones without SDK_AGENT_ENABLED; for any other run the route
    // stays invisible while the flag is off.
    const milestonesOnly = (await loadRunWorkerType(this.pool, api.orgId, id)) === "remote_coding";
    if (!milestonesOnly && !this.config.sdkAgent?.enabled) throw new NotFoundException();
    const input = parseOr422(WorkerApiRunEventsRequestSchema, body);
    if (milestonesOnly) parseOr422(WorkerApiMilestoneEventsSchema, input.events);
    await this.requireInstanceInOrg(input.instanceId, api, route);
    const held = { runId: id, orgId: api.orgId, instanceId: input.instanceId, claimToken: input.claimToken };
    await assertHeldSdkRun(this.pool, held, true, ["sdk_agent", "remote_coding"]);
    return appendRunEvents(this.pool, held, input.events);
  }

  private async authorizeSdk(req: Request): ReturnType<WorkerApiController["authorize"]> {
    if (!this.config.sdkAgent?.enabled) throw new NotFoundException();
    return this.authorize(req);
  }

  private async requireInstanceInOrg(
    instanceId: string,
    api: { orgId: string; credentialId: string | null },
    route: string,
  ): Promise<void> {
    if (api.credentialId === null) {
      // Instances registered before 0051 have no org. The legacy shared token is bound to one org
      // (WORKER_API_LEGACY_TOKEN_ORG), so it adopts them on first use instead of stranding the
      // running runner with 404s. Credential-registered instances always carry an org already.
      await this.pool.query(
        `UPDATE worker_instances SET org_id = $2
          WHERE id = $1 AND org_id IS NULL AND runner_credential_id IS NULL`,
        [instanceId, api.orgId],
      );
    }
    const res = await this.pool.query(
      `SELECT 1 FROM worker_instances WHERE id = $1 AND org_id = $2`,
      [instanceId, api.orgId],
    );
    if ((res.rowCount ?? 0) === 0) {
      await writeAudit(this.pool, {
        action: "worker_api.cross_org_denied",
        orgId: api.orgId,
        targetType: "route",
        targetId: route,
        metadata: {
          reason: "instance_not_in_org",
          credentialId: api.credentialId,
        },
      });
      throw new NotFoundException();
    }
  }

  private async requireRunInOrg(
    runId: string,
    api: { orgId: string; credentialId: string | null },
    route: string,
  ): Promise<void> {
    const res = await this.pool.query(
      `SELECT 1 FROM agent_runs WHERE id = $1 AND org_id = $2`,
      [runId, api.orgId],
    );
    if ((res.rowCount ?? 0) === 0) {
      await writeAudit(this.pool, {
        action: "worker_api.cross_org_denied",
        orgId: api.orgId,
        targetType: "route",
        targetId: route,
        metadata: {
          reason: "run_not_in_org",
          credentialId: api.credentialId,
        },
      });
      throw new NotFoundException();
    }
  }

  private async authorize(req: Request): Promise<{
    orgId: string;
    credentialId: string | null;
    orgMaxConcurrency: number | null;
    globalMaxConcurrency: number;
    leaseMs: number;
    heartbeatMs: number;
  }> {
    const api = this.config.workerApi;
    if (!api?.enabled) {
      throw new NotFoundException();
    }
    const header = req.headers.authorization;
    const match = typeof header === "string" ? BEARER_RE.exec(header) : null;
    if (!match) {
      throw new UnauthorizedException({ statusCode: 401, message: "worker_token_required" });
    }
    const presented = createHash("sha256").update(match[1]!).digest();
    const presentedHex = presented.toString("hex");
    const globalMaxConcurrency = api.globalMaxConcurrency ?? 3;

    const credRes = await this.pool.query<{
      id: string;
      org_id: string;
      token_sha256: string;
      max_concurrency: number;
      expired: boolean;
      revoked_at: Date | null;
    }>(
      `SELECT id, org_id, token_sha256, max_concurrency, (expires_at <= now()) AS expired, revoked_at
         FROM runner_credentials
        WHERE token_sha256 = $1`,
      [presentedHex],
    );
    if (credRes.rows[0]) {
      const cred = credRes.rows[0];
      const expected = Buffer.from(cred.token_sha256, "hex");
      const hashOk = expected.length === presented.length && timingSafeEqual(expected, presented);
      if (!hashOk || cred.revoked_at !== null || cred.expired) {
        throw new UnauthorizedException({ statusCode: 401, message: "worker_token_invalid" });
      }
      return {
        orgId: cred.org_id,
        credentialId: cred.id,
        orgMaxConcurrency: cred.max_concurrency,
        globalMaxConcurrency,
        leaseMs: api.leaseMs,
        heartbeatMs: api.heartbeatMs,
      };
    }

    let ok = false;
    for (const hex of api.tokenSha256) {
      const expected = Buffer.from(hex, "hex");
      // Compare every configured hash so timing does not reveal which one matched.
      if (expected.length === presented.length && timingSafeEqual(expected, presented)) ok = true;
    }
    if (!ok || !api.legacyTokenOrg) {
      throw new UnauthorizedException({ statusCode: 401, message: "worker_token_invalid" });
    }
    const orgRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM orgs WHERE slug = $1 AND archived_at IS NULL`,
      [api.legacyTokenOrg],
    );
    if (!orgRes.rows[0]) {
      throw new UnauthorizedException({ statusCode: 401, message: "worker_token_invalid" });
    }
    return {
      orgId: orgRes.rows[0].id,
      credentialId: null,
      orgMaxConcurrency: null,
      globalMaxConcurrency,
      leaseMs: api.leaseMs,
      heartbeatMs: api.heartbeatMs,
    };
  }
}
