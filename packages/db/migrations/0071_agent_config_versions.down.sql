-- 0071_agent_config_versions (down) — P2-05B.
-- Refuses rollback if any agent has version > 1 or any run references a config version.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_config_versions WHERE version > 1) THEN
    RAISE EXCEPTION 'cannot roll back 0071_agent_config_versions: agent_config_versions contains version > 1';
  END IF;
  IF EXISTS (SELECT 1 FROM agent_runs WHERE agent_config_version_id IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot roll back 0071_agent_config_versions: agent_runs contains rows linked to agent_config_versions';
  END IF;
END $$;

DROP INDEX IF EXISTS agent_runs_agent_config_version_idx;

ALTER TABLE agent_runs
  DROP CONSTRAINT IF EXISTS agent_runs_agent_config_version_same_org_fk,
  DROP COLUMN IF EXISTS agent_config_version_id;

DROP TRIGGER IF EXISTS agents_record_config_version_trg ON agents;
DROP FUNCTION IF EXISTS agents_record_config_version();

DROP TRIGGER IF EXISTS agent_config_versions_no_truncate ON agent_config_versions;
DROP TRIGGER IF EXISTS agent_config_versions_no_update_delete ON agent_config_versions;
DROP TABLE IF EXISTS agent_config_versions;
