-- Shop database (COMMERCE_DB). Exactly the result of the migrations 0001-0014 of SanSoul's shop, with its
-- names, so that a shop that comes from there keeps its own database. Times in seconds.
-- Do not edit: every change is a new migration, and it only adds.

-- One attempt to pay (`Idempotency-Key` of the browser) is one order.
CREATE TABLE commerce_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  order_id TEXT NOT NULL UNIQUE,
  snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('creating', 'ready')),
  session_id TEXT UNIQUE,
  checkout_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK ((status = 'creating' AND checkout_url IS NULL) OR (status = 'ready' AND session_id IS NOT NULL AND checkout_url IS NOT NULL))
);

-- `snapshot_json` keeps what was bought and at what price (docs/tienda.md).
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  session_id TEXT UNIQUE,
  payment_intent_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE REFERENCES commerce_idempotency(idempotency_key),
  catalog_release TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  amount_total_minor INTEGER NOT NULL CHECK (amount_total_minor >= 0),
  snapshot_json TEXT NOT NULL,
  payment_status TEXT NOT NULL CHECK (payment_status IN ('pending', 'paid', 'failed', 'expired', 'partially_refunded', 'refunded')),
  fulfillment_status TEXT NOT NULL CHECK (fulfillment_status IN ('awaiting_payment', 'ready', 'manufacturing', 'shipped', 'cancelled', 'inventory_exception')),
  reservation_state TEXT NOT NULL DEFAULT 'unreserved' CHECK (reservation_state IN ('unreserved', 'reserved')),
  refund_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount_minor >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX orders_payment_created ON orders(payment_status, created_at DESC);

CREATE INDEX orders_fulfillment_created ON orders(fulfillment_status, created_at DESC);

CREATE INDEX orders_release ON orders(catalog_release);

