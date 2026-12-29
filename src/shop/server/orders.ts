import type { CheckoutSession, OrderRow, OrderSnapshot, PaymentTarget, PostalScope } from '../types.ts'
import { trackedItems } from './catalog.ts'
import { contactStatements } from './contacts.ts'
import { ShopError } from './http.ts'
import { reminderStatements } from './recovery.ts'
import { INTENT_ID, SESSION_ID } from './stripe.ts'
import { postalCodeSql } from './totals.ts'

// Mark of the event being applied. It exists only inside the atomic batch: the last statement replaces it.
export const WEBHOOK_CLAIMED_AT = -1
// Bank debits confirm days after the buyer finishes; the units stay reserved meanwhile.
export const DELAYED_PAYMENT_SECONDS = 14 * 24 * 60 * 60
const EXPIRY_BATCH = 20
// The order outlives its payment page a little, so an event on the limit still finds it open.
export const ORDER_MARGIN_SECONDS = 5 * 60

const PREFIX = /^[0-9]{1,5}$/
const HAS_ADDRESS = 'EXISTS (SELECT 1 FROM order_delivery_details AS details WHERE details.order_id = orders.id AND details.country_code IS NOT NULL)'
// One JSON parameter for the whole list: D1 admits 100 parameters per query and a shop may name 200 prefixes.
const STARTS_WITH_ANY = 'EXISTS (SELECT 1 FROM json_each(?) AS prefix WHERE substr(details.postal_code, 1, length(prefix.value)) = prefix.value)'

// Part of the money went back. If it was decided in the panel, it says for which items and the rest is still
// to be sent; from Stripe nobody said it, so the shop has to look.
const OWN_REFUND = "EXISTS (SELECT 1 FROM refunds WHERE refunds.order_id = orders.id AND refunds.status <> 'failed' AND refunds.refunded_before_minor + refunds.amount_minor = ?3)"
const HAS_BUYER_EMAIL = 'EXISTS (SELECT 1 FROM order_delivery_details AS details WHERE details.order_id = orders.id AND details.buyer_email IS NOT NULL)'

export interface Notice {
  key: string
  type: string
  // Condition over `orders` for the notice to exist, and its parameters.
  when: string
  args?: unknown[]
}

// A pending notice for the shop or the buyer. Its key is unique, so repeating an event never repeats it.
export function noticeStatement (db: D1Database, orderId: string, notice: Notice, now: number, guard = '', guardArgs: unknown[] = []): D1PreparedStatement {
  return db.prepare(`
    INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
    SELECT ?, id, ?, ?, 'pending', 0, ?, ?, ?
    FROM orders WHERE id = ? AND ${notice.when}${guard}
  `).bind(notice.key, notice.type, JSON.stringify({ eventKey: notice.key, orderId, eventType: notice.type }), now, now, now, orderId, ...(notice.args ?? []), ...guardArgs)
}

// The invoice of a sale the engine invoices, once nothing is left to review in it.
export const invoiceNotice = (orderId: string): Notice => ({
  key: `${orderId}:invoice.issue`,
  type: 'invoice.issue',
  when: "payment_status IN ('paid', 'partially_refunded') AND fulfillment_status = 'ready' AND snapshot_json ->> '$.invoicing' = 'own'"
})

const inventoryNotice = (orderId: string): Notice => ({
  key: `${orderId}:payment.inventory_exception`,
  type: 'payment.inventory_exception',
  // An address outside the zone already has its own notice.
  when: `payment_status IN ('paid', 'partially_refunded') AND fulfillment_status = 'inventory_exception'
      AND NOT EXISTS (SELECT 1 FROM outbox AS review WHERE review.order_id = orders.id AND review.event_type = 'payment.destination_review')`
})

