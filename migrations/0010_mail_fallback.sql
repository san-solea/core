-- 14.32: the account of the fallback chain that actually sent a job, when it
-- was not the frozen authority itself ({ provider, ref, account, failover }).
-- The authority stays immutable (0001); this only records what happened.
ALTER TABLE forms_jobs ADD COLUMN sent_via TEXT;
