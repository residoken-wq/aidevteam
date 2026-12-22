DROP INDEX IF EXISTS worker_instances_org_idx;

ALTER TABLE worker_instances
  DROP COLUMN IF EXISTS runner_credential_id,
  DROP COLUMN IF EXISTS org_id;

DROP TABLE IF EXISTS runner_credentials;
