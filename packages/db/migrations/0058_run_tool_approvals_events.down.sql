-- 0058_run_tool_approvals_events (down) — SDK-2a
--
-- Fails closed while approval decisions or run events exist: they are the record of human decisions and of what an
-- agent did. Removing them is a human decision (export first), not a side effect of a rollback.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM run_tool_approvals) THEN
    RAISE EXCEPTION 'cannot revert 0058: run_tool_approvals rows exist';
  END IF;
  IF EXISTS (SELECT 1 FROM run_events) THEN
    RAISE EXCEPTION 'cannot revert 0058: run_events rows exist';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS agent_runs_expire_tool_approvals ON agent_runs;
DROP FUNCTION IF EXISTS run_tool_approvals_expire_on_run_change();

DROP TRIGGER IF EXISTS run_events_no_truncate ON run_events;
DROP TRIGGER IF EXISTS run_events_no_update_delete ON run_events;
DROP TABLE IF EXISTS run_events;
DROP FUNCTION IF EXISTS run_events_enforce_append_only();

DROP TABLE IF EXISTS run_tool_approvals;

ALTER TABLE agent_runs DROP COLUMN IF EXISTS awaiting_approval_since;
