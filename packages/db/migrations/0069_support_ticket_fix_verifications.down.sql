-- 0069_support_ticket_fix_verifications (down) — TICKET-FIXED-1

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM support_ticket_fix_verifications) THEN
    RAISE EXCEPTION 'cannot revert 0069_support_ticket_fix_verifications: support_ticket_fix_verifications contains records';
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS support_ticket_fix_verifications_no_update ON support_ticket_fix_verifications;
DROP TABLE IF EXISTS support_ticket_fix_verifications;

ALTER TABLE deployment_records
  DROP CONSTRAINT IF EXISTS deployment_records_id_org_project_unique;

ALTER TABLE support_product_releases
  DROP CONSTRAINT IF EXISTS support_product_releases_id_org_project_unique;

ALTER TABLE support_tickets
  DROP CONSTRAINT IF EXISTS support_tickets_id_org_project_unique;
