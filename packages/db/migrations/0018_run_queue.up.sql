-- P4-02: durable queue enhancements on agent_runs
-- available_at for scheduling, claim_token for safe concurrency, idempotency_key with format check and partial unique index

ALTER TABLE agent_runs
  ADD COLUMN available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN claim_token uuid,
  ADD COLUMN idempotency_key text;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_idempotency_key_format CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$');

CREATE UNIQUE INDEX agent_runs_org_idempotency_key_idx
  ON agent_runs (org_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP INDEX IF EXISTS agent_runs_status_queued_at_idx;

CREATE INDEX agent_runs_claim_idx
  ON agent_runs (status, available_at, queued_at);
