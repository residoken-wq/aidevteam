-- 0067_deployment_records (up) — DEPLOY-REC-1: append-only record that a gated release passed its health check and smoke.
-- A row says "deployed once". "Currently live" is only ever the newest row of a project (highest seq):
-- a later deployment or a 'withdrawn' row (manual rollback, release outside the gate) supersedes everything before it.

ALTER TABLE release_approvals
  ADD CONSTRAINT release_approvals_id_project_org_unique UNIQUE (id, project_id, org_id);

-- Used to find the gate pass behind a record, and gate passes newer than it.
CREATE INDEX audit_events_deploy_gate_idx
  ON audit_events (target_id, id) WHERE action = 'release.deploy_gate_checked';

CREATE TABLE deployment_records (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                     bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id                  uuid NOT NULL REFERENCES orgs (id),
  project_id              uuid NOT NULL,
  kind                    text NOT NULL CHECK (kind IN ('deployed', 'withdrawn')),
  release_manifest_digest text,
  target_sha              text CHECK (target_sha ~ '^[0-9a-f]{40}$'),
  api_image               text CHECK (api_image ~ '^[a-z0-9./-]+@sha256:[0-9a-f]{64}$'),
  web_image               text CHECK (web_image ~ '^[a-z0-9./-]+@sha256:[0-9a-f]{64}$'),
  pipeline_run_id         text CHECK (char_length(pipeline_run_id) BETWEEN 1 AND 64),
  approval_receipt_id     uuid,
  -- audit_events.id of the passed gate check, verified by the command. Unique: one gate pass, at most one record.
  -- No foreign key: it would put a dependency on the audit log and change how TRUNCATE on it is refused.
  gate_check_id           bigint UNIQUE CHECK (gate_check_id > 0),
  -- Only successful deployments are recorded, so these have no failure value.
  health_outcome          text CHECK (health_outcome = 'passed'),
  smoke_outcome           text CHECK (smoke_outcome = 'passed'),
  public_smoke_outcome    text CHECK (public_smoke_outcome IN ('passed', 'skipped', 'not_configured')),
  -- Database clock when the record was written, just after the checks (later if the recording was retried).
  deployed_at             timestamptz,
  withdrawn_reason        text CHECK (withdrawn_reason IN ('rollback', 'manual_release', 'other')),
  actor_github_user_id    bigint CHECK (actor_github_user_id > 0),
  recorded_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deployment_records_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT deployment_records_release_manifest_fk
    FOREIGN KEY (project_id, release_manifest_digest) REFERENCES release_manifests (project_id, digest),
  CONSTRAINT deployment_records_receipt_same_project_fk
    FOREIGN KEY (approval_receipt_id, project_id, org_id) REFERENCES release_approvals (id, project_id, org_id),
  CONSTRAINT deployment_records_kind_fields_check CHECK (
    CASE kind
      WHEN 'deployed' THEN
        num_nulls(release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id, approval_receipt_id,
                  gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at) = 0
        AND withdrawn_reason IS NULL
      ELSE
        num_nonnulls(release_manifest_digest, target_sha, api_image, web_image, pipeline_run_id, approval_receipt_id,
                     gate_check_id, health_outcome, smoke_outcome, public_smoke_outcome, deployed_at) = 0
        AND withdrawn_reason IS NOT NULL AND actor_github_user_id IS NOT NULL
    END
  )
);

CREATE INDEX deployment_records_org_project_seq_idx ON deployment_records (org_id, project_id, seq DESC);

CREATE TRIGGER deployment_records_no_update_delete BEFORE UPDATE OR DELETE ON deployment_records
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER deployment_records_no_truncate BEFORE TRUNCATE ON deployment_records
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
