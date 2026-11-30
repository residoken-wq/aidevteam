DROP INDEX IF EXISTS agent_runs_claim_idx;

CREATE INDEX agent_runs_status_queued_at_idx ON agent_runs (status, queued_at);

DROP INDEX IF EXISTS agent_runs_org_idempotency_key_idx;

ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_idempotency_key_format,
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS claim_token,
  DROP COLUMN IF EXISTS available_at;
