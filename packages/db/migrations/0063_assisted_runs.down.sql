-- 0063_assisted_runs (down) — MO-16C:
-- Fail explicitly if assisted runs (worker_id IS NULL) exist before restoring NOT NULL on worker_id.
DO $$
DECLARE
  assisted_count integer;
BEGIN
  SELECT count(*) INTO assisted_count
    FROM agent_runs
   WHERE worker_id IS NULL OR execution_mode = 'assisted';
  IF assisted_count > 0 THEN
    RAISE EXCEPTION 'Cannot rollback 0063_assisted_runs: found % assisted agent_runs row(s). Remove them before migrating down.', assisted_count
      USING ERRCODE = 'not_null_violation';
  END IF;
END $$;

ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_execution_mode_check;
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_assisted_pr_url_check;
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_assisted_tool_check;
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_execution_mode_values_check;

ALTER TABLE agent_runs
  DROP COLUMN IF EXISTS assisted_pr_url,
  DROP COLUMN IF EXISTS assisted_tool,
  DROP COLUMN IF EXISTS execution_mode;

ALTER TABLE agent_runs
  ALTER COLUMN worker_id SET NOT NULL;
