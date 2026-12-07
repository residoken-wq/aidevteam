-- 0039_support_registry (up) — P8-02A: Support gateway product registry, nonces, conversations, and messages

CREATE TABLE support_products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs (id),
  project_id   uuid NOT NULL,
  product_slug text NOT NULL CHECK (product_slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 120),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'archived')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_products_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT support_products_id_org_project_unique UNIQUE (id, org_id, project_id),
  CONSTRAINT support_products_org_slug_unique UNIQUE (org_id, product_slug),
  CONSTRAINT support_products_project_unique UNIQUE (project_id),
  CONSTRAINT support_products_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id)
);

CREATE INDEX support_products_org_created_idx
  ON support_products (org_id, created_at DESC, id);

CREATE TABLE support_product_environments (
  id                               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                           uuid NOT NULL REFERENCES orgs (id),
  product_id                       uuid NOT NULL,
  environment                      text NOT NULL CHECK (environment IN ('staging', 'production')),
  allowed_origins                  text[] NOT NULL CHECK (cardinality(allowed_origins) BETWEEN 1 AND 20),
  publishable_key_id               text NOT NULL CHECK (publishable_key_id ~ '^pk_[a-z0-9][a-z0-9_-]{7,63}$'),
  identity_verification_secret_ref text NOT NULL CHECK (
    identity_verification_secret_ref ~ '^env:AIDEV_SECRET_[A-Z0-9_]{1,64}$'
    OR (
      identity_verification_secret_ref ~ '^file:/run/secrets/[a-z0-9][a-z0-9._-]{0,63}$'
      AND position('..' IN identity_verification_secret_ref) = 0
    )
  ),
  created_at                       timestamptz NOT NULL DEFAULT now(),
  updated_at                       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_product_environments_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT support_product_environments_id_org_product_unique UNIQUE (id, org_id, product_id),
  CONSTRAINT support_product_environments_product_same_org_fk
    FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id),
  CONSTRAINT support_product_environments_product_env_unique UNIQUE (product_id, environment),
  CONSTRAINT support_product_environments_pk_unique UNIQUE (publishable_key_id)
);

CREATE INDEX support_product_environments_org_product_idx
  ON support_product_environments (org_id, product_id);

CREATE TABLE support_product_releases (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                  uuid NOT NULL REFERENCES orgs (id),
  project_id              uuid NOT NULL,
  product_id              uuid NOT NULL,
  product_env_id          uuid NOT NULL,
  release_version         text NOT NULL CHECK (release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'),
  target_sha              text NOT NULL CHECK (target_sha ~ '^[0-9a-f]{40}$'),
  release_manifest_digest text CHECK (release_manifest_digest IS NULL OR release_manifest_digest ~ '^sha256:[0-9a-f]{64}$'),
  deployed_at             timestamptz NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_product_releases_product_same_org_fk
    FOREIGN KEY (product_id, org_id, project_id) REFERENCES support_products (id, org_id, project_id),
  CONSTRAINT support_product_releases_env_same_org_fk
    FOREIGN KEY (product_env_id, org_id, product_id) REFERENCES support_product_environments (id, org_id, product_id),
  CONSTRAINT support_product_releases_env_version_unique UNIQUE (product_env_id, release_version)
);

CREATE INDEX support_product_releases_env_deployed_idx
  ON support_product_releases (org_id, product_env_id, deployed_at DESC, id DESC);

CREATE TABLE support_tenants (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs (id),
  product_id          uuid NOT NULL,
  external_tenant_ref text NOT NULL CHECK (external_tenant_ref ~ '^(?:sha256:)?[0-9a-f]{64}$'),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_tenants_product_same_org_fk
    FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id),
  CONSTRAINT support_tenants_product_ref_unique UNIQUE (product_id, external_tenant_ref)
);

CREATE INDEX support_tenants_org_product_idx
  ON support_tenants (org_id, product_id);

CREATE TABLE support_token_nonces (
  org_id         uuid NOT NULL REFERENCES orgs (id),
  product_env_id uuid NOT NULL,
  nonce          text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{16,128}$'),
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_env_id, nonce),
  CONSTRAINT support_token_nonces_env_same_org_fk
    FOREIGN KEY (product_env_id, org_id) REFERENCES support_product_environments (id, org_id)
);

CREATE INDEX support_token_nonces_expires_idx
  ON support_token_nonces (expires_at);

CREATE TABLE support_conversations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  project_id                 uuid NOT NULL,
  product_env_id             uuid NOT NULL,
  tenant_hash                text CHECK (tenant_hash IS NULL OR tenant_hash ~ '^(?:sha256:)?[0-9a-f]{64}$'),
  subject_ref                text CHECK (subject_ref IS NULL OR subject_ref ~ '^[A-Za-z0-9._:-]{1,128}$'),
  anonymous                  boolean NOT NULL,
  release_version            text CHECK (release_version IS NULL OR char_length(release_version) <= 128),
  release_version_unverified boolean NOT NULL DEFAULT true,
  sdk_version                text NOT NULL CHECK (sdk_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'),
  token_hash                 bytea NOT NULL CHECK (octet_length(token_hash) = 32),
  token_expires_at           timestamptz NOT NULL,
  status                     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_conversations_identity_check CHECK (
    (anonymous = true AND tenant_hash IS NULL AND subject_ref IS NULL)
    OR (anonymous = false AND tenant_hash IS NOT NULL AND subject_ref IS NOT NULL)
  ),
  CONSTRAINT support_conversations_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT support_conversations_token_hash_unique UNIQUE (token_hash),
  CONSTRAINT support_conversations_project_same_org_fk
    FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id),
  CONSTRAINT support_conversations_env_same_org_fk
    FOREIGN KEY (product_env_id, org_id) REFERENCES support_product_environments (id, org_id)
);

CREATE INDEX support_conversations_continuity_idx
  ON support_conversations (org_id, product_env_id, tenant_hash, subject_ref, status, updated_at DESC)
  WHERE anonymous = false;

CREATE TABLE support_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  org_id          uuid NOT NULL REFERENCES orgs (id),
  role            text NOT NULL CHECK (role IN ('end_user', 'system')),
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_messages_conversation_same_org_fk
    FOREIGN KEY (conversation_id, org_id) REFERENCES support_conversations (id, org_id)
);

CREATE INDEX support_messages_conv_created_idx
  ON support_messages (org_id, conversation_id, created_at ASC, id ASC);