// A paid order can be prepared only with an address where its price was calculated: same country, valid
// postal code, inside its zone. It is evaluated in SQL inside the payment batch, after storing the
// address, so the order in which Stripe's events arrive cannot skip it:
// - no address yet: paid, but waiting for it (payment.awaiting_address); a later event completes it;
// - an address elsewhere: held for the shop to review (payment.destination_review). With the price of a carrier,
//   elsewhere is any other postal code.
function destinationStatements (db: D1Database, orderId: string, scope: PostalScope | undefined, now: number, guard: string, guardArgs: unknown[]): D1PreparedStatement[] {
  if (!scope || !/^[A-Z]{2}$/.test(scope.country || '') || !Array.isArray(scope.excludedPostalPrefixes)) return []
  const list = (value: unknown[]) => JSON.stringify(value.filter(prefix => typeof prefix === 'string' && PREFIX.test(prefix)))
  // A zone also requires one of its own prefixes; a malformed list matches nothing.
  const included = Array.isArray(scope.includedPostalPrefixes) ? list(scope.includedPostalPrefixes) : null
  const eligible = `EXISTS (
    SELECT 1 FROM order_delivery_details AS details
    WHERE details.order_id = orders.id AND details.country_code = ? AND details.postal_code IS NOT NULL
      AND ${scope.anyPostalCode === true ? '1' : postalCodeSql(scope.country, 'details.postal_code')}
      AND NOT ${STARTS_WITH_ANY}
      ${included === null ? '' : `AND ${STARTS_WITH_ANY}`}
      ${scope.exactPostalCode ? 'AND details.postal_code = (SELECT postal_code FROM order_rates WHERE order_rates.order_id = orders.id)' : ''}
  )`
  const args = [scope.country, list(scope.excludedPostalPrefixes), ...(included === null ? [] : [included])]
  const elsewhere = `${HAS_ADDRESS} AND NOT ${eligible}`
  return [
    db.prepare(`
      UPDATE orders SET fulfillment_status = 'inventory_exception', updated_at = ?
      WHERE id = ? AND payment_status = 'paid' AND fulfillment_status IN ('awaiting_payment', 'ready') AND ${elsewhere}${guard}
    `).bind(now, orderId, ...args, ...guardArgs),
    db.prepare(`
      UPDATE orders SET fulfillment_status = 'awaiting_payment', updated_at = ?
      WHERE id = ? AND payment_status = 'paid' AND fulfillment_status = 'ready' AND NOT ${HAS_ADDRESS}${guard}
    `).bind(now, orderId, ...guardArgs),
    noticeStatement(db, orderId, {
      key: `${orderId}:payment.destination_review`,
      type: 'payment.destination_review',
      when: `payment_status IN ('paid', 'partially_refunded') AND fulfillment_status = 'inventory_exception' AND ${elsewhere}`,
      args
    }, now, guard, guardArgs),
    noticeStatement(db, orderId, {
      key: `${orderId}:payment.awaiting_address`,
      type: 'payment.awaiting_address',
      when: `payment_status = 'paid' AND fulfillment_status = 'awaiting_payment' AND NOT ${HAS_ADDRESS}`
    }, now, guard, guardArgs)
  ]
}

function deliveryStatement (db: D1Database, orderId: string, target: PaymentTarget, now: number, guard: string, guardArgs: unknown[]): D1PreparedStatement {
  const details = target.deliveryDetails!
  const columns = {
    buyer_name: details.buyerName,
    buyer_email: details.buyerEmail,
    buyer_phone: details.buyerPhone,
    recipient_name: details.recipientName,
    address_line1: details.line1,
    address_line2: details.line2,
    locality: details.city,
    administrative_area: details.state,
    postal_code: details.postalCode,
    country_code: details.countryCode,
    buyer_business_name: details.businessName,
    buyer_tax_id: details.taxId,
    buyer_tax_id_type: details.taxIdType,
    recipient_phone: details.recipientPhone,
    delivery_notes: details.deliveryNotes,
    id_document: details.idDocument
  }
  const names = Object.keys(columns)
  // The company is the one written in the cart, whose tax ID was checked and priced.
  const billing: Record<string, string> = { buyer_business_name: 'name', buyer_tax_id: 'tax_id' }
  const value = (name: string) => Object.hasOwn(billing, name) ? `COALESCE((SELECT ${billing[name]} FROM order_billing WHERE order_billing.order_id = orders.id), ?)` : '?'
  return db.prepare(`
    INSERT INTO order_delivery_details (order_id, source, ${names.join(', ')}, updated_at)
    SELECT id, 'stripe_checkout', ${names.map(value).join(', ')}, ?
    FROM orders WHERE id = ?${guard}
    ON CONFLICT(order_id) DO UPDATE SET
      ${names.map(name => `${name} = COALESCE(excluded.${name}, order_delivery_details.${name})`).join(',\n      ')},
      updated_at = excluded.updated_at
  `).bind(...Object.values(columns).map(value => value ?? null), now, orderId, ...guardArgs)
}

