-- 0070_support_answer_usage_purpose (up) — P8-03B: add 'support_answer' to provider_usage.purpose

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent', 'docs_draft', 'support_answer'));
