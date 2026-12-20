-- 0049_support_kb_edit_proposals (up) — P9-06B: Support KB edit proposals from CSKH feedback (four-eyes)

CREATE TABLE support_kb_edit_proposals (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES orgs (id),
  product_id                 uuid NOT NULL,
  product                    text NOT NULL CHECK (product ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  ticket_id                  uuid NOT NULL,
  document_id                uuid NOT NULL REFERENCES support_kb_documents (id),
  base_revision              integer NOT NULL CHECK (base_revision >= 1),
  base_content_sha256        text NOT NULL CHECK (base_content_sha256 ~ '^[0-9a-f]{64}$'),
  change_kind                text NOT NULL CHECK (change_kind IN ('missing_step', 'outdated_step', 'unclear', 'wrong_version')),
  reviewer_notes             jsonb NOT NULL,
  checks                     jsonb NOT NULL,
  warnings                   jsonb NOT NULL DEFAULT '[]'::jsonb,
  untrusted_feedback_excerpt text NOT NULL CHECK (char_length(btrim(untrusted_feedback_excerpt)) >= 1),
  status                     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_by_github_user_id  bigint NOT NULL CHECK (created_by_github_user_id > 0),
  reviewed_by_github_user_id bigint CHECK (reviewed_by_github_user_id IS NULL OR reviewed_by_github_user_id > 0),
  reviewed_at                timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_kb_edit_proposals_product_same_org_fk
    FOREIGN KEY (product_id, org_id) REFERENCES support_products (id, org_id),
  CONSTRAINT support_kb_edit_proposals_ticket_same_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES support_tickets (id, org_id),
  CONSTRAINT support_kb_edit_proposals_review_fields_check CHECK (
    (status = 'pending' AND reviewed_by_github_user_id IS NULL AND reviewed_at IS NULL)
    OR (status IN ('approved', 'rejected') AND reviewed_by_github_user_id IS NOT NULL AND reviewed_at IS NOT NULL)
  ),
  CONSTRAINT support_kb_edit_proposals_four_eyes_check CHECK (
    reviewed_by_github_user_id IS NULL OR reviewed_by_github_user_id <> created_by_github_user_id
  )
);

CREATE INDEX support_kb_edit_proposals_org_product_status_idx
  ON support_kb_edit_proposals (org_id, product_id, status, created_at DESC);

CREATE INDEX support_kb_edit_proposals_org_ticket_idx
  ON support_kb_edit_proposals (org_id, ticket_id, created_at DESC);

CREATE FUNCTION support_kb_edit_proposals_enforce_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.product_id IS DISTINCT FROM OLD.product_id
     OR NEW.product IS DISTINCT FROM OLD.product
     OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.base_revision IS DISTINCT FROM OLD.base_revision
     OR NEW.base_content_sha256 IS DISTINCT FROM OLD.base_content_sha256
     OR NEW.change_kind IS DISTINCT FROM OLD.change_kind
     OR NEW.reviewer_notes IS DISTINCT FROM OLD.reviewer_notes
     OR NEW.checks IS DISTINCT FROM OLD.checks
     OR NEW.warnings IS DISTINCT FROM OLD.warnings
     OR NEW.untrusted_feedback_excerpt IS DISTINCT FROM OLD.untrusted_feedback_excerpt
     OR NEW.created_by_github_user_id IS DISTINCT FROM OLD.created_by_github_user_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'support_kb_edit_proposals immutable columns cannot be modified'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'approved or rejected support_kb_edit_proposals are immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.status NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'pending support_kb_edit_proposals can only transition to approved or rejected'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION support_kb_edit_proposals_no_delete_reviewed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'approved or rejected support_kb_edit_proposals cannot be deleted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER support_kb_edit_proposals_enforce_mutation
  BEFORE UPDATE ON support_kb_edit_proposals
  FOR EACH ROW EXECUTE FUNCTION support_kb_edit_proposals_enforce_mutation();

CREATE TRIGGER support_kb_edit_proposals_no_delete_reviewed
  BEFORE DELETE ON support_kb_edit_proposals
  FOR EACH ROW EXECUTE FUNCTION support_kb_edit_proposals_no_delete_reviewed();

CREATE TRIGGER support_kb_edit_proposals_no_truncate
  BEFORE TRUNCATE ON support_kb_edit_proposals
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
