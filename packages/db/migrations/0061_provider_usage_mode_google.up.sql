-- 0061_provider_usage_mode_google (up) — GEM-2 (ADR-016 §3.2, §3.3).
-- 1. provider_accounts.usage_mode: 'api' = the platform may call the provider API with the account's key;
--    'assisted' = a person runs the tool on their own machine, the platform never calls the provider for it.
--    Column default 'api' keeps anthropic rows (and every anthropic insert path) exactly as today.
--    Existing non-anthropic rows were inventory/licence records only (no adapter could run them), so they
--    are backfilled to 'assisted': they still cannot start an automated run.
-- 2. provider_usage.provider: allow 'google' next to 'anthropic' so Gemini usage is recorded and budgeted.

ALTER TABLE provider_accounts
  ADD COLUMN usage_mode text NOT NULL DEFAULT 'api'
  CONSTRAINT provider_accounts_usage_mode_check CHECK (usage_mode IN ('api', 'assisted'));

UPDATE provider_accounts SET usage_mode = 'assisted' WHERE provider <> 'anthropic';

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_provider_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_provider_check
  CHECK (provider IN ('anthropic', 'google'));
