-- 0066_docs_publications (up) — P9-05C: digest-bound reviews and immutable published documents.
-- D-2026-12-31-11: nobody may review or publish a document they authored.
-- Additive: existing rows keep their state. They have no reviewed_digest, so publishing them fails closed
-- until someone other than the author reviews them again.

ALTER TABLE docs_drafts
  ADD COLUMN release_manifest_digest text,
  ADD COLUMN editor_user_ids         uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN reviewed_digest         text,
  ADD COLUMN reviewed_by             uuid REFERENCES users (id),
  ADD COLUMN reviewed_at             timestamptz,
  ADD CONSTRAINT docs_drafts_id_project_org_unique UNIQUE (id, project_id, org_id),
  ADD CONSTRAINT docs_drafts_release_manifest_fk
    FOREIGN KEY (project_id, release_manifest_digest) REFERENCES release_manifests (project_id, digest),
  ADD CONSTRAINT docs_drafts_reviewed_digest_check
    CHECK (reviewed_digest ~ '^sha256:[0-9a-f]{64}$'),
  -- A review is all or nothing, belongs to a bound release manifest, and never exists on a DRAFT.
  ADD CONSTRAINT docs_drafts_review_complete_check
    CHECK (
      (reviewed_digest IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR (
        reviewed_digest IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL
        AND release_manifest_digest IS NOT NULL
        AND state <> 'DRAFT'
      )
    ),
  -- A NULL element would make "<> ALL" evaluate to NULL and let a self review pass the next check.
  ADD CONSTRAINT docs_drafts_editors_no_null_check
    CHECK (array_position(editor_user_ids, NULL) IS NULL),
  ADD CONSTRAINT docs_drafts_reviewer_not_author_check
    CHECK (reviewed_by IS NULL OR (reviewed_by <> created_by AND reviewed_by <> ALL (editor_user_ids)));

CREATE TABLE docs_publications (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                  uuid NOT NULL REFERENCES orgs (id),
  project_id              uuid NOT NULL,
  draft_id                uuid NOT NULL,
  release_version         text NOT NULL CHECK (release_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  version                 integer NOT NULL CHECK (version > 0),
  content_digest          text NOT NULL CHECK (content_digest ~ '^sha256:[0-9a-f]{64}$'),
  release_manifest_digest text NOT NULL,
  target_sha              text NOT NULL CHECK (target_sha ~ '^[0-9a-f]{40}$'),
  author_user_ids         uuid[] NOT NULL,
  reviewer_user_id        uuid NOT NULL REFERENCES users (id),
  reviewed_at             timestamptz NOT NULL,
  publisher_user_id       uuid NOT NULL REFERENCES users (id),
  published_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT docs_publications_draft_same_project_fk
    FOREIGN KEY (draft_id, project_id, org_id) REFERENCES docs_drafts (id, project_id, org_id),
  CONSTRAINT docs_publications_release_manifest_fk
    FOREIGN KEY (project_id, release_manifest_digest) REFERENCES release_manifests (project_id, digest),
  CONSTRAINT docs_publications_draft_unique UNIQUE (draft_id),
  CONSTRAINT docs_publications_release_version_unique UNIQUE (project_id, release_version, version),
  CONSTRAINT docs_publications_authors_check
    CHECK (cardinality(author_user_ids) > 0 AND array_position(author_user_ids, NULL) IS NULL),
  CONSTRAINT docs_publications_reviewer_not_author_check
    CHECK (reviewer_user_id <> ALL (author_user_ids)),
  CONSTRAINT docs_publications_publisher_not_author_check
    CHECK (publisher_user_id <> ALL (author_user_ids))
);

CREATE INDEX docs_publications_org_project_published_idx
  ON docs_publications (org_id, project_id, published_at DESC, id DESC);

CREATE TRIGGER docs_publications_no_update_delete
  BEFORE UPDATE OR DELETE ON docs_publications
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER docs_publications_no_truncate
  BEFORE TRUNCATE ON docs_publications
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION docs_drafts_enforce_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM docs_publications WHERE draft_id = OLD.id)
     AND NOT (OLD.state = 'REVIEWED' AND NEW.state = 'PUBLISHED') THEN
    RAISE EXCEPTION 'a published document is immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.release_version IS DISTINCT FROM OLD.release_version
     OR NEW.target_sha IS DISTINCT FROM OLD.target_sha
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.release_manifest_digest IS NOT NULL
         AND NEW.release_manifest_digest IS DISTINCT FROM OLD.release_manifest_digest) THEN
    RAISE EXCEPTION 'docs draft identity fields are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF NOT (OLD.editor_user_ids <@ NEW.editor_user_ids) THEN
    RAISE EXCEPTION 'docs draft editors cannot be removed' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.content IS DISTINCT FROM OLD.content THEN
    IF cardinality(NEW.editor_user_ids) = 0 THEN
      RAISE EXCEPTION 'a content change must record its editor' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.state = 'PUBLISHED' THEN
      RAISE EXCEPTION 'cannot change the content of a PUBLISHED document' USING ERRCODE = 'check_violation';
    END IF;
    -- Editing drops the review, whatever the caller asked for.
    NEW.state := 'DRAFT';
    NEW.reviewed_digest := NULL;
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
  END IF;

  IF NEW.state = 'PUBLISHED' AND OLD.state <> 'PUBLISHED' AND NOT EXISTS (
    SELECT 1 FROM docs_publications p
     WHERE p.draft_id = NEW.id AND p.content_digest = NEW.reviewed_digest
  ) THEN
    RAISE EXCEPTION 'publishing needs a publication record for the reviewed digest'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER docs_drafts_enforce_mutation
  BEFORE UPDATE ON docs_drafts
  FOR EACH ROW EXECUTE FUNCTION docs_drafts_enforce_mutation();
