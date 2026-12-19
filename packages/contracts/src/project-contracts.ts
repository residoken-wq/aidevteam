import { z } from "zod";
import { canonicalContractSha256 } from "./github-issue";
import { TASK_STATUSES } from "./task";
import { TaskContractSchema, type TaskContract } from "./task-contract";

export const CONTRACT_STATES = ["missing", "pending", "approved", "stale"] as const;
export const ContractStateSchema = z.enum(CONTRACT_STATES);
export type ContractState = z.infer<typeof ContractStateSchema>;

export const PROJECT_CONTRACT_STATUS_FILTERS = ["pending", "approved", "stale", "missing", "all"] as const;
export const ProjectContractStatusFilterSchema = z.enum(PROJECT_CONTRACT_STATUS_FILTERS);
export type ProjectContractStatusFilter = z.infer<typeof ProjectContractStatusFilterSchema>;

export const PROJECT_CONTRACTS_OBJECTIVE_MAX_LENGTH = 300;
export const PROJECT_CONTRACTS_MAX_LIMIT = 100;
export const PROJECT_CONTRACTS_DEFAULT_LIMIT = 50;

export const ProjectContractsQuerySchema = z
  .object({
    status: ProjectContractStatusFilterSchema.default("pending"),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PROJECT_CONTRACTS_MAX_LIMIT)
      .default(PROJECT_CONTRACTS_DEFAULT_LIMIT),
    cursor: z
      .string()
      .regex(/^[1-9][0-9]{0,8}$/, "cursor must be a positive integer")
      .optional(),
  })
  .strict();

export type ProjectContractsQuery = z.infer<typeof ProjectContractsQuerySchema>;

export const ProjectContractSummarySchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    taskStatus: z.enum(TASK_STATUSES),
    contractState: ContractStateSchema,
    contractSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    objective: z.string().nullable(),
    acceptanceCriteria: z.array(
      z
        .object({
          id: z.string(),
          text: z.string(),
        })
        .strict(),
    ),
    allowedPaths: z.array(z.string()),
    forbiddenPaths: z.array(z.string()),
    testCommands: z.array(z.array(z.string())),
    approvedAt: z.string().nullable(),
    approvedByGithubLogin: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strict();

export type ProjectContractSummary = z.infer<typeof ProjectContractSummarySchema>;

export const ProjectContractsCountsSchema = z
  .object({
    pending: z.number().int().nonnegative(),
    approved: z.number().int().nonnegative(),
    stale: z.number().int().nonnegative(),
    missing: z.number().int().nonnegative(),
    all: z.number().int().nonnegative(),
  })
  .strict();

export type ProjectContractsCounts = z.infer<typeof ProjectContractsCountsSchema>;

export const ProjectContractsResponseSchema = z
  .object({
    items: z.array(ProjectContractSummarySchema),
    nextCursor: z.string().nullable(),
    counts: ProjectContractsCountsSchema,
  })
  .strict();

export type ProjectContractsResponse = z.infer<typeof ProjectContractsResponseSchema>;

export const ApproveTaskContractRequestSchema = z
  .object({
    expectedSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "expectedSha256 must be a 64-character lowercase hex SHA-256")
      .optional(),
  })
  .strict();

export type ApproveTaskContractRequest = z.infer<typeof ApproveTaskContractRequestSchema>;

export interface ComputedContractState {
  contractState: ContractState;
  contractSha256: string | null;
  parsedContract: TaskContract | null;
}

/**
 * Compute the contract review state for a task row.
 * Invalid or missing contracts are treated as `missing` with `contractSha256 = null`.
 */
export function computeContractState(
  contract: unknown,
  approvedAt: Date | string | null,
  approvedSha256: string | null,
): ComputedContractState {
  if (contract === null || contract === undefined) {
    return { contractState: "missing", contractSha256: null, parsedContract: null };
  }

  const parsed = TaskContractSchema.safeParse(contract);
  if (!parsed.success) {
    return { contractState: "missing", contractSha256: null, parsedContract: null };
  }

  const contractSha256 = canonicalContractSha256(parsed.data);
  if (approvedAt === null || approvedSha256 === null) {
    return { contractState: "pending", contractSha256, parsedContract: parsed.data };
  }

  if (approvedSha256 !== contractSha256) {
    return { contractState: "stale", contractSha256, parsedContract: parsed.data };
  }

  return { contractState: "approved", contractSha256, parsedContract: parsed.data };
}

export function truncateContractObjective(
  objective: string,
  maxLength = PROJECT_CONTRACTS_OBJECTIVE_MAX_LENGTH,
): string {
  if (objective.length <= maxLength) return objective;
  return objective.slice(0, maxLength);
}
