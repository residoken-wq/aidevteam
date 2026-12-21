-- 0049_support_kb_edit_proposals (down)

DROP TRIGGER IF EXISTS support_kb_edit_proposals_no_truncate ON support_kb_edit_proposals;
DROP TRIGGER IF EXISTS support_kb_edit_proposals_no_delete_reviewed ON support_kb_edit_proposals;
DROP TRIGGER IF EXISTS support_kb_edit_proposals_enforce_mutation ON support_kb_edit_proposals;
DROP FUNCTION IF EXISTS support_kb_edit_proposals_no_delete_reviewed();
DROP FUNCTION IF EXISTS support_kb_edit_proposals_enforce_mutation();
DROP TABLE IF EXISTS support_kb_edit_proposals;
