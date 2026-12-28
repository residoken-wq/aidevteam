-- 0062_support_evidence_connectors (up) — P8-06B: Support product evidence connector configs and ticket evidence links

CREATE TABLE support_product_connector_configs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES orgs (id),
  product_id            uuid NOT NULL,
  product_env_id        uuid NOT NULL,
  provider              text NOT NULL CHECK (provider IN ('sentry', 'posthog')),
  enabled               boolean NOT NULL DEFAULT false,
  api_base_url          text NOT NULL CHECK (
                          api_base_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'
                          AND char_length(api_base_url) <= 255
                        ),
  provider_org_slug     text CHECK (provider_org_slug IS NULL OR provider_org_slug ~ '^[A-Za-z0-9._-]{1,128}$'),
  provider_project_ref  text NOT NULL CHECK (provider_project_ref ~ '^[A-Za-z0-9._-]{1,128}$'),
  provider_environment  text CHECK (provider_environment IS NULL OR provider_environment ~ '^[A-Za-z0-9._-]{1,64}$'),
  read_token_secret_ref text NOT NULL CHECK (
                          read_token_secret_ref ~ '^env:AIDEV_SECRET_[A-Z0-9_]{1,64}$'
                          OR (
                            read_token_secret_ref ~ '^file:/run/secrets/[a-z0-9][a-z0-9._-]{0,63}$'
                            AND position('..' IN read_token_secret_ref) = 0
                          )
                        ),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_product_connector_configs_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT support_product_connector_configs_org_env_provider_unique
    UNIQUE (org_id, product_env_id, provider),
  CONSTRAINT support_product_connector_configs_env_same_org_fk
    FOREIGN KEY (product_env_id, org_id, product_id)
      REFERENCES support_product_environments (id, org_id, product_id) ON DELETE CASCADE
);

CREATE INDEX support_product_connector_configs_org_product_idx
  ON support_product_connector_configs (org_id, product_id, product_env_id);

CREATE TABLE support_ticket_evidence_links (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL REFERENCES orgs (id),
  product_id                uuid NOT NULL,
  product_env_id            uuid NOT NULL,
  ticket_id                 uuid NOT NULL,
  provider                  text NOT NULL CHECK (provider IN ('sentry', 'posthog')),
  external_ref_id           text NOT NULL CHECK (external_ref_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  external_url              text CHECK (
                              external_url IS NULL
                              OR (
                                external_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/.*)?$'
                                AND external_url !~ '[[:space:]]'
                                AND char_length(external_url) <= 2048
                              )
                            ),
  summary_redacted          text CHECK (summary_redacted IS NULL OR char_length(summary_redacted) <= 2000),
  metadata_redacted         jsonb CHECK (
                              metadata_redacted IS NULL
                              OR (
                                jsonb_typeof(metadata_redacted) = 'object'
                                AND octet_length(metadata_redacted::text) <= 16384
                              )
                            ),
  fetch_status              text NOT NULL CHECK (fetch_status IN ('linked', 'failed', 'scope_mismatch', 'not_found')),
  last_error_code           text CHECK (last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_]{1,64}$'),
  fetched_by_user_id        uuid NOT NULL REFERENCES users (id),
  fetched_by_github_user_id bigint NOT NULL CHECK (fetched_by_github_user_id > 0),
  fetched_at                timestamptz NOT NULL DEFAULT now(),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_evidence_links_ticket_same_org_product_fk
    FOREIGN KEY (ticket_id, org_id, product_id)
      REFERENCES support_tickets (id, org_id, product_id) ON DELETE CASCADE,
  CONSTRAINT support_ticket_evidence_links_env_same_org_product_fk
    FOREIGN KEY (product_env_id, org_id, product_id)
      REFERENCES support_product_environments (id, org_id, product_id),
  CONSTRAINT support_ticket_evidence_links_idempotency_unique
    UNIQUE (org_id, ticket_id, provider, external_ref_id)
);

CREATE INDEX support_ticket_evidence_links_org_ticket_created_idx
  ON support_ticket_evidence_links (org_id, ticket_id, created_at, id);
