-- 0023_provider_usage_coding (up) — P4-10: expand provider_usage.purpose check to include coding_patch
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch'));
