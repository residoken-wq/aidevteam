-- 0068_support_ticket_hotfix_links (down) — TICKET-HOTFIX-1

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM support_ticket_hotfix_links) THEN
    RAISE EXCEPTION 'cannot revert 0068_support_ticket_hotfix_links: support_ticket_hotfix_links contains records';
  END IF;
END;
$$;

DROP TABLE IF EXISTS support_ticket_hotfix_links;
