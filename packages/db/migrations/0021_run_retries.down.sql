-- 0021_run_retries (down) — P4-08: rollback run retries
ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_dead_letter_pair_check,
  DROP CONSTRAINT IF EXISTS agent_runs_dead_letter_reason_check,
  DROP CONSTRAINT IF EXISTS agent_runs_retry_count_range,
  DROP CONSTRAINT IF EXISTS agent_runs_retry_of_unique,
  DROP CONSTRAINT IF EXISTS agent_runs_retry_of_same_org_fk;

ALTER TABLE agent_runs
  DROP COLUMN IF EXISTS dead_letter_reason,
  DROP COLUMN IF EXISTS dead_lettered_at,
  DROP COLUMN IF EXISTS retry_count,
  DROP COLUMN IF EXISTS retry_of;