-- Units of the products that have a limited number.
CREATE TABLE inventory (
  product_id TEXT PRIMARY KEY,
  on_hand INTEGER NOT NULL CHECK (on_hand >= 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE stock_reservations (
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL REFERENCES inventory(product_id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('held', 'committed', 'released', 'expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

CREATE INDEX reservations_product_state_expiry ON stock_reservations(product_id, status, expires_at);

-- Two buyers cannot take the last unit: the second reservation undoes its whole batch.
CREATE TRIGGER reservations_check_available
BEFORE INSERT ON stock_reservations
WHEN NEW.status = 'held'
BEGIN
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM inventory WHERE product_id = NEW.product_id)
    THEN RAISE(ABORT, 'inventory_not_configured')
  END;
  SELECT CASE
    WHEN (SELECT on_hand FROM inventory WHERE product_id = NEW.product_id) < NEW.quantity + (
      SELECT COALESCE(SUM(quantity), 0)
      FROM stock_reservations
      WHERE product_id = NEW.product_id
        AND status IN ('committed', 'held')
    )
    THEN RAISE(ABORT, 'insufficient_stock')
  END;
END;

CREATE TRIGGER inventory_cannot_reduce_below_commitments
BEFORE UPDATE OF on_hand ON inventory
WHEN NEW.on_hand < (
  SELECT COALESCE(SUM(quantity), 0)
  FROM stock_reservations
  WHERE product_id = OLD.product_id
    AND status IN ('committed', 'held')
)
BEGIN
  SELECT RAISE(ABORT, 'inventory_below_commitments');
END;

-- Attempts per connection, with a keyed hash of the address.
CREATE TABLE rate_limits (
  client_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  updated_at INTEGER NOT NULL
);

CREATE INDEX rate_limits_window ON rate_limits(window_start);

-- Each event of Stripe is applied once.
CREATE TABLE webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  event_created INTEGER NOT NULL,
  body_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processed', 'ignored', 'unmatched')),
  received_at INTEGER NOT NULL,
  processed_at INTEGER
, recovery_json TEXT);

CREATE INDEX webhook_events_status_received ON webhook_events(status, received_at);

-- Pending notices. The key says which one, so an event that repeats does not repeat them.
CREATE TABLE outbox (
  event_key TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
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

CREATE INDEX outbox_due ON outbox(status, next_attempt_at, created_at);

-- The buyer's key to the state of their order: only its hash.
CREATE TABLE order_status_capabilities (
  capability_hash TEXT PRIMARY KEY CHECK (
    length(capability_hash) = 64 AND capability_hash NOT GLOB '*[^0-9a-f]*'
  ),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  idempotency_key TEXT NOT NULL UNIQUE REFERENCES commerce_idempotency(idempotency_key),
  session_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX order_status_capabilities_expiry ON order_status_capabilities(expires_at);

-- What the buyer accepted is never rewritten.
CREATE TRIGGER orders_snapshot_immutable
BEFORE UPDATE OF id, idempotency_key, catalog_release, currency, amount_total_minor, snapshot_json, created_at ON orders
WHEN OLD.id IS NOT NEW.id
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.catalog_release IS NOT NEW.catalog_release
  OR OLD.currency IS NOT NEW.currency
  OR OLD.amount_total_minor IS NOT NEW.amount_total_minor
  OR OLD.snapshot_json IS NOT NEW.snapshot_json
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  SELECT RAISE(ABORT, 'order_snapshot_immutable');
END;

-- Personal data of the order, apart so that it can be erased when its time passes.
CREATE TABLE order_delivery_details (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  source TEXT NOT NULL CHECK (source = 'stripe_checkout'),
  buyer_name TEXT,
  buyer_email TEXT,
  buyer_phone TEXT,
  recipient_name TEXT,
  address_line1 TEXT,
  address_line2 TEXT,
  locality TEXT,
  administrative_area TEXT,
  postal_code TEXT,
  country_code TEXT CHECK (country_code IS NULL OR (length(country_code) = 2 AND country_code NOT GLOB '*[^A-Z]*')),
  updated_at INTEGER NOT NULL
, buyer_business_name TEXT, buyer_tax_id TEXT, buyer_tax_id_type TEXT, recipient_phone TEXT, delivery_notes TEXT);

CREATE INDEX outbox_expired_claims ON outbox(claimed_at, event_key)
  WHERE status = 'processing';

CREATE INDEX outbox_undelivered ON outbox(status, event_key)
  WHERE status != 'delivered';

-- Turns of the periodic tasks.
CREATE TABLE commerce_operation_cursors (
  operation TEXT PRIMARY KEY CHECK (operation IN ('orders', 'unmatched_webhooks', 'expiration')),
  cursor_created_at INTEGER NOT NULL DEFAULT 0,
  cursor_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX outbox_due_notifications ON outbox(next_attempt_at, event_key)
  WHERE status = 'pending';

CREATE INDEX orders_maintenance_rotation ON orders(created_at, id)
  WHERE payment_status IN ('pending', 'failed', 'partially_refunded');

CREATE INDEX webhook_unmatched_rotation ON webhook_events(received_at, event_id)
  WHERE status = 'unmatched' AND recovery_json IS NOT NULL;

-- Tax documents: never changed nor deleted. The number is given in the same INSERT.
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('invoice', 'credit_note')),
  order_id TEXT NOT NULL REFERENCES orders(id),
  reference TEXT NOT NULL,
  series TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  issued_at INTEGER NOT NULL,
  total_minor INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  UNIQUE (order_id, kind, reference),
  UNIQUE (series, number)
);

CREATE TRIGGER invoices_immutable_update
BEFORE UPDATE ON invoices
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER invoices_immutable_delete
BEFORE DELETE ON invoices
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

-- Contacts with their consent.
CREATE TABLE contacts (
  email TEXT PRIMARY KEY,
  name TEXT,
  locale TEXT,
  source TEXT NOT NULL CHECK (source IN ('order', 'form')),
  consent_promotions INTEGER NOT NULL DEFAULT 0 CHECK (consent_promotions IN (0, 1)),
  consent_at INTEGER,
  consent_version TEXT,
  consent_ref TEXT,
  unsubscribed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX contacts_consent ON contacts (consent_promotions, unsubscribed_at, email);

-- Copy of each invoice in Drive.
CREATE TABLE invoice_archive (
  invoice_id INTEGER PRIMARY KEY REFERENCES invoices(id),
  drive_file_id TEXT NOT NULL,
  link TEXT,
  created_at INTEGER NOT NULL
);

-- Quotes sent to a buyer, with their payment link.
CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  submission_id TEXT UNIQUE,
  year INTEGER NOT NULL,
  number INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'paid', 'cancelled')),
  data_json TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
  token_hash TEXT UNIQUE CHECK (token_hash IS NULL OR (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*')),
  order_id TEXT,
  payment_method TEXT CHECK (payment_method IS NULL OR payment_method IN ('card', 'transfer')),
  sent_at INTEGER,
  valid_until INTEGER,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (year, number)
);

CREATE INDEX quotes_updated ON quotes (updated_at);

-- Orders whose documents were already sent by hand.
CREATE TABLE order_documents (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  sent_at INTEGER NOT NULL
);

-- Unfinished purchases of whoever asked to be reminded.
CREATE TABLE checkout_recoveries (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  email TEXT,
  locale TEXT,
  consent_version TEXT NOT NULL,
  consent_at INTEGER NOT NULL,
  delay_seconds INTEGER NOT NULL DEFAULT 0 CHECK (delay_seconds >= 0),
  status TEXT NOT NULL CHECK (status IN ('waiting', 'queued', 'sent', 'skipped')),
  skip_reason TEXT,
  recovery_url TEXT,
  recovery_expires_at INTEGER,
  notified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX checkout_recoveries_email ON checkout_recoveries (email, status, notified_at);

CREATE INDEX checkout_recoveries_retention ON checkout_recoveries (updated_at) WHERE email IS NOT NULL;

INSERT INTO commerce_operation_cursors (operation) VALUES ('expiration'), ('orders'), ('unmatched_webhooks');
