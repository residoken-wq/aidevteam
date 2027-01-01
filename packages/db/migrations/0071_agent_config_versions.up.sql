-- 0071_agent_config_versions (up) — P2-05B: Append-only agent configuration version history
-- and run-level version attribution captured at claim time.

CREATE TABLE agent_config_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs (id),
  agent_id            uuid NOT NULL,
  version             integer NOT NULL CHECK (version >= 1),
  name                text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  title               text CHECK (char_length(title) <= 120),
  model               text CHECK (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$'),
  provider_account_id uuid,
  description         text CHECK (char_length(description) <= 2000),
  capabilities        text[] NOT NULL DEFAULT '{}',
  max_active_tasks    integer NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_config_versions_agent_version_unique UNIQUE (agent_id, version),
  CONSTRAINT agent_config_versions_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT agent_config_versions_agent_same_org_fk
    FOREIGN KEY (agent_id, org_id) REFERENCES agents (id, org_id),
  CONSTRAINT agent_config_versions_provider_same_org_fk
    FOREIGN KEY (provider_account_id, org_id) REFERENCES provider_accounts (id, org_id),
  CONSTRAINT agent_config_versions_capabilities_len_check CHECK (cardinality(capabilities) <= 20),
  CONSTRAINT agent_config_versions_max_active_tasks_range CHECK (max_active_tasks BETWEEN 1 AND 50)
);

CREATE INDEX agent_config_versions_org_agent_version_idx
  ON agent_config_versions (org_id, agent_id, version DESC);

CREATE TRIGGER agent_config_versions_no_update_delete
  BEFORE UPDATE OR DELETE ON agent_config_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER agent_config_versions_no_truncate
  BEFORE TRUNCATE ON agent_config_versions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Backfill existing agents as version 1. created_at is the migration time, not the agent's: earlier edits were
-- never recorded, so this is only known to be the configuration as of now.
INSERT INTO agent_config_versions (
  org_id, agent_id, version, name, title, model, provider_account_id,
  description, capabilities, max_active_tasks
)
SELECT
  org_id, id, 1, name, title, model, provider_account_id,
  description, capabilities, max_active_tasks
FROM agents;

-- Record a new immutable version on agent INSERT and on UPDATE when any config column actually changes.
-- Non-config fields (enabled, archived_at, reports_to_agent_id, updated_at) do not create a version.
-- PostgreSQL's row lock on `agents` serializes concurrent updates to the same agent so version increments monotonically.
CREATE FUNCTION agents_record_config_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  next_version integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NOT (
         NEW.name                IS DISTINCT FROM OLD.name
      OR NEW.title               IS DISTINCT FROM OLD.title
      OR NEW.model               IS DISTINCT FROM OLD.model
      OR NEW.provider_account_id IS DISTINCT FROM OLD.provider_account_id
      OR NEW.description         IS DISTINCT FROM OLD.description
      OR NEW.capabilities        IS DISTINCT FROM OLD.capabilities
      OR NEW.max_active_tasks    IS DISTINCT FROM OLD.max_active_tasks
    ) THEN
      RETURN NULL;
    END IF;
  END IF;

  SELECT COALESCE(MAX(version), 0) + 1
    INTO next_version
    FROM agent_config_versions
   WHERE agent_id = NEW.id;

  INSERT INTO agent_config_versions (
    org_id, agent_id, version, name, title, model, provider_account_id,
    description, capabilities, max_active_tasks
  ) VALUES (
    NEW.org_id, NEW.id, next_version, NEW.name, NEW.title, NEW.model, NEW.provider_account_id,
    NEW.description, NEW.capabilities, NEW.max_active_tasks
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER agents_record_config_version_trg
  AFTER INSERT OR UPDATE ON agents
  FOR EACH ROW EXECUTE FUNCTION agents_record_config_version();

-- Nullable FK on agent_runs; pre-existing runs remain NULL (never guessed).
ALTER TABLE agent_runs
  ADD COLUMN agent_config_version_id uuid,
  ADD CONSTRAINT agent_runs_agent_config_version_same_org_fk
    FOREIGN KEY (agent_config_version_id, org_id) REFERENCES agent_config_versions (id, org_id);

CREATE INDEX agent_runs_agent_config_version_idx
  ON agent_runs (agent_config_version_id)
  WHERE agent_config_version_id IS NOT NULL;
