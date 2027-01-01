-- 0069_support_ticket_fix_verifications (up) — TICKET-FIXED-1:
-- Post-deploy bug fix verifications on support tickets, bound to a deployed release & deployment_records row.
-- Append-only: every decision adds a row (ordered by seq DESC); UPDATE is forbidden by trigger.
-- Rows cascade-delete only together with their ticket (ON DELETE CASCADE, same as 0044) so retention still works.

ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_id_org_project_unique UNIQUE (id, org_id, project_id);

ALTER TABLE support_product_releases
  ADD CONSTRAINT support_product_releases_id_org_project_unique UNIQUE (id, org_id, project_id);

ALTER TABLE deployment_records
  ADD CONSTRAINT deployment_records_id_org_project_unique UNIQUE (id, org_id, project_id);

CREATE TABLE support_ticket_fix_verifications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                  bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id               uuid NOT NULL REFERENCES orgs (id),
  ticket_id            uuid NOT NULL,
  project_id           uuid NOT NULL,
  outcome              text NOT NULL CHECK (outcome IN ('fixed', 'not_fixed')),
  product_release_id   uuid,
  deployment_record_id uuid,
  method               text CHECK (method IN ('uat', 'smoke', 'user_confirmed')),
  reason               text CHECK (reason IS NULL OR (char_length(btrim(reason)) >= 1 AND char_length(reason) <= 500)),
  created_by_user_id   uuid NOT NULL REFERENCES users (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_fix_verifications_outcome_fields_check CHECK (
    (outcome = 'fixed' AND product_release_id IS NOT NULL AND deployment_record_id IS NOT NULL AND method IS NOT NULL)
    OR (outcome = 'not_fixed' AND product_release_id IS NULL AND deployment_record_id IS NULL AND method IS NULL)
  ),
  CONSTRAINT support_ticket_fix_verifications_ticket_same_org_project_fk
    FOREIGN KEY (ticket_id, org_id, project_id) REFERENCES support_tickets (id, org_id, project_id) ON DELETE CASCADE,
  CONSTRAINT support_ticket_fix_verifications_release_same_org_project_fk
    FOREIGN KEY (product_release_id, org_id, project_id) REFERENCES support_product_releases (id, org_id, project_id),
  CONSTRAINT support_ticket_fix_verifications_deployment_same_org_project_fk
    FOREIGN KEY (deployment_record_id, org_id, project_id) REFERENCES deployment_records (id, org_id, project_id)
);

CREATE INDEX support_ticket_fix_verifications_org_ticket_seq_idx
  ON support_ticket_fix_verifications (org_id, ticket_id, seq DESC);

CREATE TRIGGER support_ticket_fix_verifications_no_update
  BEFORE UPDATE ON support_ticket_fix_verifications
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
