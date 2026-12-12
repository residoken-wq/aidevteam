-- 0045_support_tickets_closed_at (down)

DROP INDEX IF EXISTS support_tickets_closed_at_idx;
DROP TRIGGER IF EXISTS support_tickets_maintain_closed_at ON support_tickets;
DROP FUNCTION IF EXISTS support_tickets_maintain_closed_at();
ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_closed_at_check;
ALTER TABLE support_tickets DROP COLUMN IF EXISTS closed_at;
