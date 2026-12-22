-- 0054_provider_secret_ref_nullable (down) — MO-06b:
-- Fail explicitly if any provider_accounts row still has secret_ref IS NULL; never backfill dummy refs.
DO $$
DECLARE
  null_count integer;
BEGIN
  SELECT count(*) INTO null_count
    FROM provider_accounts
   WHERE secret_ref IS NULL;
  IF null_count > 0 THEN
    RAISE EXCEPTION 'Cannot rollback 0054_provider_secret_ref_nullable: found % provider_accounts row(s) with NULL secret_ref. Set or remove those rows before migrating down.', null_count
      USING ERRCODE = 'not_null_violation';
  END IF;
END $$;

ALTER TABLE provider_accounts
  ALTER COLUMN secret_ref SET NOT NULL;
