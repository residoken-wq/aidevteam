-- 0040_support_kb_documents (down)

DROP TRIGGER IF EXISTS support_kb_documents_no_truncate ON support_kb_documents;
DROP TRIGGER IF EXISTS support_kb_documents_no_delete_approved ON support_kb_documents;
DROP TRIGGER IF EXISTS support_kb_documents_enforce_mutation ON support_kb_documents;
DROP FUNCTION IF EXISTS support_kb_documents_no_delete_approved();
DROP FUNCTION IF EXISTS support_kb_documents_enforce_mutation();
DROP TABLE IF EXISTS support_kb_documents;
