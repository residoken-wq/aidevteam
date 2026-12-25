-- 0059_provider_secrets (up) — SEC-1 (ADR-015 §2.1): envelope-encrypted provider API keys and db:<uuid> secret_ref.
-- No plaintext column exists. DEK is random 256-bit per key, wrapped by host KEK; key_hint holds only last 4 chars.

CREATE TABLE provider_secrets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  provider_account_id        uuid NOT NULL,
  ciphertext                 bytea NOT NULL,
  nonce                      bytea NOT NULL,
  auth_tag                   bytea NOT NULL,
  wrapped_dek                bytea NOT NULL,
  kek_version                integer NOT NULL,
  key_hint                   text NOT NULL,
  created_by_github_user_id  bigint NOT NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  rotated_at                 timestamptz NULL,
  CONSTRAINT provider_secrets_account_unique UNIQUE (provider_account_id),
  CONSTRAINT provider_secrets_id_org_unique UNIQUE (id, org_id),
  CONSTRAINT provider_secrets_account_same_org_fk
    FOREIGN KEY (provider_account_id, org_id) REFERENCES provider_accounts (id, org_id),
  CONSTRAINT provider_secrets_ciphertext_check CHECK (octet_length(ciphertext) > 0),
  CONSTRAINT provider_secrets_nonce_check CHECK (octet_length(nonce) = 12),
  CONSTRAINT provider_secrets_auth_tag_check CHECK (octet_length(auth_tag) = 16),
  CONSTRAINT provider_secrets_wrapped_dek_check CHECK (octet_length(wrapped_dek) > 0),
  CONSTRAINT provider_secrets_kek_version_check CHECK (kek_version > 0),
  CONSTRAINT provider_secrets_key_hint_check CHECK (char_length(key_hint) = 4),
  CONSTRAINT provider_secrets_actor_check CHECK (created_by_github_user_id > 0)
);

CREATE INDEX provider_secrets_org_kek_idx ON provider_secrets (org_id, kek_version);

-- Allow db:<uuid> references on provider_accounts alongside env: and file: (ADR-015 §5).
ALTER TABLE provider_accounts DROP CONSTRAINT IF EXISTS provider_accounts_secret_ref_check;
ALTER TABLE provider_accounts ADD CONSTRAINT provider_accounts_secret_ref_check CHECK (
  secret_ref ~ '^env:AIDEV_SECRET_[A-Z0-9_]{1,64}$'
  OR (secret_ref ~ '^file:/run/secrets/[a-z0-9][a-z0-9._-]{0,63}$' AND position('..' IN secret_ref) = 0)
  OR secret_ref ~ '^db:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
);
