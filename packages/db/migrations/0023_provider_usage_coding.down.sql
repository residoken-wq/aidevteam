-- 0023_provider_usage_coding (down) — P4-10
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_usage WHERE purpose = 'coding_patch') THEN
    RAISE EXCEPTION 'Cannot revert 0023_provider_usage_coding: provider_usage contains coding_patch records'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review'));
