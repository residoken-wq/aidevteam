-- 0045_support_tickets_closed_at (up) — D-3 / D-2026-12-12-12: the 90-day retention for closed
-- support tickets counts from the moment the ticket was closed, not from when it was created.
--
-- closed_at is maintained by a trigger so every code path that closes or reopens a ticket gets it
-- right: moving to 'closed' sets it (now() unless the statement sets it), leaving 'closed' clears it.
-- Tickets already closed before this migration have no recorded close time; they get now() so they
-- are kept a full retention period from the migration (the safe side).

ALTER TABLE support_tickets ADD COLUMN closed_at timestamptz;

UPDATE support_tickets SET closed_at = now() WHERE status = 'closed';

ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_closed_at_check CHECK ((status = 'closed') = (closed_at IS NOT NULL));

CREATE FUNCTION support_tickets_maintain_closed_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'closed' THEN
    IF NEW.closed_at IS NULL THEN
      NEW.closed_at := now();
    END IF;
  ELSE
    NEW.closed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER support_tickets_maintain_closed_at
  BEFORE INSERT OR UPDATE OF status, closed_at ON support_tickets
  FOR EACH ROW EXECUTE FUNCTION support_tickets_maintain_closed_at();

CREATE INDEX support_tickets_closed_at_idx ON support_tickets (closed_at) WHERE status = 'closed';
