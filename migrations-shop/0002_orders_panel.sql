-- Orders panel: refunds by item and shipments. Only adds to the base of 0001. Times in seconds.

-- One decision of whoever sells. It is written before asking Stripe, and its id is also the idempotency
-- key there: pressing twice, or again after a cut, is the same refund.
CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  -- What the order had returned when it was decided; with `amount_minor`, the total it reaches.
  refunded_before_minor INTEGER NOT NULL CHECK (refunded_before_minor >= 0),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  status TEXT NOT NULL CHECK (status IN ('requested', 'done', 'failed')),
  provider_ref TEXT UNIQUE,
  reason TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Two at once would each be calculated without the other.
CREATE UNIQUE INDEX refunds_one_open ON refunds(order_id) WHERE status = 'requested';

CREATE INDEX refunds_by_order ON refunds(order_id, created_at);

-- What each refund gave back. `item` is a product, `shipping`, or `unassigned` when part of the money was
-- returned from Stripe and nobody said for what.
CREATE TABLE refund_items (
  refund_id TEXT NOT NULL REFERENCES refunds(id),
  item TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  PRIMARY KEY (refund_id, item)
);

CREATE TABLE order_shipments (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  carrier TEXT,
  -- A link or a code.
  tracking TEXT,
  shipped_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The panel lists from the newest, whatever their state.
CREATE INDEX orders_newest ON orders(created_at DESC, id DESC);
