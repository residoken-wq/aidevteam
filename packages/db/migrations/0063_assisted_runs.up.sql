-- 0063_assisted_runs (up) — MO-16C (ADR-017 §2.1, §6):
-- Support 'assisted' runs executed locally by a human (claude_code | codex | agy)
-- without requiring a worker row, LLM API call, or provider_usage record.

ALTER TABLE agent_runs
  ALTER COLUMN worker_id DROP NOT NULL;

ALTER TABLE agent_runs
  ADD COLUMN execution_mode text NOT NULL DEFAULT 'worker'
    CONSTRAINT agent_runs_execution_mode_values_check CHECK (execution_mode IN ('worker', 'assisted')),
  ADD COLUMN assisted_tool text
    CONSTRAINT agent_runs_assisted_tool_check CHECK (assisted_tool IN ('claude_code', 'codex', 'agy')),
  ADD COLUMN assisted_pr_url text
    CONSTRAINT agent_runs_assisted_pr_url_check CHECK (
      assisted_pr_url IS NULL
      OR assisted_pr_url ~ '^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/pull/[1-9][0-9]*$'
    );

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_execution_mode_check CHECK (
    (execution_mode = 'worker' AND worker_id IS NOT NULL AND assisted_tool IS NULL AND assisted_pr_url IS NULL)
    OR (execution_mode = 'assisted' AND worker_id IS NULL AND assisted_tool IS NOT NULL)
  );
