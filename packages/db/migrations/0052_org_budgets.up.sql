-- 0052_org_budgets (up) — MO-05: Per-org & per-account provider budgets and unique provider_accounts.secret_ref

DO $$
DECLARE
  dup_count integer;
BEGIN
  SELECT count(*) INTO dup_count
    FROM (
      SELECT secret_ref
        FROM provider_accounts
       WHERE secret_ref IS NOT NULL
       GROUP BY secret_ref
      HAVING count(*) > 1
    ) d;
  IF dup_count > 0 THEN
    RAISE EXCEPTION 'Cannot create unique index on provider_accounts.secret_ref: found % duplicate secret_ref value(s). Resolve duplicates before migrating.', dup_count
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS provider_accounts_secret_ref_unique_idx
  ON provider_accounts (secret_ref)
  WHERE secret_ref IS NOT NULL;

CREATE TABLE org_budgets (
  org_id                    uuid NOT NULL REFERENCES orgs (id),
  provider                  text NOT NULL CHECK (provider IN ('anthropic', 'openai', 'google', 'github', 'other')),
  monthly_budget_usd_micros bigint NOT NULL CHECK (monthly_budget_usd_micros >= 0),
  timezone                  text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  updated_at                timestamptz NOT NULL DEFAULT now(),
  updated_by_github_user_id bigint CHECK (updated_by_github_user_id IS NULL OR updated_by_github_user_id > 0),
  PRIMARY KEY (org_id, provider)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'provider_accounts' AND column_name = 'monthly_budget_usd'
  ) THEN
    ALTER TABLE provider_accounts ADD COLUMN monthly_budget_usd numeric(14, 6);
    ALTER TABLE provider_accounts ADD CONSTRAINT provider_accounts_monthly_budget_usd_check
      CHECK (monthly_budget_usd IS NULL OR monthly_budget_usd >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'provider_usage' AND column_name = 'provider_account_id'
  ) THEN
    ALTER TABLE provider_usage ADD COLUMN provider_account_id uuid;
    ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_provider_account_same_org_fk
      FOREIGN KEY (provider_account_id, org_id) REFERENCES provider_accounts (id, org_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'provider_usage' AND column_name = 'idempotency_key'
  ) THEN
    ALTER TABLE provider_usage ADD COLUMN idempotency_key text;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS provider_usage_org_provider_created_at_idx
  ON provider_usage (org_id, provider, created_at);

CREATE INDEX IF NOT EXISTS provider_usage_provider_account_created_at_idx
  ON provider_usage (provider_account_id, created_at)
  WHERE provider_account_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS provider_usage_org_idempotency_key_idx
  ON provider_usage (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
