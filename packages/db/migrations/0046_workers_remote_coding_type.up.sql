-- 0046_workers_remote_coding_type (up) — D-6 slice D6-6a: run routing by worker type.
--
-- Until now every worker was type 'mock' and any worker loop could claim any QUEUED run. A run
-- dispatched to a 'remote_coding' worker must only ever be claimed through the Worker API by the
-- remote coding worker on the runner VPS (REAL_AGENT_RUN.md §3.3), never by the in-process mock
-- worker or worker-main on the production VPS. The claim query filters on workers.type.

ALTER TABLE workers DROP CONSTRAINT IF EXISTS workers_type_check;
ALTER TABLE workers ADD CONSTRAINT workers_type_check CHECK (type IN ('mock', 'remote_coding'));
