-- One payment at most for each quote. It is SanSoul's 0015, statement by statement, so a base that comes from there
-- may already have it. Only adds. Times in seconds.

-- When Stripe confirmed that the payment page of the order can no longer be paid.
ALTER TABLE orders ADD COLUMN session_closed_at INTEGER;

-- Of SanSoul, whose links are random. This engine works them out again (quote-links.ts) and writes nothing here.
CREATE TABLE quote_links (
  id INTEGER PRIMARY KEY,
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  sent_at INTEGER NOT NULL
);

CREATE INDEX quote_links_quote ON quote_links (quote_id, id);
