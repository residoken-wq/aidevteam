-- 0060_webauthn_passkeys (down) — SEC-2
-- Fails closed while registered passkeys exist.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM webauthn_credentials) THEN
    RAISE EXCEPTION 'cannot revert 0060_webauthn_passkeys: webauthn_credentials rows exist';
  END IF;
END;
$$;

ALTER TABLE sessions
  DROP COLUMN IF EXISTS step_up_credential_id,
  DROP COLUMN IF EXISTS step_up_at;

DROP INDEX IF EXISTS webauthn_challenges_session_purpose_idx;
DROP TABLE IF EXISTS webauthn_challenges;

DROP INDEX IF EXISTS webauthn_credentials_user_idx;
DROP TABLE IF EXISTS webauthn_credentials;