// Everything one payment event changes, as statements of a single batch. States only move forward: an
// event that arrives late or twice finds nothing to do. `eventId` ties each statement to the claim of
// that event, so of two simultaneous deliveries only one writes.
export function paymentStatements (db: D1Database, order: Pick<OrderRow, 'id' | 'snapshot_json'>, target: PaymentTarget, now: number, eventId: string | null = null): D1PreparedStatement[] {
  const snapshot = JSON.parse(order.snapshot_json) as OrderSnapshot
  const refundAmount = target.state === 'refund' ? target.refundAmount! : null
  const intentId = typeof target.paymentIntentId === 'string' && INTENT_ID.test(target.paymentIntentId) ? target.paymentIntentId : null
  const sessionId = typeof target.sessionId === 'string' && SESSION_ID.test(target.sessionId) ? target.sessionId : null
  const guard = eventId
    ? ` AND EXISTS (SELECT 1 FROM webhook_events WHERE event_id = ? AND status = 'processed' AND processed_at = ${WEBHOOK_CLAIMED_AT})`
    : ''
  const guardArgs = eventId ? [eventId] : []
  const closed = target.sessionClosed ?? (target.state === 'expired' && sessionId !== null)
  const statements: D1PreparedStatement[] = []
  const notice = (value: Notice) => statements.push(noticeStatement(db, order.id, value, now, guard, guardArgs))

  // Before the payment, so the address check sees it.
  if (target.deliveryDetails) {
    statements.push(
      deliveryStatement(db, order.id, target, now, guard, guardArgs),
      // An invoice that was waiting for them, even if it had stopped trying.
      db.prepare(`
        UPDATE outbox SET next_attempt_at = ?1, attempts = 0, updated_at = ?1
        WHERE event_key >= ?2 || ':invoice.' AND event_key < ?2 || ':invoice/' AND status = 'pending' AND last_error = 'buyer_unknown'
      `).bind(now, order.id)
    )
  }

  statements.push(db.prepare(`
    UPDATE orders SET
      session_id = COALESCE(session_id, ?1),
      payment_intent_id = COALESCE(payment_intent_id, ?2),
      refund_amount_minor = CASE WHEN ?3 IS NULL THEN refund_amount_minor ELSE MAX(refund_amount_minor, ?3) END,
      payment_status = CASE
        WHEN ?4 = 'refund' THEN CASE WHEN MAX(refund_amount_minor, ?3) >= amount_total_minor THEN 'refunded' ELSE 'partially_refunded' END
        WHEN ?4 = 'paid' THEN CASE WHEN payment_status IN ('refunded', 'partially_refunded') THEN payment_status ELSE 'paid' END
        WHEN ?4 IN ('failed', 'expired') AND payment_status = 'pending' THEN ?4
        ELSE payment_status
      END,
      fulfillment_status = CASE
        WHEN ?4 = 'refund' AND MAX(refund_amount_minor, ?3) >= amount_total_minor AND fulfillment_status IN ('awaiting_payment', 'ready', 'manufacturing', 'inventory_exception') THEN 'cancelled'
        WHEN payment_status = 'partially_refunded' AND fulfillment_status = 'awaiting_payment' THEN 'inventory_exception'
        WHEN ?4 = 'refund' AND ?3 > refund_amount_minor AND ?3 < amount_total_minor AND fulfillment_status IN ('awaiting_payment', 'ready') AND NOT ${OWN_REFUND} THEN 'inventory_exception'
        WHEN ?4 = 'paid' AND payment_status NOT IN ('refunded', 'partially_refunded') AND fulfillment_status = 'awaiting_payment' THEN
          CASE WHEN (SELECT COUNT(*) FROM stock_reservations WHERE order_id = orders.id AND status IN ('held', 'committed')) >= ?5 THEN 'ready' ELSE 'inventory_exception' END
        ELSE fulfillment_status
      END,
      session_closed_at = CASE WHEN ?8 THEN COALESCE(session_closed_at, ?6) ELSE session_closed_at END,
      updated_at = ?6
    WHERE id = ?7${guard.replace('?', '?9')}
  `).bind(sessionId, intentId, refundAmount, target.state, trackedItems(snapshot).length, now, order.id, closed ? 1 : 0, ...guardArgs))

  statements.push(...destinationStatements(db, order.id, snapshot.totals?.destination, now, guard, guardArgs))

  if (sessionId) {
    statements.push(db.prepare(`
      UPDATE order_status_capabilities SET session_id = COALESCE(session_id, ?), updated_at = ?
      WHERE order_id = ? AND (session_id IS NULL OR session_id = ?)${guard}
    `).bind(sessionId, now, order.id, sessionId, ...guardArgs))
  }

  if (target.state === 'paid') {
    statements.push(db.prepare(`
      UPDATE stock_reservations SET status = 'committed', updated_at = ?
      WHERE order_id = ? AND status = 'held'
        AND EXISTS (SELECT 1 FROM orders WHERE id = stock_reservations.order_id AND payment_status = 'paid' AND fulfillment_status = 'ready')${guard}
    `).bind(now, order.id, ...guardArgs))
    notice({ key: `${order.id}:payment.paid`, type: 'payment.paid', when: "payment_status = 'paid' AND fulfillment_status = 'ready'" })
    if (snapshot.invoicing === 'own') notice(invoiceNotice(order.id))
    // The first payment closes the quote, whichever attempt it was, also when its refund arrived before.
    if (snapshot.quote) {
      statements.push(db.prepare(`
        UPDATE quotes SET status = 'paid', order_id = ?1, payment_method = ?2, paid_at = ?3, updated_at = ?3
        WHERE id = ?4 AND status <> 'paid' AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND payment_status IN ('paid', 'partially_refunded', 'refunded'))${guard.replace('?', '?5')}
      `).bind(order.id, snapshot.paymentMethod ?? 'card', now, snapshot.quote.id, ...guardArgs))
    }
    if (snapshot.audience?.consent) statements.push(...contactStatements(db, order.id, snapshot, now, guard, guardArgs))
    // Once their address is known, which may come in a later event.
    notice({ key: `${order.id}:buyer.confirmation`, type: 'buyer.confirmation', when: `payment_status = 'paid' AND ${HAS_BUYER_EMAIL}` })
  } else if (target.state === 'pending' && sessionId) {
    // Finished on Stripe's page but not charged yet: the order must outlive the session.
    for (const table of ['orders', 'stock_reservations']) {
      statements.push(db.prepare(`
        UPDATE ${table} SET expires_at = MAX(expires_at, ?), updated_at = ?
        WHERE ${table === 'orders' ? "id = ? AND payment_status = 'pending'" : "order_id = ? AND status = 'held'"}${guard}
      `).bind(now + DELAYED_PAYMENT_SECONDS, now, order.id, ...guardArgs))
    }
  } else if (target.state === 'failed' || target.state === 'expired') {
    statements.push(db.prepare(`
      UPDATE stock_reservations SET status = ?, updated_at = ?
      WHERE order_id = ? AND status = 'held'
        AND EXISTS (SELECT 1 FROM orders WHERE id = stock_reservations.order_id AND payment_status = ?)${guard}
    `).bind(target.state === 'expired' ? 'expired' : 'released', now, order.id, target.state, ...guardArgs))
    if (target.state === 'expired' && closed && snapshot.recovery) statements.push(...reminderStatements(db, order.id, now, guard, guardArgs))
  } else if (target.state === 'refund') {
    const key = `${order.id}:payment.refund:${refundAmount}`
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT ?1, id,
        CASE WHEN refund_amount_minor >= amount_total_minor THEN 'payment.refunded' ELSE 'payment.partially_refunded' END,
        json_object(
          'eventKey', ?1,
          'orderId', id,
          'eventType', CASE WHEN refund_amount_minor >= amount_total_minor THEN 'payment.refunded' ELSE 'payment.partially_refunded' END,
          'refundAmountMinor', refund_amount_minor
        ), 'pending', 0, ?2, ?2, ?2
      FROM orders WHERE id = ?3 AND refund_amount_minor = ?4${guard.replace('?', '?5')}
    `).bind(key, now, order.id, refundAmount, ...guardArgs))
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT ?1, id, 'buyer.refund', json_object('eventKey', ?1, 'orderId', id, 'eventType', 'buyer.refund', 'refundAmountMinor', refund_amount_minor), 'pending', 0, ?2, ?2, ?2
      FROM orders WHERE id = ?3 AND refund_amount_minor = ?4 AND ${HAS_BUYER_EMAIL}${guard.replace('?', '?5')}
    `).bind(`${order.id}:buyer.refund:${refundAmount}`, now, order.id, refundAmount, ...guardArgs))
    // The credit note, if the engine invoices this sale or already did.
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT ?1, id, 'invoice.credit', json_object('refundAmountMinor', refund_amount_minor), 'pending', 0, ?2, ?2, ?2
      FROM orders WHERE id = ?3 AND refund_amount_minor = ?4
        AND (snapshot_json ->> '$.invoicing' = 'own' OR EXISTS (SELECT 1 FROM invoices WHERE order_id = orders.id AND reference = 'order'))${guard.replace('?', '?5')}
    `).bind(`${order.id}:invoice.credit:${refundAmount}`, now, order.id, refundAmount, ...guardArgs))
    // A full refund cancels an order not shipped yet and gives its units back; a shipped one keeps them.
    statements.push(db.prepare(`
      UPDATE stock_reservations SET status = 'released', updated_at = ?
      WHERE order_id = ? AND status IN ('held', 'committed')
        AND EXISTS (SELECT 1 FROM orders WHERE id = stock_reservations.order_id AND payment_status = 'refunded' AND fulfillment_status = 'cancelled')${guard}
    `).bind(now, order.id, ...guardArgs))
  }
  notice(inventoryNotice(order.id))
  return statements
}

export async function applyPaymentState (db: D1Database, order: Pick<OrderRow, 'id' | 'snapshot_json'>, target: PaymentTarget, now: number): Promise<void> {
  await db.batch(paymentStatements(db, order, target, now))
}

// What Stripe answered must be the payment of this order: same identity, amount, currency and mode.
export function assertSession (session: CheckoutSession, snapshot: Pick<OrderSnapshot, 'orderId' | 'totalMinor' | 'currency'>, live: boolean): void {
  if (session.amountTotal !== snapshot.totalMinor || session.currency !== snapshot.currency || session.livemode !== live ||
    session.clientReferenceId !== snapshot.orderId || session.commerceOrderId !== snapshot.orderId) throw new ShopError('payment_session_mismatch', 502)
}

// Ties the session to the order and to its reservations. Returns whether Stripe had already closed it.
export async function persistCheckoutSession (db: D1Database, key: string, snapshot: OrderSnapshot, session: CheckoutSession, now: number): Promise<boolean> {
  const expired = session.sessionStatus === 'expired' || session.expiresAt <= now
  const status = expired ? 'creating' : 'ready'
  const url = expired ? null : session.url
  const own = '(session_id IS NULL OR session_id = ?)'
  const results = await db.batch<Record<string, unknown>>([
    db.prepare(`
      UPDATE commerce_idempotency SET status = ?, session_id = ?, checkout_url = ?, updated_at = ?, expires_at = ?
      WHERE idempotency_key = ? AND order_id = ? AND ${own}
    `).bind(status, session.id, url, now, session.expiresAt, key, snapshot.orderId, session.id),
    db.prepare(`
      UPDATE orders SET session_id = ?, payment_intent_id = COALESCE(payment_intent_id, ?), updated_at = ?, expires_at = MAX(expires_at, ?)
      WHERE id = ? AND ${own}
    `).bind(session.id, session.paymentIntentId, now, session.expiresAt + ORDER_MARGIN_SECONDS, snapshot.orderId, session.id),
    db.prepare(`
      UPDATE order_status_capabilities SET session_id = ?, updated_at = ?
      WHERE order_id = ? AND idempotency_key = ? AND ${own}
    `).bind(session.id, now, snapshot.orderId, key, session.id),
    db.prepare("UPDATE stock_reservations SET expires_at = MAX(expires_at, ?), updated_at = ? WHERE order_id = ? AND status = 'held'")
      .bind(session.expiresAt + ORDER_MARGIN_SECONDS, now, snapshot.orderId),
    // Read back before sending anybody to pay: a payment without its order would be money without a sale.
    db.prepare(`
      SELECT i.status, i.checkout_url, i.session_id AS attempt_session, o.session_id AS order_session, o.amount_total_minor, o.currency, c.session_id AS buyer_session
      FROM commerce_idempotency i JOIN orders o ON o.id = i.order_id LEFT JOIN order_status_capabilities c ON c.order_id = o.id
      WHERE i.idempotency_key = ? AND o.id = ?
    `).bind(key, snapshot.orderId)
  ])
  const row = results.at(-1)!.results[0]
  if (!row || row.status !== status || row.checkout_url !== url || row.attempt_session !== session.id || row.order_session !== session.id ||
    row.buyer_session !== session.id || row.amount_total_minor !== session.amountTotal || row.currency !== session.currency) throw new ShopError('checkout_persistence_failed', 503)
  return expired
}

// Orders whose payment page was never handed out: nobody can have paid them, so the clock is enough to give
// their units back. The ones with a page are asked to Stripe (settle.ts). Before each purchase and in the cron.
export async function expirePendingCheckouts (db: D1Database, now: number): Promise<number> {
  const due = await dueStatement(db, now).all<{ id: string }>()
  await expireOrders(db, due.results, now)
  return due.results.length
}

// The index leads to the pending ones, never through the shop's history.
export function dueStatement (db: D1Database, now: number): D1PreparedStatement {
  return db.prepare(`
    SELECT id FROM orders INDEXED BY orders_payment_created
    WHERE payment_status = 'pending' AND session_id IS NULL AND expires_at <= ?
    ORDER BY created_at, id LIMIT ${EXPIRY_BATCH}
  `).bind(now)
}

export async function expireOrders (db: D1Database, due: Array<{ id: string }>, now: number): Promise<void> {
  if (!due.length) return
  const ids = JSON.stringify(due.map(row => row.id))
  await db.batch([
    // Asked again when writing: a payment may have arrived in between.
    db.prepare("UPDATE orders SET payment_status = 'expired', updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND payment_status = 'pending' AND session_id IS NULL AND expires_at <= ?")
      .bind(now, ids, now),
    db.prepare(`
      UPDATE stock_reservations SET status = 'expired', updated_at = ?
      WHERE order_id IN (SELECT value FROM json_each(?)) AND status = 'held'
        AND EXISTS (SELECT 1 FROM orders WHERE id = stock_reservations.order_id AND payment_status = 'expired')
    `).bind(now, ids)
  ])
}
