-- P10-03B (D-2026-12-21-04): Each task may have at most 1 QUEUED or RUNNING agent_run.
-- Fail closed if existing data violates the invariant; do not auto-cancel or modify rows.
DO $$
DECLARE
  v_dup_tasks integer;
BEGIN
  SELECT COUNT(*) INTO v_dup_tasks
  FROM (
    SELECT task_id
    FROM agent_runs
    WHERE status IN ('QUEUED', 'RUNNING')
    GROUP BY task_id
    HAVING COUNT(*) > 1
  ) dup;

  IF v_dup_tasks > 0 THEN
    RAISE EXCEPTION 'Cannot create agent_runs_one_active_per_task_uniq: % task(s) have more than 1 QUEUED/RUNNING run', v_dup_tasks;
  END IF;
END $$;

CREATE UNIQUE INDEX agent_runs_one_active_per_task_uniq
  ON agent_runs (task_id)
  WHERE status IN ('QUEUED', 'RUNNING');
