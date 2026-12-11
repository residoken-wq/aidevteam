-- 0043_support_ticket_task_links (up) — P8-08B: Human-confirmed support ticket -> engineering task links

ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_id_org_unique UNIQUE (id, org_id);

CREATE TABLE support_ticket_task_links (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id),
  ticket_id          uuid NOT NULL,
  task_id            uuid NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_task_links_org_ticket_unique
    UNIQUE (org_id, ticket_id),
  CONSTRAINT support_ticket_task_links_ticket_same_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES support_tickets (id, org_id),
  CONSTRAINT support_ticket_task_links_task_same_org_fk
    FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id)
);

CREATE INDEX support_ticket_task_links_org_task_idx
  ON support_ticket_task_links (org_id, task_id);
