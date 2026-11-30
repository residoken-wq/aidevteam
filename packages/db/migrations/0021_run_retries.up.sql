-- 0021_run_retries (up) — P4-08: retry/backoff, dead letter, circuit breaker
ALTER TABLE agent_runs
  ADD COLUMN retry_of uuid,
  ADD COLUMN retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN dead_lettered_at timestamptz,
  ADD COLUMN dead_letter_reason text;

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_retry_of_same_org_fk
    FOREIGN KEY (retry_of, org_id) REFERENCES agent_runs (id, org_id);

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_retry_of_unique
    UNIQUE (retry_of);

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_retry_count_range
    CHECK (retry_count BETWEEN 0 AND 3);

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_dead_letter_reason_check
    CHECK (dead_letter_reason IN ('max_retries', 'circuit_open'));

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_dead_letter_pair_check
    CHECK ((dead_lettered_at IS NULL) = (dead_letter_reason IS NULL));
