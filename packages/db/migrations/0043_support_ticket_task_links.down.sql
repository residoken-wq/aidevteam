-- 0043_support_ticket_task_links (down)

DROP TABLE IF EXISTS support_ticket_task_links;

ALTER TABLE support_tickets
  DROP CONSTRAINT IF EXISTS support_tickets_id_org_unique;
