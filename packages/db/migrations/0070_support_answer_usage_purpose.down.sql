-- 0070_support_answer_usage_purpose (down) — P8-03B

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_usage WHERE purpose = 'support_answer') THEN
    RAISE EXCEPTION 'cannot revert 0070_support_answer_usage_purpose: provider_usage contains support_answer records';
  END IF;
END;
$$;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent', 'docs_draft'));
