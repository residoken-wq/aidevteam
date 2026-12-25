-- 0061_provider_usage_mode_google (down) — GEM-2.
-- Fails closed while google usage rows exist: provider_usage is append-only, so they cannot be removed and
-- the narrower CHECK could not be restored without losing budget history.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_usage WHERE provider <> 'anthropic') THEN
    RAISE EXCEPTION 'cannot revert 0061_provider_usage_mode_google: provider_usage rows for a provider other than anthropic exist';
  END IF;
END;
$$;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_provider_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_provider_check CHECK (provider = 'anthropic');

ALTER TABLE provider_accounts DROP CONSTRAINT IF EXISTS provider_accounts_usage_mode_check;
ALTER TABLE provider_accounts DROP COLUMN IF EXISTS usage_mode;
