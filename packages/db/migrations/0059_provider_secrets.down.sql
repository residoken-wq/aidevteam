-- 0059_provider_secrets (down) — SEC-1
-- Fails closed while encrypted secrets or db: secret_ref pointers exist.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_secrets) THEN
    RAISE EXCEPTION 'cannot revert 0059_provider_secrets: provider_secrets rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM provider_accounts WHERE secret_ref LIKE 'db:%') THEN
    RAISE EXCEPTION 'cannot revert 0059_provider_secrets: provider_accounts rows with db: secret_ref exist';
  END IF;
END;
$$;

ALTER TABLE provider_accounts DROP CONSTRAINT IF EXISTS provider_accounts_secret_ref_check;
ALTER TABLE provider_accounts ADD CONSTRAINT provider_accounts_secret_ref_check CHECK (
  secret_ref ~ '^env:AIDEV_SECRET_[A-Z0-9_]{1,64}$'
  OR (secret_ref ~ '^file:/run/secrets/[a-z0-9][a-z0-9._-]{0,63}$' AND position('..' IN secret_ref) = 0)
);

DROP INDEX IF EXISTS provider_secrets_org_kek_idx;
DROP TABLE IF EXISTS provider_secrets;
