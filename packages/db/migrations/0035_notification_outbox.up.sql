-- 0035_notification_outbox (up) — P6-10: Transactional email notification outbox

CREATE TABLE notification_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid REFERENCES orgs (id),
  channel         text NOT NULL CHECK (channel IN ('email')),
  event_kind      text NOT NULL CHECK (
    event_kind IN (
      'release_approval_recorded',
      'release_approval_rejected',
      'hotfix_opened'
    )
  ),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(payload) = 'object'
    AND NOT (
      payload ?| ARRAY[
        'body',
        'comment_body',
        'email',
        'to',
        'from',
        'token',
        'password',
        'secret'
      ]
    )
  ),
  state           text NOT NULL DEFAULT 'pending' CHECK (
    state IN ('pending', 'sending', 'sent', 'failed')
  ),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until     timestamptz,
  last_error_code text CHECK (last_error_code IS NULL OR char_length(last_error_code) <= 64),
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);

CREATE INDEX notification_outbox_pending_idx
  ON notification_outbox (state, next_attempt_at ASC, created_at ASC, id ASC);

CREATE INDEX notification_outbox_lease_idx
  ON notification_outbox (state, lease_until);

CREATE INDEX notification_outbox_org_created_idx
  ON notification_outbox (org_id, created_at DESC, id DESC);

CREATE FUNCTION notification_outbox_enforce_update() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE TRIGGER notification_outbox_enforce_update
  BEFORE UPDATE ON notification_outbox
  FOR EACH ROW EXECUTE FUNCTION notification_outbox_enforce_update();

CREATE TRIGGER notification_outbox_no_delete
  BEFORE DELETE ON notification_outbox
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER notification_outbox_no_truncate
  BEFORE TRUNCATE ON notification_outbox
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
