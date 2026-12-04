import type { Pool } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { getPricingForModel, type PricingTable } from "../manager/pricing";

export interface ReserveBudgetParams {
  orgId: string;
  provider: string;
  model: string;
  purpose: "manager_plan" | "manager_review" | "coding_patch" | "pr_review";
  reserveUsdMicros: number;
  monthlyBudgetUsd: number;
  auditActionOnExceeded?: string;
}

export interface ReserveBudgetResult {
  budgetExceeded: boolean;
  usageId: string | null;
}

export interface CompleteUsageParams {
  usageId: string;
  model: string;
  costUsdMicros: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  requestId?: string | null;
}

export interface FailUsageParams {
  usageId: string;
  model?: string | null;
  costUsdMicros: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  requestId?: string | null;
}

export function estimateReserveUsdMicros(
  totalPromptChars: number,
  maxTokens: number,
  model: string,
  pricingTable?: PricingTable,
): number {
  const estimatedInputTokens = Math.ceil(totalPromptChars / 3);
  const { pricing } = getPricingForModel(model, pricingTable);
  return Math.round(
    estimatedInputTokens * pricing.inputPer1M + maxTokens * pricing.outputPer1M,
  );
}

export async function reserveProviderBudget(
  pool: Pool,
  params: ReserveBudgetParams,
): Promise<ReserveBudgetResult> {
  const budgetUsdMicros = BigInt(Math.round(params.monthlyBudgetUsd * 1_000_000));
  const reserveBigInt = BigInt(params.reserveUsdMicros);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [`provider_budget:${params.provider}`],
    );

    const spentRes = await client.query<{ spent: string }>(`
      SELECT COALESCE(SUM(
        CASE
          WHEN status = 'completed' THEN cost_usd_micros
          WHEN status = 'reserved' THEN reserved_usd_micros
          WHEN status = 'failed' THEN COALESCE(cost_usd_micros, 0)
          ELSE 0
        END
      ), 0)::text AS spent
      FROM provider_usage
      WHERE provider = $1
        AND created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND created_at < ((date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') + interval '1 month') AT TIME ZONE 'Asia/Ho_Chi_Minh')
    `, [params.provider]);

    const spent = BigInt(spentRes.rows[0]?.spent ?? "0");

    if (spent + reserveBigInt > budgetUsdMicros) {
      await writeAudit(client, {
        action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
        orgId: params.orgId,
        metadata: {
          spentUsdMicros: Number(spent),
          reserveUsdMicros: params.reserveUsdMicros,
          budgetUsdMicros: Number(budgetUsdMicros),
          purpose: params.purpose,
        },
      });
      await client.query("COMMIT");
      return { budgetExceeded: true, usageId: null };
    }

    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO provider_usage (
         org_id, provider, model, purpose, status, reserved_usd_micros
       ) VALUES (
         $1, $2, $3, $4, 'reserved', $5
       ) RETURNING id`,
      [params.orgId, params.provider, params.model, params.purpose, params.reserveUsdMicros],
    );

    await client.query("COMMIT");
    return { budgetExceeded: false, usageId: insertRes.rows[0]!.id };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function completeProviderUsage(
  pool: Pool,
  params: CompleteUsageParams,
): Promise<void> {
  await pool.query(
    `UPDATE provider_usage
        SET status = 'completed',
            model = $2,
            cost_usd_micros = $3,
            input_tokens = $4,
            output_tokens = $5,
            cache_read_tokens = $6,
            cache_write_tokens = $7,
            request_id = $8,
            finished_at = now()
      WHERE id = $1`,
    [
      params.usageId,
      params.model,
      params.costUsdMicros,
      params.inputTokens,
      params.outputTokens,
      params.cacheReadTokens ?? null,
      params.cacheWriteTokens ?? null,
      params.requestId ?? null,
    ],
  );
}

export async function failProviderUsage(
  pool: Pool,
  params: FailUsageParams,
): Promise<void> {
  await pool.query(
    `UPDATE provider_usage
        SET status = 'failed',
            model = COALESCE($2, model),
            cost_usd_micros = $3,
            input_tokens = $4,
            output_tokens = $5,
            cache_read_tokens = $6,
            cache_write_tokens = $7,
            request_id = $8,
            finished_at = now()
      WHERE id = $1`,
    [
      params.usageId,
      params.model ?? null,
      params.costUsdMicros,
      params.inputTokens ?? null,
      params.outputTokens ?? null,
      params.cacheReadTokens ?? null,
      params.cacheWriteTokens ?? null,
      params.requestId ?? null,
    ],
  ).catch(() => {});
}
