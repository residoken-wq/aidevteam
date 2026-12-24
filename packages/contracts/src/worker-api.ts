import { z } from "zod";
import { rejectNullBytes } from "./common";
import { CodingFileSchema, CodingPatchProposalSchema } from "./coding";
import { TaskContractSchema } from "./task-contract";

/**
 * D-6 slice D6-4a (Q3, D-2026-12-12-14): HTTP API for a worker on the isolated runner VPS.
 * The runner holds a worker token only (no DB credentials); every run call also carries the run's claim token.
 */

const Uuid = z.string().uuid();

export const WorkerApiRegisterRequestSchema = z
  .object({
    label: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9._:-]+$/, "label: letters, digits, . _ : - only"),
    maxConcurrency: z.number().int().min(1).max(8).default(1),
  })
  .strict();

export const WorkerApiRegisterResponseSchema = z
  .object({
    instanceId: Uuid,
    leaseMs: z.number().int().positive(),
    heartbeatMs: z.number().int().positive(),
  })
  .strict();

export const WorkerApiHeldRunSchema = z.object({ runId: Uuid, claimToken: Uuid }).strict();

export const WorkerApiHeartbeatRequestSchema = z
  .object({ runs: z.array(WorkerApiHeldRunSchema).max(8).default([]) })
  .strict();

export const WorkerApiHeartbeatResponseSchema = z
  .object({ renewed: z.array(Uuid), lost: z.array(Uuid) })
  .strict();

/** A claimed run with what the runner needs; `contract` is set only when it is approved and unchanged since. */
export const WorkerApiClaimedRunSchema = z
  .object({
    runId: Uuid,
    claimToken: Uuid,
    attempt: z.number().int().positive(),
    leaseExpiresAt: z.string().datetime({ offset: true }).nullable(),
    orgSlug: z.string(),
    projectSlug: z.string(),
    taskNumber: z.number().int().positive(),
    title: z.string(),
    description: z.string().nullable(),
    contract: TaskContractSchema.nullable(),
    /**
     * SDK-1 (ADR-013 §2.2): LLM proxy run token, returned once and only for `sdk_agent` claims. The server stores only
     * its SHA-256; it expires with the lease and is revoked when the run finishes, is cancelled or loses its lease.
     */
    runToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  })
  .strict();

/** SDK-1: which worker type the instance claims for. Empty body = "remote_coding" (unchanged behaviour). */
export const WorkerApiClaimRequestSchema = z
  .object({ workerType: z.enum(["remote_coding", "sdk_agent"]).default("remote_coding") })
  .strict();

export const WorkerApiClaimResponseSchema = z.object({ run: WorkerApiClaimedRunSchema.nullable() }).strict();

export const WorkerApiCompleteRequestSchema = z
  .object({
    instanceId: Uuid,
    claimToken: Uuid,
    status: z.enum(["SUCCEEDED", "FAILED"]),
    summary: rejectNullBytes(z.string().max(2000)),
    log: rejectNullBytes(z.string().max(65_536)).default(""),
    errorCode: z
      .string()
      .max(64)
      .regex(/^[a-z0-9_]+$/)
      .nullable()
      .default(null),
  })
  .strict();

export const WorkerApiCompleteResponseSchema = z.object({ applied: z.boolean() }).strict();

export type WorkerApiClaimRequest = z.infer<typeof WorkerApiClaimRequestSchema>;
export type WorkerApiRegisterRequest = z.infer<typeof WorkerApiRegisterRequestSchema>;
export type WorkerApiRegisterResponse = z.infer<typeof WorkerApiRegisterResponseSchema>;
export type WorkerApiHeartbeatRequest = z.infer<typeof WorkerApiHeartbeatRequestSchema>;
export type WorkerApiHeartbeatResponse = z.infer<typeof WorkerApiHeartbeatResponseSchema>;
export type WorkerApiClaimedRun = z.infer<typeof WorkerApiClaimedRunSchema>;
export type WorkerApiClaimResponse = z.infer<typeof WorkerApiClaimResponseSchema>;
export type WorkerApiCompleteRequest = z.infer<typeof WorkerApiCompleteRequestSchema>;
export type WorkerApiCompleteResponse = z.infer<typeof WorkerApiCompleteResponseSchema>;

/* D6-4b: run-scoped services, so the runner never holds the GitHub App key or the Anthropic API key. */

const HeldRunFields = { instanceId: Uuid, claimToken: Uuid };

export const WorkerApiRepoTokenRequestSchema = z
  .object({ ...HeldRunFields, purpose: z.enum(["fetch", "push"]) })
  .strict();

/** Short-lived installation token scoped to the run's repository only (fetch: contents read; push: contents write). */
export const WorkerApiRepoTokenResponseSchema = z
  .object({
    token: z.string().min(1),
    fullName: z.string(),
    defaultBranch: z.string(),
  })
  .strict();

export const WorkerApiProposePatchRequestSchema = z
  .object({ ...HeldRunFields, files: z.array(CodingFileSchema).min(1).max(20) })
  .strict();

export const WorkerApiProposePatchResponseSchema = z.object({ proposal: CodingPatchProposalSchema }).strict();

export const WorkerApiPullRequestRequestSchema = z
  .object({
    ...HeldRunFields,
    branch: z.string().regex(/^ai\/[A-Za-z0-9._-]{1,100}$/),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    summary: rejectNullBytes(z.string().max(2000)),
  })
  .strict();

export const WorkerApiPullRequestResponseSchema = z
  .object({ prNumber: z.number().int().positive(), htmlUrl: z.string().url() })
  .strict();

export type WorkerApiRepoTokenRequest = z.infer<typeof WorkerApiRepoTokenRequestSchema>;
export type WorkerApiRepoTokenResponse = z.infer<typeof WorkerApiRepoTokenResponseSchema>;
export type WorkerApiProposePatchRequest = z.infer<typeof WorkerApiProposePatchRequestSchema>;
export type WorkerApiProposePatchResponse = z.infer<typeof WorkerApiProposePatchResponseSchema>;
export type WorkerApiPullRequestRequest = z.infer<typeof WorkerApiPullRequestRequestSchema>;
export type WorkerApiPullRequestResponse = z.infer<typeof WorkerApiPullRequestResponseSchema>;
