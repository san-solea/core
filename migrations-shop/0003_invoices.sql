-- Invoices issued by the engine: where each copy went. Only adds. Times in seconds. The invoices themselves are
-- in `invoices` (0001), which triggers forbid to change or delete.

-- One row per copy that arrived. What is still waiting, or could not go, is in `outbox` under the same key.
CREATE TABLE invoice_deliveries (
  event_key TEXT PRIMARY KEY REFERENCES outbox(event_key),
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  -- `buyer`, by mail; `drive` and `advisor`, the two folders of Drive.
  destination TEXT NOT NULL CHECK (destination IN ('buyer', 'drive', 'advisor')),
  -- The file, in Drive.
  link TEXT,
  delivered_at INTEGER NOT NULL
);

CREATE INDEX invoice_deliveries_by_invoice ON invoice_deliveries(invoice_id);
