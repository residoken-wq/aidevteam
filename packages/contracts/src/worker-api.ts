import { z } from "zod";
import { rejectNullBytes } from "./common";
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
  })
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

export type WorkerApiRegisterRequest = z.infer<typeof WorkerApiRegisterRequestSchema>;
export type WorkerApiRegisterResponse = z.infer<typeof WorkerApiRegisterResponseSchema>;
export type WorkerApiHeartbeatRequest = z.infer<typeof WorkerApiHeartbeatRequestSchema>;
export type WorkerApiHeartbeatResponse = z.infer<typeof WorkerApiHeartbeatResponseSchema>;
export type WorkerApiClaimedRun = z.infer<typeof WorkerApiClaimedRunSchema>;
export type WorkerApiClaimResponse = z.infer<typeof WorkerApiClaimResponseSchema>;
export type WorkerApiCompleteRequest = z.infer<typeof WorkerApiCompleteRequestSchema>;
export type WorkerApiCompleteResponse = z.infer<typeof WorkerApiCompleteResponseSchema>;
