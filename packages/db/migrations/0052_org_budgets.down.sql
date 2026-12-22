-- 0052_org_budgets (down) — MO-05
DROP INDEX IF EXISTS provider_usage_org_idempotency_key_idx;
DROP INDEX IF EXISTS provider_usage_provider_account_created_at_idx;
DROP INDEX IF EXISTS provider_usage_org_provider_created_at_idx;
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_provider_account_same_org_fk;
ALTER TABLE provider_usage DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE provider_usage DROP COLUMN IF EXISTS provider_account_id;
ALTER TABLE provider_accounts DROP CONSTRAINT IF EXISTS provider_accounts_monthly_budget_usd_check;
ALTER TABLE provider_accounts DROP COLUMN IF EXISTS monthly_budget_usd;
DROP TABLE IF EXISTS org_budgets;
DROP INDEX IF EXISTS provider_accounts_secret_ref_unique_idx;
