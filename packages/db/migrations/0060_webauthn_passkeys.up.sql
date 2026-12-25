-- 0060_webauthn_passkeys (up) — SEC-2 (ADR-015 §2.3): WebAuthn passkeys, single-use challenges, session-bound step-up.
-- Step-up state lives on sessions (step_up_at, step_up_credential_id) because step-up is strictly 1:1 with
-- an active session and automatically dies when the session expires or is revoked.

CREATE TABLE webauthn_credentials (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  credential_id  text NOT NULL UNIQUE,
  label          text,
  public_key     bytea NOT NULL,
  sign_count     bigint NOT NULL DEFAULT 0,
  transports     text[] NOT NULL DEFAULT '{}'::text[],
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  CONSTRAINT webauthn_credentials_cred_id_check CHECK (char_length(credential_id) BETWEEN 16 AND 1024 AND credential_id ~ '^[A-Za-z0-9_-]+$'),
  CONSTRAINT webauthn_credentials_label_check CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 100),
  CONSTRAINT webauthn_credentials_public_key_check CHECK (octet_length(public_key) > 0),
  CONSTRAINT webauthn_credentials_sign_count_check CHECK (sign_count >= 0),
  CONSTRAINT webauthn_credentials_transports_check CHECK (cardinality(transports) <= 16)
);

CREATE INDEX webauthn_credentials_user_idx ON webauthn_credentials (user_id);

CREATE TABLE webauthn_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  purpose     text NOT NULL CHECK (purpose IN ('registration', 'step_up')),
  challenge   text NOT NULL UNIQUE CHECK (char_length(challenge) BETWEEN 16 AND 256 AND challenge ~ '^[A-Za-z0-9_-]+$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  CONSTRAINT webauthn_challenges_expiry_after_creation CHECK (expires_at > created_at)
);

CREATE INDEX webauthn_challenges_session_purpose_idx ON webauthn_challenges (session_id, purpose, created_at DESC);

ALTER TABLE sessions
  ADD COLUMN step_up_at timestamptz,
  ADD COLUMN step_up_credential_id uuid REFERENCES webauthn_credentials (id) ON DELETE SET NULL;
