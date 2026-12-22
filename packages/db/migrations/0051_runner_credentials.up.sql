-- MO-04 (ADR-009 §2.2): per-org runner credentials and org scoping on worker_instances.
CREATE TABLE runner_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs (id),
  label text NOT NULL,
  token_sha256 text NOT NULL UNIQUE,
  max_concurrency integer NOT NULL,
  created_by_github_user_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NULL,
  CONSTRAINT runner_credentials_label_format
    CHECK (char_length(label) >= 1 AND char_length(label) <= 100 AND label ~ '^[A-Za-z0-9._:-]+$'),
  CONSTRAINT runner_credentials_token_sha256_hex
    CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT runner_credentials_max_concurrency_range
    CHECK (max_concurrency BETWEEN 1 AND 2)
);

CREATE INDEX runner_credentials_org_idx ON runner_credentials (org_id, created_at DESC);

ALTER TABLE worker_instances
  ADD COLUMN org_id uuid REFERENCES orgs (id),
  ADD COLUMN runner_credential_id uuid REFERENCES runner_credentials (id);

CREATE INDEX worker_instances_org_idx ON worker_instances (org_id);
