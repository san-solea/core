-- Files whose copy to Drive failed: the notice went out without waiting for it. The bytes stay in
-- KV and the copy is tried again on its own; the row goes away when Drive has every file.
-- `lost`: the bytes expired without a copy. `closed`: a person said they already have the files.
CREATE TABLE forms_drive_copies (
  -- CASCADE: a Worker from before this table can still delete a submission after a rollback.
  submission_id TEXT PRIMARY KEY REFERENCES forms_submissions (id) ON DELETE CASCADE,
  authority TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'lost', 'closed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_token TEXT,
  lease_until INTEGER,
  last_error TEXT,
  expires_at INTEGER NOT NULL,
  -- Expiry warnings already mailed (0, 1 or 2) and when the next one may be tried.
  warned INTEGER NOT NULL DEFAULT 0,
  warn_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX forms_drive_copies_due ON forms_drive_copies (state, next_attempt_at);
