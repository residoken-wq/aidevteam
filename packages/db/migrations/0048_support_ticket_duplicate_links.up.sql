-- 0048_support_ticket_duplicate_links (up) — P8-07C: Manual human-confirmed duplicate ticket links

ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_id_org_product_unique UNIQUE (id, org_id, product_id);

CREATE TABLE support_ticket_duplicate_links (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                   uuid NOT NULL REFERENCES orgs (id),
  product_id               uuid NOT NULL,
  ticket_id                uuid NOT NULL,
  duplicate_of_ticket_id   uuid NOT NULL,
  linked_by_github_user_id bigint NOT NULL CHECK (linked_by_github_user_id > 0),
  created_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_duplicate_links_org_ticket_unique
    UNIQUE (org_id, ticket_id),
  CONSTRAINT support_ticket_duplicate_links_no_self_link
    CHECK (ticket_id <> duplicate_of_ticket_id),
  CONSTRAINT support_ticket_duplicate_links_ticket_same_org_product_fk
    FOREIGN KEY (ticket_id, org_id, product_id)
      REFERENCES support_tickets (id, org_id, product_id) ON DELETE CASCADE,
  CONSTRAINT support_ticket_duplicate_links_target_same_org_product_fk
    FOREIGN KEY (duplicate_of_ticket_id, org_id, product_id)
      REFERENCES support_tickets (id, org_id, product_id) ON DELETE CASCADE
);

CREATE INDEX support_ticket_duplicate_links_org_target_idx
  ON support_ticket_duplicate_links (org_id, duplicate_of_ticket_id, created_at, id);
