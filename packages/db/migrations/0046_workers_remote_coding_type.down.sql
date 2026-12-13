-- 0046_workers_remote_coding_type (down)
--
-- Fails closed while 'remote_coding' workers exist: archive-and-delete is a human decision, and
-- silently turning them into 'mock' workers would let the mock runner claim real coding runs.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM workers WHERE type = 'remote_coding') THEN
    RAISE EXCEPTION 'cannot revert 0046: workers of type remote_coding exist';
  END IF;
END;
$$;

ALTER TABLE workers DROP CONSTRAINT IF EXISTS workers_type_check;
ALTER TABLE workers ADD CONSTRAINT workers_type_check CHECK (type IN ('mock'));
