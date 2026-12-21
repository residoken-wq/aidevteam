-- 0048_support_ticket_duplicate_links (down) — P8-07C

DROP TABLE IF EXISTS support_ticket_duplicate_links;

ALTER TABLE support_tickets
  DROP CONSTRAINT IF EXISTS support_tickets_id_org_product_unique;
