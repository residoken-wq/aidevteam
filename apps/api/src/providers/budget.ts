import type { Pool, PoolClient } from "@aidevteam/db";
import { writeAudit } from "../audit";
import { getPricingForModel, type PricingTable } from "../manager/pricing";

// Instance-wide budget spans all orgs (which may have different timezones), so it uses a fixed reference timezone.
const INSTANCE_BUDGET_TIMEZONE = "Asia/Ho_Chi_Minh";
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,128}$/;

export interface ReserveBudgetParams {
  orgId: string;
  provider: string;
  model: string;
  purpose: "manager_plan" | "manager_review" | "coding_patch" | "pr_review" | "sdk_agent" | "docs_draft" | "support_answer";
  reserveUsdMicros: number;
  monthlyBudgetUsd: number;
  defaultBudgetOrg?: string | null;
  providerAccountId?: string | null;
  idempotencyKey?: string | null;
  now?: Date;
  auditActionOnExceeded?: string;
  /**
   * SDK-1 (ADR-013 §2.2 step 4): per-run cost cap. Checked in the same transaction as the org/account/instance tiers,
   * after the org lock, so concurrent requests of one run cannot together exceed the cap. The usage row records run_id.
   */
  runCap?: { runId: string; capUsdMicros: number } | null;
  /**
   * SUPPORT-CAP-1 (D-2027-01-01-08): optional monthly cap across all orgs for `(provider, purpose)` in `INSTANCE_BUDGET_TIMEZONE`.
   * Checked in the same transaction under the instance lock so concurrent requests cannot together exceed the cap.
   */
  purposeCap?: { capUsd: number } | null;
}

export type ReserveBudgetRejectionReason =
  | "org_budget_not_configured"
  | "org_budget_exceeded"
  | "account_budget_exceeded"
  | "instance_budget_exceeded"
  | "purpose_budget_exceeded"
  | "provider_account_unavailable"
  | "run_budget_exceeded";

export interface ReserveBudgetResult {
  budgetExceeded: boolean;
  usageId: string | null;
  reason?: ReserveBudgetRejectionReason;
}

export interface CompleteUsageParams {
  orgId: string;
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
  orgId: string;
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

function parseUsdDecimalToMicros(raw: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error("invalid USD decimal value");
  }
  const [intPart, fracPart = ""] = trimmed.split(".");
  return BigInt(intPart!) * 1_000_000n + BigInt(fracPart.slice(0, 6).padEnd(6, "0"));
}

async function sumUsageInMonth(
  client: PoolClient,
  whereClause: string,
  whereParams: unknown[],
  refTsIso: string | null,
  timezone: string,
): Promise<bigint> {
  const pIdx = whereParams.length;
  const tzParam = `$${pIdx + 1}`;
  const refParam = `$${pIdx + 2}`;
  const res = await client.query<{ spent: string }>(
    `SELECT COALESCE(SUM(
       CASE
         WHEN status = 'completed' THEN cost_usd_micros
         WHEN status = 'reserved' THEN reserved_usd_micros
         WHEN status = 'failed' THEN COALESCE(cost_usd_micros, 0)
         ELSE 0
       END
     ), 0)::text AS spent
     FROM provider_usage
     WHERE ${whereClause}
       AND created_at >= (date_trunc('month', COALESCE(${refParam}::timestamptz, now()) AT TIME ZONE ${tzParam}) AT TIME ZONE ${tzParam})
       AND created_at < ((date_trunc('month', COALESCE(${refParam}::timestamptz, now()) AT TIME ZONE ${tzParam}) + interval '1 month') AT TIME ZONE ${tzParam})`,
    [...whereParams, timezone, refTsIso],
  );
  return BigInt(res.rows[0]?.spent ?? "0");
}

