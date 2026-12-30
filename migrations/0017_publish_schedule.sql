-- Publications asked for by date (src/server/publish/schedule.ts): one row per instant that arrived
-- and is not on the site yet, to space out the attempts and to tell about it only once.
CREATE TABLE publish_schedule (
  due INTEGER PRIMARY KEY,
  attempts INTEGER NOT NULL,
  tried_at INTEGER NOT NULL,
  -- Why GitHub did not take the last request. Empty: it did.
  error TEXT NOT NULL DEFAULT '',
  noticed INTEGER NOT NULL DEFAULT 0
);
