-- 0041_support_tickets (up) — P8-04A: Support tickets with consent-gated redacted evidence

CREATE TABLE support_tickets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  project_id                 uuid NOT NULL,
  product_id                 uuid NOT NULL,
  product_env_id             uuid NOT NULL,
  conversation_id            uuid NOT NULL,
  tenant_hash                text NOT NULL CHECK (tenant_hash ~ '^(?:sha256:)?[0-9a-f]{64}$'),
  end_user_ref               text NOT NULL CHECK (end_user_ref ~ '^[A-Za-z0-9._:-]{1,128}$'),
  release_version            text CHECK (release_version IS NULL OR char_length(release_version) <= 128),
  release_version_unverified boolean NOT NULL DEFAULT true,
  kind                       text NOT NULL CHECK (kind IN ('bug', 'question', 'feature')),
  title                      text NOT NULL CHECK (char_length(btrim(title)) >= 1 AND char_length(title) <= 200),
  description                text NOT NULL CHECK (char_length(btrim(description)) >= 1 AND char_length(description) <= 8000),
  evidence                   jsonb,
  evidence_consent           boolean NOT NULL DEFAULT false,
  consent_at                 timestamptz,
  status                     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'closed')),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_tickets_product_same_org_fk
    FOREIGN KEY (product_id, org_id, project_id) REFERENCES support_products (id, org_id, project_id),
  CONSTRAINT support_tickets_env_same_org_fk
    FOREIGN KEY (product_env_id, org_id, product_id) REFERENCES support_product_environments (id, org_id, product_id),
  CONSTRAINT support_tickets_conversation_same_org_fk
    FOREIGN KEY (conversation_id, org_id) REFERENCES support_conversations (id, org_id),
  CONSTRAINT support_tickets_evidence_consent_check
    CHECK (evidence IS NULL OR evidence_consent = true),
  CONSTRAINT support_tickets_evidence_size_check
    CHECK (evidence IS NULL OR octet_length(evidence::text) <= 65536)
);

CREATE INDEX support_tickets_org_product_status_created_idx
  ON support_tickets (org_id, product_id, status, created_at DESC);

CREATE INDEX support_tickets_embed_owner_created_idx
  ON support_tickets (org_id, product_env_id, tenant_hash, end_user_ref, created_at DESC);
