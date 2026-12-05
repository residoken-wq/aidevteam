-- 0031_release_manifests (up) — P6-02: Immutable release manifests with deterministic digest

CREATE TABLE release_manifests (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  project_id                 uuid NOT NULL,
  digest                     text NOT NULL CHECK (digest ~ '^sha256:[0-9a-f]{64}$'),
  target_sha                 text NOT NULL CHECK (target_sha ~ '^[0-9a-f]{40}$'),
  release_version            text NOT NULL CHECK (release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  kind                       text NOT NULL CHECK (kind IN ('release_train', 'emergency_hotfix')),
  canonical_json             text NOT NULL CHECK (octet_length(canonical_json) BETWEEN 1 AND 262144),
  created_by_github_user_id  bigint NOT NULL CHECK (created_by_github_user_id > 0),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT release_manifests_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT release_manifests_project_digest_unique
    UNIQUE (project_id, digest)
);

CREATE INDEX release_manifests_org_project_created_idx
  ON release_manifests (org_id, project_id, created_at DESC, id DESC);

CREATE TRIGGER release_manifests_no_update_delete
  BEFORE UPDATE OR DELETE ON release_manifests
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER release_manifests_no_truncate
  BEFORE TRUNCATE ON release_manifests
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
