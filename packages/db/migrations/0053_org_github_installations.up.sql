-- 0053_org_github_installations (up) — MO-07 (ADR-011): per-org GitHub App installations and org-scoped webhook deliveries
CREATE TABLE org_github_installations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  installation_id            bigint NOT NULL UNIQUE CHECK (installation_id > 0),
  account_login              text NOT NULL,
  account_id                 bigint NULL,
  created_by_github_user_id  bigint NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  revoked_at                 timestamptz NULL
);

CREATE INDEX org_github_installations_org_idx
  ON org_github_installations (org_id, created_at DESC);

ALTER TABLE github_repositories
  ADD COLUMN IF NOT EXISTS installation_id bigint;

CREATE INDEX IF NOT EXISTS github_repositories_installation_idx
  ON github_repositories (installation_id);

ALTER TABLE github_webhook_deliveries
  ADD COLUMN org_id uuid NULL REFERENCES orgs (id);

CREATE INDEX github_webhook_deliveries_org_received_idx
  ON github_webhook_deliveries (org_id, received_at DESC);
