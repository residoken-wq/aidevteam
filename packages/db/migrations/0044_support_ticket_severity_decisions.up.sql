-- 0044_support_ticket_severity_decisions (up) — P8-09B: Human severity decisions on support tickets
-- Immutable rows: every decision is a new row; the latest row (created_at, id) is the current one.
-- UPDATE is forbidden. Rows are removed only together with their ticket (ON DELETE CASCADE) so a future
-- ticket retention job (D-3) is not blocked; the append-only trail is audit_events
-- (support_ticket.severity_decided).

CREATE TABLE support_ticket_severity_decisions (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                    uuid NOT NULL REFERENCES orgs (id),
  ticket_id                 uuid NOT NULL,
  suggested_severity        text NOT NULL CHECK (suggested_severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
  selected_severity         text NOT NULL CHECK (selected_severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
  overridden                boolean NOT NULL,
  reason                    text NOT NULL CHECK (char_length(btrim(reason)) >= 10 AND char_length(reason) <= 500),
  decided_by_user_id        uuid NOT NULL REFERENCES users (id),
  decided_by_github_user_id bigint NOT NULL CHECK (decided_by_github_user_id > 0),
  created_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_severity_decisions_overridden_check
    CHECK (overridden = (suggested_severity <> selected_severity)),
  CONSTRAINT support_ticket_severity_decisions_ticket_same_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES support_tickets (id, org_id) ON DELETE CASCADE
);

CREATE INDEX support_ticket_severity_decisions_org_ticket_created_idx
  ON support_ticket_severity_decisions (org_id, ticket_id, created_at DESC, id DESC);

CREATE TRIGGER support_ticket_severity_decisions_no_update
  BEFORE UPDATE ON support_ticket_severity_decisions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
