-- 0057_sdk_agent_llm_proxy (down) — SDK-1
--
-- Fails closed while sdk_agent workers or sdk_agent usage rows exist: turning them into another type or purpose would
-- let another runner claim them or misreport spend. Removing them is a human decision.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM workers WHERE type = 'sdk_agent') THEN
    RAISE EXCEPTION 'cannot revert 0057: workers of type sdk_agent exist';
  END IF;
  IF EXISTS (SELECT 1 FROM provider_usage WHERE purpose = 'sdk_agent' OR run_id IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot revert 0057: provider_usage rows from the LLM proxy exist';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS agent_runs_revoke_llm_tokens ON agent_runs;
DROP FUNCTION IF EXISTS run_llm_tokens_revoke_on_run_change();
DROP TABLE IF EXISTS run_llm_tokens;
ALTER TABLE worker_instances DROP CONSTRAINT IF EXISTS worker_instances_id_org_unique;

DROP INDEX IF EXISTS provider_usage_run_idx;
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_run_same_org_fk;
ALTER TABLE provider_usage DROP COLUMN IF EXISTS run_id;
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review'));

ALTER TABLE orgs DROP CONSTRAINT IF EXISTS orgs_sdk_agent_run_budget_check;
ALTER TABLE orgs DROP COLUMN IF EXISTS sdk_agent_run_budget_usd_micros;
ALTER TABLE orgs DROP COLUMN IF EXISTS sdk_agent_enabled;

ALTER TABLE workers DROP CONSTRAINT IF EXISTS workers_type_check;
ALTER TABLE workers ADD CONSTRAINT workers_type_check CHECK (type IN ('mock', 'remote_coding'));
