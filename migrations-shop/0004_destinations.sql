-- Prices and taxes by destination: what carriers and VIES answered. Only adds. Times in seconds.

-- Answers of other services, reused for a few minutes. `request_hash` is keyed: nobody can work out from it the
-- postal code or the tax ID that was asked. The cron erases the old ones.
CREATE TABLE external_quotes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('rate', 'vat')),
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX external_quotes_by_request ON external_quotes(request_hash, expires_at);
CREATE INDEX external_quotes_old ON external_quotes(expires_at);

-- The carrier's answer an order was charged with, and the postal code it was asked for: the address Stripe
-- collects must have the same one. The code is erased with the address.
CREATE TABLE order_rates (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  postal_code TEXT,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX order_rates_with_place ON order_rates(order_id) WHERE postal_code IS NOT NULL;

-- Proof of a sale without tax to a company of another member state. It stays with the order.
CREATE TABLE order_tax_evidence (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  country TEXT NOT NULL,
  tax_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result = 'valid'),
  checked_at INTEGER NOT NULL,
  -- Reference VIES gives to who asks with its own number.
  request_identifier TEXT,
  -- As VIES has them, if that country tells them.
  name TEXT,
  address TEXT
);

-- Who the invoice is for, as written in the cart. Erased with the address; the invoice keeps its own copy.
CREATE TABLE order_billing (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  tax_id TEXT NOT NULL,
  name TEXT NOT NULL,
  address_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Identity document some places need for customs.
ALTER TABLE order_delivery_details ADD COLUMN id_document TEXT;
