-- 0032_release_approval_receipts (up) — P6-05: Verified release approval receipts and verification queue

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM release_approvals) THEN
    RAISE EXCEPTION 'release_approvals must be empty before applying 0032_release_approval_receipts';
  END IF;
END
$$;

ALTER TABLE release_manifests
  ADD CONSTRAINT release_manifests_id_project_org_unique UNIQUE (id, project_id, org_id);

ALTER TABLE release_approvals
  ADD COLUMN project_id uuid NOT NULL,
  ADD COLUMN manifest_id uuid NOT NULL,
  ADD COLUMN source_comment_id bigint NOT NULL CHECK (source_comment_id > 0),
  ADD COLUMN source_repo_id bigint NOT NULL CHECK (source_repo_id > 0),
  ADD CONSTRAINT release_approvals_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  ADD CONSTRAINT release_approvals_manifest_same_project_fk
    FOREIGN KEY (manifest_id, project_id, org_id) REFERENCES release_manifests (id, project_id, org_id),
  ADD CONSTRAINT release_approvals_source_comment_id_unique
    UNIQUE (source_comment_id);

CREATE INDEX release_approvals_org_project_decided_idx
  ON release_approvals (org_id, project_id, decided_at DESC);

CREATE TABLE release_approval_verifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid REFERENCES orgs (id),
  repo_id     bigint NOT NULL CHECK (repo_id > 0),
  comment_id  bigint NOT NULL UNIQUE CHECK (comment_id > 0),
  state       text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'recorded', 'rejected', 'failed')),
  reason      text CHECK (reason IS NULL OR char_length(reason) <= 64),
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_until timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX release_approval_verifications_state_created_idx
  ON release_approval_verifications (state, created_at ASC, id ASC);
