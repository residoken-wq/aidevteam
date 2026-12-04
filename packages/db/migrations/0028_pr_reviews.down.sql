-- 0028_pr_reviews (down) — P5-06
DROP TABLE IF EXISTS pr_reviews;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_usage WHERE purpose = 'pr_review') THEN
    RAISE EXCEPTION 'Cannot revert 0028_pr_reviews: provider_usage contains pr_review records'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch'));
