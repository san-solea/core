-- People who enter /admin/ with Google or a code sent by mail, without a GitHub account
-- (server/access/). Only `solea access` writes the list.
CREATE TABLE IF NOT EXISTS admin_people (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('editor', 'forms')),
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Only the hash of each session is kept. It is read with the person's row, so removing the person ends it.
CREATE TABLE IF NOT EXISTS admin_sessions (
  hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS admin_sessions_email ON admin_sessions (email);

-- One code per request: `id` is the hash of what the browser that asked for it keeps.
CREATE TABLE IF NOT EXISTS admin_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Who saved each change: on GitHub those commits belong to the site's own token.
CREATE TABLE IF NOT EXISTS admin_commits (
  sha TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
