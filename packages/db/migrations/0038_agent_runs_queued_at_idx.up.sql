-- 0038_agent_runs_queued_at_idx (up) — PERF-01: composite index for dashboard queued_at filtering & ordering
CREATE INDEX agent_runs_org_queued_at_idx
  ON agent_runs (org_id, queued_at DESC, id DESC);
