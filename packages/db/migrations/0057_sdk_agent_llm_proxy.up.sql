-- 0057_sdk_agent_llm_proxy (up) — SDK-1 (ADR-013 §2.1, §2.2, §4): LLM proxy run tokens, per-org sdk_agent flag and
-- per-run cost cap, provider_usage linked to the run.
--
-- Placement of the org columns: `orgs`, not `org_budgets`. `org_budgets` is keyed by (org, provider) and a missing row
-- means "monthly budget not configured"; the sdk_agent flag and the run cap are one switch per org that the Platform
-- Operator sets when enabling sdk_agent (ADR-013 §4 "Cột theo org"). NULL run cap = proxy refuses (fail closed).

-- 1. Worker type
ALTER TABLE workers DROP CONSTRAINT IF EXISTS workers_type_check;
ALTER TABLE workers ADD CONSTRAINT workers_type_check CHECK (type IN ('mock', 'remote_coding', 'sdk_agent'));

-- 2. Per-org flag and run cost cap
ALTER TABLE orgs
  ADD COLUMN sdk_agent_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN sdk_agent_run_budget_usd_micros bigint NULL;
ALTER TABLE orgs
  ADD CONSTRAINT orgs_sdk_agent_run_budget_check
  CHECK (sdk_agent_run_budget_usd_micros IS NULL OR sdk_agent_run_budget_usd_micros > 0);

-- 3. provider_usage: proxy purpose and the run the usage belongs to (run cost cap sums by run_id)
ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent'));
ALTER TABLE provider_usage ADD COLUMN run_id uuid NULL;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_run_same_org_fk
  FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id);
CREATE INDEX provider_usage_run_idx ON provider_usage (run_id) WHERE run_id IS NOT NULL;

-- 4. Run tokens (only the SHA-256 is stored; the plaintext is returned once in the claim response)
ALTER TABLE worker_instances
  ADD CONSTRAINT worker_instances_id_org_unique UNIQUE (id, org_id);

CREATE TABLE run_llm_tokens (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id              uuid NOT NULL,
  org_id              uuid NOT NULL REFERENCES orgs (id),
  worker_instance_id  uuid NOT NULL,
  token_sha256        text NOT NULL UNIQUE,
  expires_at          timestamptz NOT NULL,
  revoked_at          timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT run_llm_tokens_token_sha256_hex CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT run_llm_tokens_run_same_org_fk
    FOREIGN KEY (run_id, org_id) REFERENCES agent_runs (id, org_id),
  CONSTRAINT run_llm_tokens_instance_same_org_fk
    FOREIGN KEY (worker_instance_id, org_id) REFERENCES worker_instances (id, org_id)
);

-- At most one live token per run.
CREATE UNIQUE INDEX run_llm_tokens_one_active_per_run ON run_llm_tokens (run_id) WHERE revoked_at IS NULL;

-- 5. Revoke the run token as soon as the run leaves RUNNING or loses its lease/claim (finish, cancel, reaper,
--    bootstrap recovery). Doing it in the database covers every code path that updates agent_runs.
CREATE FUNCTION run_llm_tokens_revoke_on_run_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'RUNNING' AND (
       NEW.status IS DISTINCT FROM OLD.status
       OR NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
       OR NEW.claim_token IS DISTINCT FROM OLD.claim_token
     ) THEN
    UPDATE run_llm_tokens SET revoked_at = now()
     WHERE run_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER agent_runs_revoke_llm_tokens
  AFTER UPDATE OF status, lease_owner, claim_token ON agent_runs
  FOR EACH ROW EXECUTE FUNCTION run_llm_tokens_revoke_on_run_change();
