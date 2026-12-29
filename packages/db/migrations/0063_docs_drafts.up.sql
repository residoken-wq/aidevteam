-- 0063_docs_drafts (up) — P9-01B: Release docs drafts table and provider_usage purpose 'docs_draft'

ALTER TABLE provider_usage DROP CONSTRAINT IF EXISTS provider_usage_purpose_check;
ALTER TABLE provider_usage ADD CONSTRAINT provider_usage_purpose_check
  CHECK (purpose IN ('manager_plan', 'manager_review', 'coding_patch', 'pr_review', 'sdk_agent', 'docs_draft'));

ALTER TABLE provider_usage
  ADD CONSTRAINT provider_usage_id_org_unique UNIQUE (id, org_id);

CREATE TABLE docs_drafts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES orgs (id),
  project_id        uuid NOT NULL,
  release_version   text NOT NULL CHECK (release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  target_sha        text NOT NULL CHECK (target_sha ~ '^[0-9a-f]{40}$'),
  state             text NOT NULL DEFAULT 'DRAFT' CHECK (state IN ('DRAFT', 'REVIEWED', 'PUBLISHED')),
  content           jsonb NOT NULL CHECK (
                      jsonb_typeof(content) = 'object'
                      AND octet_length(content::text) <= 262144
                    ),
  model             text NOT NULL,
  usage_id          uuid NULL,
  content_truncated boolean NOT NULL DEFAULT false,
  created_by        uuid NOT NULL REFERENCES users (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT docs_drafts_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT docs_drafts_usage_same_org_fk
    FOREIGN KEY (usage_id, org_id) REFERENCES provider_usage (id, org_id)
);

CREATE INDEX docs_drafts_org_project_created_idx
  ON docs_drafts (org_id, project_id, created_at DESC, id DESC);
