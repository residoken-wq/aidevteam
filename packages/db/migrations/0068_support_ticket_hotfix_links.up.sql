-- 0068_support_ticket_hotfix_links (up) — TICKET-HOTFIX-1: Link SEV1/SEV2 support tickets to opened hotfixes

CREATE TABLE support_ticket_hotfix_links (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES orgs (id),
  ticket_id          uuid NOT NULL,
  hotfix_id          uuid NOT NULL,
  project_id         uuid NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_hotfix_links_org_ticket_unique
    UNIQUE (org_id, ticket_id),
  CONSTRAINT support_ticket_hotfix_links_ticket_same_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES support_tickets (id, org_id),
  CONSTRAINT support_ticket_hotfix_links_hotfix_same_project_org_fk
    FOREIGN KEY (hotfix_id, project_id, org_id) REFERENCES hotfixes (id, project_id, org_id)
);

CREATE INDEX support_ticket_hotfix_links_org_hotfix_idx
  ON support_ticket_hotfix_links (org_id, hotfix_id);
