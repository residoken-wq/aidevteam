-- 0037_notification_rules (down)

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM notification_outbox
     WHERE event_kind IN ('run_alert_firing', 'daily_digest')
  ) THEN
    RAISE EXCEPTION 'cannot revert 0037_notification_rules: notification_outbox contains run_alert_firing or daily_digest rows'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION notification_outbox_enforce_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.event_kind IS DISTINCT FROM OLD.event_kind
     OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'notification_outbox identity, channel, event_kind, and payload are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

DROP INDEX IF EXISTS notification_outbox_dedupe_key_uniq;

ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_dedupe_key_len_check;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS dedupe_key;

ALTER TABLE notification_outbox
  DROP CONSTRAINT IF EXISTS notification_outbox_event_kind_check,
  ADD CONSTRAINT notification_outbox_event_kind_check CHECK (
    event_kind IN (
      'release_approval_recorded',
      'release_approval_rejected',
      'hotfix_opened'
    )
  );
