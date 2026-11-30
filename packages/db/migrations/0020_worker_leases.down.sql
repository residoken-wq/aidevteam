-- 0020_worker_leases (down) — P4-04: rollback worker instances, leases and concurrency limits

DROP INDEX IF EXISTS agent_runs_status_lease_expires_at_idx;

ALTER TABLE agent_runs
  DROP COLUMN IF EXISTS lease_expires_at,
  DROP COLUMN IF EXISTS lease_owner;

DROP TABLE IF EXISTS worker_instances;