export async function reserveProviderBudget(
  pool: Pool,
  params: ReserveBudgetParams,
): Promise<ReserveBudgetResult> {
  if (!Number.isInteger(params.reserveUsdMicros) || params.reserveUsdMicros < 0) {
    throw new Error("reserveUsdMicros must be a non-negative integer");
  }
  if (!Number.isFinite(params.monthlyBudgetUsd) || params.monthlyBudgetUsd < 0) {
    throw new Error("monthlyBudgetUsd must be a non-negative finite number");
  }
  const idempotencyKey = params.idempotencyKey ?? null;
  if (idempotencyKey !== null && !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new Error("idempotencyKey must be 1-128 printable ASCII characters");
  }
  const purposeCap = params.purposeCap ?? null;
  if (purposeCap !== null) {
    if (
      typeof purposeCap !== "object" ||
      typeof purposeCap.capUsd !== "number" ||
      !Number.isFinite(purposeCap.capUsd) ||
      purposeCap.capUsd <= 0
    ) {
      throw new Error("purposeCap.capUsd must be a positive finite number");
    }
  }

  const instanceBudgetMicros = BigInt(Math.round(params.monthlyBudgetUsd * 1_000_000));
  const reserveBigInt = BigInt(params.reserveUsdMicros);
  const providerAccountId = params.providerAccountId ?? null;
  const refTsIso = params.now ? params.now.toISOString() : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Fixed lock order (ADR-010 §2.1): instance -> org -> account (only when account is present).
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [`provider_budget:instance:${params.provider}`],
    );
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      [`provider_budget:org:${params.orgId}:${params.provider}`],
    );
    if (providerAccountId !== null) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        [`provider_budget:account:${providerAccountId}`],
      );
    }

    if (idempotencyKey !== null) {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM provider_usage WHERE org_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [params.orgId, idempotencyKey],
      );
      if (existing.rows[0]) {
        await client.query("COMMIT");
        return { budgetExceeded: false, usageId: existing.rows[0].id };
      }
    }

    // 1. Resolve org budget (fail closed unless org_budgets has a row or org matches DEFAULT_BUDGET_ORG).
    const orgBudgetRes = await client.query<{
      monthly_budget_usd_micros: string;
      timezone: string;
    }>(
      `SELECT monthly_budget_usd_micros::text, timezone
         FROM org_budgets
        WHERE org_id = $1 AND provider = $2`,
      [params.orgId, params.provider],
    );

    let orgBudgetMicros: bigint;
    let orgTimezone: string;
    if (orgBudgetRes.rows[0]) {
      orgBudgetMicros = BigInt(orgBudgetRes.rows[0].monthly_budget_usd_micros);
      orgTimezone = orgBudgetRes.rows[0].timezone;
    } else {
      const defaultOrgSlug = params.defaultBudgetOrg ?? null;
      let isDefaultOrg = false;
      let defaultOrgTimezone = INSTANCE_BUDGET_TIMEZONE;
      if (defaultOrgSlug !== null && defaultOrgSlug !== "") {
        const orgRes = await client.query<{ slug: string; timezone: string }>(
          `SELECT slug, timezone FROM orgs WHERE id = $1 AND archived_at IS NULL`,
          [params.orgId],
        );
        isDefaultOrg = orgRes.rows[0]?.slug === defaultOrgSlug;
        if (orgRes.rows[0]?.timezone) {
          defaultOrgTimezone = orgRes.rows[0].timezone;
        }
      }
      if (!isDefaultOrg) {
        await writeAudit(client, {
          action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
          orgId: params.orgId,
          metadata: {
            reason: "org_budget_not_configured",
            provider: params.provider,
            reserveUsdMicros: params.reserveUsdMicros,
            purpose: params.purpose,
          },
        });
        await client.query("COMMIT");
        return { budgetExceeded: true, usageId: null, reason: "org_budget_not_configured" };
      }
      orgBudgetMicros = instanceBudgetMicros;
      orgTimezone = defaultOrgTimezone;
    }

    // 2. Resolve account budget (only when providerAccountId is provided).
    let accountBudgetMicros: bigint | null = null;
    if (providerAccountId !== null) {
      const acctRes = await client.query<{
        provider: string;
        monthly_budget_usd: string | null;
        archived_at: Date | null;
      }>(
        `SELECT provider, monthly_budget_usd::text, archived_at
           FROM provider_accounts
          WHERE id = $1 AND org_id = $2`,
        [providerAccountId, params.orgId],
      );
      const acct = acctRes.rows[0];
      if (!acct || acct.provider !== params.provider || acct.archived_at !== null) {
        await writeAudit(client, {
          action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
          orgId: params.orgId,
          metadata: {
            reason: "provider_account_unavailable",
            provider: params.provider,
            providerAccountId,
            reserveUsdMicros: params.reserveUsdMicros,
            purpose: params.purpose,
          },
        });
        await client.query("COMMIT");
        return { budgetExceeded: true, usageId: null, reason: "provider_account_unavailable" };
      }
      if (acct.monthly_budget_usd !== null) {
        accountBudgetMicros = parseUsdDecimalToMicros(acct.monthly_budget_usd);
      }
    }

    // 3. Check all applicable tiers inside the same transaction.
    const orgSpent = await sumUsageInMonth(
      client,
      "org_id = $1 AND provider = $2",
      [params.orgId, params.provider],
      refTsIso,
      orgTimezone,
    );
    if (orgSpent + reserveBigInt > orgBudgetMicros) {
      await writeAudit(client, {
        action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
        orgId: params.orgId,
        metadata: {
          reason: "org_budget_exceeded",
          provider: params.provider,
          ...(providerAccountId ? { providerAccountId } : {}),
          spentUsdMicros: Number(orgSpent),
          reserveUsdMicros: params.reserveUsdMicros,
          budgetUsdMicros: Number(orgBudgetMicros),
          purpose: params.purpose,
        },
      });
      await client.query("COMMIT");
      return { budgetExceeded: true, usageId: null, reason: "org_budget_exceeded" };
    }

    if (providerAccountId !== null && accountBudgetMicros !== null) {
      const accountSpent = await sumUsageInMonth(
        client,
        "provider_account_id = $1 AND org_id = $2",
        [providerAccountId, params.orgId],
        refTsIso,
        orgTimezone,
      );
      if (accountSpent + reserveBigInt > accountBudgetMicros) {
        await writeAudit(client, {
          action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
          orgId: params.orgId,
          metadata: {
            reason: "account_budget_exceeded",
            provider: params.provider,
            providerAccountId,
            spentUsdMicros: Number(accountSpent),
            reserveUsdMicros: params.reserveUsdMicros,
            budgetUsdMicros: Number(accountBudgetMicros),
            purpose: params.purpose,
          },
        });
        await client.query("COMMIT");
        return { budgetExceeded: true, usageId: null, reason: "account_budget_exceeded" };
      }
    }

    // Instance-wide cap aggregates across all orgs; intentionally fixed to INSTANCE_BUDGET_TIMEZONE (Asia/Ho_Chi_Minh).
    const instanceSpent = await sumUsageInMonth(
      client,
      "provider = $1",
      [params.provider],
      refTsIso,
      INSTANCE_BUDGET_TIMEZONE,
    );
    if (instanceSpent + reserveBigInt > instanceBudgetMicros) {
      await writeAudit(client, {
        action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
        orgId: params.orgId,
        metadata: {
          reason: "instance_budget_exceeded",
          provider: params.provider,
          ...(providerAccountId ? { providerAccountId } : {}),
          spentUsdMicros: Number(instanceSpent),
          reserveUsdMicros: params.reserveUsdMicros,
          budgetUsdMicros: Number(instanceBudgetMicros),
          purpose: params.purpose,
        },
      });
      await client.query("COMMIT");
      return { budgetExceeded: true, usageId: null, reason: "instance_budget_exceeded" };
    }

    if (purposeCap !== null) {
      const purposeBudgetMicros = BigInt(Math.round(purposeCap.capUsd * 1_000_000));
      // Purpose-wide cap aggregates across all orgs for (provider, purpose); uses INSTANCE_BUDGET_TIMEZONE.
      const purposeSpent = await sumUsageInMonth(
        client,
        "provider = $1 AND purpose = $2",
        [params.provider, params.purpose],
        refTsIso,
        INSTANCE_BUDGET_TIMEZONE,
      );
      if (purposeSpent + reserveBigInt > purposeBudgetMicros) {
        await writeAudit(client, {
          action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
          orgId: params.orgId,
          metadata: {
            reason: "purpose_budget_exceeded",
            provider: params.provider,
            ...(providerAccountId ? { providerAccountId } : {}),
            spentUsdMicros: Number(purposeSpent),
            reserveUsdMicros: params.reserveUsdMicros,
            budgetUsdMicros: Number(purposeBudgetMicros),
            purpose: params.purpose,
          },
        });
        await client.query("COMMIT");
        return { budgetExceeded: true, usageId: null, reason: "purpose_budget_exceeded" };
      }
    }

    const runCap = params.runCap ?? null;
    if (runCap !== null) {
      const runRes = await client.query<{ spent: string }>(
        `SELECT COALESCE(SUM(
           CASE
             WHEN status = 'completed' THEN cost_usd_micros
             WHEN status = 'reserved' THEN reserved_usd_micros
             WHEN status = 'failed' THEN COALESCE(cost_usd_micros, 0)
             ELSE 0
           END
         ), 0)::text AS spent
           FROM provider_usage
          WHERE org_id = $1 AND run_id = $2`,
        [params.orgId, runCap.runId],
      );
      const runSpent = BigInt(runRes.rows[0]?.spent ?? "0");
      if (runSpent + reserveBigInt > BigInt(runCap.capUsdMicros)) {
        await writeAudit(client, {
          action: params.auditActionOnExceeded ?? "manager.budget_exceeded",
          orgId: params.orgId,
          targetType: "agent_run",
          targetId: runCap.runId,
          metadata: {
            reason: "run_budget_exceeded",
            provider: params.provider,
            spentUsdMicros: Number(runSpent),
            reserveUsdMicros: params.reserveUsdMicros,
            budgetUsdMicros: runCap.capUsdMicros,
            purpose: params.purpose,
          },
        });
        await client.query("COMMIT");
        return { budgetExceeded: true, usageId: null, reason: "run_budget_exceeded" };
      }
    }

    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO provider_usage (
         org_id, provider, provider_account_id, model, purpose, status, reserved_usd_micros, idempotency_key, created_at, run_id
       ) VALUES (
         $1, $2, $3, $4, $5, 'reserved', $6, $7, COALESCE($8::timestamptz, now()), $9
       ) RETURNING id`,
      [
        params.orgId,
        params.provider,
        providerAccountId,
        params.model,
        params.purpose,
        params.reserveUsdMicros,
        idempotencyKey,
        refTsIso,
        runCap?.runId ?? null,
      ],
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
            model = $3,
            cost_usd_micros = $4,
            input_tokens = $5,
            output_tokens = $6,
            cache_read_tokens = $7,
            cache_write_tokens = $8,
            request_id = $9,
            finished_at = now()
      WHERE id = $1 AND org_id = $2`,
    [
      params.usageId,
      params.orgId,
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
            model = COALESCE($3, model),
            cost_usd_micros = $4,
            input_tokens = $5,
            output_tokens = $6,
            cache_read_tokens = $7,
            cache_write_tokens = $8,
            request_id = $9,
            finished_at = now()
      WHERE id = $1 AND org_id = $2`,
    [
      params.usageId,
      params.orgId,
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
