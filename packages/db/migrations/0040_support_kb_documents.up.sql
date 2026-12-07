-- 0040_support_kb_documents (up) — P8-03A: Product/version-scoped Support Knowledge Base documents

CREATE TABLE support_kb_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES orgs (id),
  product_id          uuid NOT NULL,
  doc_key             text NOT NULL CHECK (doc_key ~ '^[a-z0-9][a-z0-9._-]{0,127}$' AND position('..' IN doc_key) = 0),
  revision            integer NOT NULL CHECK (revision >= 1),
  title               text NOT NULL CHECK (char_length(btrim(title)) >= 1 AND char_length(title) <= 200),
  body_markdown       text NOT NULL CHECK (char_length(btrim(body_markdown)) >= 1 AND octet_length(body_markdown) <= 65536),
  content_sha256      text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
  min_release_version text CHECK (min_release_version IS NULL OR min_release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'),
  max_release_version text CHECK (max_release_version IS NULL OR max_release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'),
  created_by          bigint NOT NULL CHECK (created_by > 0),
  approved_by         bigint CHECK (approved_by IS NULL OR approved_by > 0),
  approved_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  search_tsv          tsvector GENERATED ALWAYS AS (to_tsvector('simple', title || ' ' || body_markdown)) STORED,
  CONSTRAINT support_kb_documents_product_same_org_fk
    FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id),
  CONSTRAINT support_kb_documents_product_key_rev_unique
    UNIQUE (product_id, doc_key, revision),
  CONSTRAINT support_kb_documents_approval_fields_check CHECK (
    (status = 'draft' AND approved_by IS NULL AND approved_at IS NULL)
    OR (status IN ('approved', 'archived') AND approved_by IS NOT NULL AND approved_at IS NOT NULL)
  )
);

CREATE INDEX support_kb_documents_search_tsv_gin_idx
  ON support_kb_documents USING GIN (search_tsv);

CREATE INDEX support_kb_documents_org_product_status_idx
  ON support_kb_documents (org_id, product_id, status);

CREATE INDEX support_kb_documents_org_product_key_rev_idx
  ON support_kb_documents (org_id, product_id, doc_key, revision DESC);

CREATE FUNCTION support_kb_documents_enforce_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.doc_key IS DISTINCT FROM OLD.doc_key
     OR NEW.revision IS DISTINCT FROM OLD.revision
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'support_kb_documents identity columns are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft', 'approved') THEN
      RAISE EXCEPTION 'support_kb_documents draft can only transition to approved'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.title IS DISTINCT FROM OLD.title
     OR NEW.body_markdown IS DISTINCT FROM OLD.body_markdown
     OR NEW.min_release_version IS DISTINCT FROM OLD.min_release_version
     OR NEW.max_release_version IS DISTINCT FROM OLD.max_release_version
     OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'approved or archived support_kb_documents content and version scope are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.status = 'approved' AND NEW.status NOT IN ('approved', 'archived') THEN
    RAISE EXCEPTION 'approved support_kb_documents can only transition to archived'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.status = 'archived' AND NEW.status IS DISTINCT FROM 'archived' THEN
    RAISE EXCEPTION 'archived support_kb_documents status is immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION support_kb_documents_no_delete_approved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'archived') THEN
    RAISE EXCEPTION 'approved or archived support_kb_documents cannot be deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER support_kb_documents_enforce_mutation
  BEFORE UPDATE ON support_kb_documents
  FOR EACH ROW EXECUTE FUNCTION support_kb_documents_enforce_mutation();

CREATE TRIGGER support_kb_documents_no_delete_approved
  BEFORE DELETE ON support_kb_documents
  FOR EACH ROW EXECUTE FUNCTION support_kb_documents_no_delete_approved();

CREATE TRIGGER support_kb_documents_no_truncate
  BEFORE TRUNCATE ON support_kb_documents
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
