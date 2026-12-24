-- Result of each publication: written by the CI (`solea deploy`), read by the
-- notice inside /admin/ and by the mail to whoever saved the change. One row
-- per commit; `notice` is the mail of that commit and `notice_fault` who it
-- was for (content: the editor; system: whoever maintains the site).
CREATE TABLE publish_runs (
  sha TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('building', 'published', 'failed')),
  fault TEXT CHECK (fault IN ('content', 'system')),
  cms INTEGER NOT NULL DEFAULT 0,
  author TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  issues TEXT NOT NULL DEFAULT '[]',
  stage TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  notice TEXT CHECK (notice IN ('pending', 'sending', 'sent', 'failed')),
  notice_fault TEXT,
  notice_to TEXT NOT NULL DEFAULT '',
  notice_at INTEGER,
  notice_attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX publish_runs_started ON publish_runs (started_at);
CREATE INDEX publish_runs_notice ON publish_runs (notice) WHERE notice = 'pending';
