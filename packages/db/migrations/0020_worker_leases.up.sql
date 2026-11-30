-- 0020_worker_leases (up) — P4-04: worker instances, leases and concurrency limits

CREATE TABLE worker_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL CHECK (char_length(label) <= 100 AND label ~ '^[A-Za-z0-9._:-]+$'),
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  max_concurrency integer NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1 AND max_concurrency <= 16)
);

ALTER TABLE agent_runs
  ADD COLUMN lease_owner uuid REFERENCES worker_instances (id),
  ADD COLUMN lease_expires_at timestamptz;

CREATE INDEX agent_runs_status_lease_expires_at_idx
  ON agent_runs (status, lease_expires_at);
