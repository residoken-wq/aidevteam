-- 0037_notification_rules (up) — P7-06: Run alert & daily digest outbox kinds + DB-backed dedupe_key

ALTER TABLE notification_outbox
  DROP CONSTRAINT IF EXISTS notification_outbox_event_kind_check,
  ADD CONSTRAINT notification_outbox_event_kind_check CHECK (
    event_kind IN (
      'release_approval_recorded',
      'release_approval_rejected',
      'hotfix_opened',
      'run_alert_firing',
      'daily_digest'
    )
  );

ALTER TABLE notification_outbox
  ADD COLUMN dedupe_key text
    CONSTRAINT notification_outbox_dedupe_key_len_check
    CHECK (dedupe_key IS NULL OR char_length(dedupe_key) <= 200);

CREATE UNIQUE INDEX notification_outbox_dedupe_key_uniq
  ON notification_outbox (dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE OR REPLACE FUNCTION notification_outbox_enforce_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.event_kind IS DISTINCT FROM OLD.event_kind
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'notification_outbox identity, channel, event_kind, payload, and dedupe_key are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
