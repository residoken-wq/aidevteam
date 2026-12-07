-- 0036_agent_runs_metrics_idx (up) — P7-02: indexes for time-windowed run metrics queries
CREATE INDEX agent_runs_org_active_idx
  ON agent_runs (org_id, status)
  WHERE status IN ('QUEUED', 'RUNNING');

CREATE INDEX agent_runs_org_finished_at_idx
  ON agent_runs (org_id, finished_at DESC)
  WHERE finished_at IS NOT NULL;

CREATE INDEX agent_runs_org_started_at_idx
  ON agent_runs (org_id, started_at DESC)
  WHERE started_at IS NOT NULL;
