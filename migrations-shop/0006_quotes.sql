-- Mails of the quotes. Only adds. Times in seconds.

-- The same queue as `outbox`, which only admits orders. The link of the quote travels in none of its columns.
CREATE TABLE quote_outbox (
  event_key TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'delivered')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER NOT NULL,
  claimed_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX quote_outbox_due ON quote_outbox(status, next_attempt_at, event_key);
CREATE INDEX quote_outbox_quote ON quote_outbox(quote_id, created_at);

-- The panel lists the quotes from the newest.
CREATE INDEX quotes_newest ON quotes(created_at DESC, id DESC);

-- A contact is found by the order it accepted in: its address stays out of the queue.
CREATE INDEX contacts_consent_ref ON contacts(consent_ref);
