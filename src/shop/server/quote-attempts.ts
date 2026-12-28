import type { CheckoutSession, OrderRow, OrderSnapshot, ShopEnv } from '../types.ts'
import { ShopError, sha256Hex } from './http.ts'
import { ORDER_MARGIN_SECONDS, applyPaymentState } from './orders.ts'
import { expireSession, retrieveSession } from './payment.ts'
import { customerAddress, quoteSnapshot } from './quotes.ts'
import type { QuoteData, QuoteRow, QuotesCatalog, Sale } from './quotes.ts'
import { buyerKeyStatement } from './status.ts'
import { SESSION_MAX_SECONDS, SESSION_MIN_SECONDS } from './stripe.ts'
import { localDate } from './time-zones.ts'

// A quote has one attempt that can be paid, at most: `quotes.order_id`. Whoever replaces it, edits the quote or closes
// it by another route calls closeAttempt() first and then writes with `order_id IS <the one it closed>`, so an attempt
// opened in between makes that write fail. The logic is SanSoul's (14.52.1).

const CHARGED = ['paid', 'partially_refunded', 'refunded']
export const isCharged = (status: string | null | undefined) => CHARGED.includes(status ?? '')

// Returns only when the attempt can no longer be paid. Otherwise:
// - quote_payment_received: Stripe already charged it (the order is updated here);
// - quote_payment_processing: a bank payment is on its way;
// - quote_payment_unknown: Stripe did not confirm it.
export async function closeAttempt (db: D1Database, env: ShopEnv, orderId: string | null, now: number): Promise<void> {
  if (!orderId) return
  // Twice: a page may be stored between reading and discarding.
  for (let round = 0; round < 2; round++) {
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<OrderRow>()
    if (!order) return
    if (isCharged(order.payment_status)) throw new ShopError('quote_payment_received', 409)
    if (order.session_closed_at) return
    if (order.session_id) return closeSession(db, env, order, now)
    if (order.payment_status === 'expired' || await discardAttempt(db, order.id, now)) return
  }
  throw new ShopError('quote_payment_unknown', 503)
}

// Without a stored page nobody has received its address: it is handed out only after storing it and checking that the
// order was not closed here.
export async function discardAttempt (db: D1Database, orderId: string, now: number): Promise<boolean> {
  const result = await db.prepare("UPDATE orders SET payment_status = 'expired', updated_at = ? WHERE id = ? AND session_id IS NULL AND payment_status IN ('pending', 'failed')").bind(now, orderId).run()
  return result.meta.changes === 1
}

// Stripe does not know the page: the shop changed to another account. It repeats its events for three days, so a page
// that ended a week ago without a trace of a payment was not paid.
const FORGOTTEN_AFTER_SECONDS = 7 * 24 * 60 * 60
const isForgotten = (order: OrderRow, error: unknown, now: number) => error instanceof ShopError && error.providerStatus === 404 &&
  order.payment_status === 'expired' && !order.payment_intent_id && order.expires_at < now - FORGOTTEN_AFTER_SECONDS

// The state in the database is not enough: a declined card leaves the page open, and a late event leaves a paid order
// as pending or expired.
async function closeSession (db: D1Database, env: ShopEnv, order: OrderRow, now: number): Promise<void> {
  const live = env.COMMERCE_ENV === 'live'
  const id = order.session_id!
  // Of before the shop went live: it cannot charge anything.
  if (live && id.startsWith('cs_test_')) return
  let session: Awaited<ReturnType<typeof retrieveSession>>
  try {
    session = await retrieveSession(env, id)
    if (session.sessionStatus === 'open') {
      // Without an answer, or with a refusal (paid meanwhile), only its state tells.
      await expireSession(env, id).catch(() => false)
      session = await retrieveSession(env, id)
    }
  } catch (error) {
    if (isForgotten(order, error, now)) return
    throw new ShopError('quote_payment_unknown', 503)
  }
  const snapshot = JSON.parse(order.snapshot_json) as OrderSnapshot
  if (session.sessionStatus === 'open' || !isOwn(session, snapshot, live)) throw new ShopError('quote_payment_unknown', 503)
  if (session.paymentStatus !== 'unpaid') {
    await applyPaymentState(db, order, { state: 'paid', sessionId: id, paymentIntentId: session.paymentIntentId, deliveryDetails: session.deliveryDetails }, now)
    throw new ShopError('quote_payment_received', 409)
  }
  // Finished without having charged: a bank payment. Its event, or settle.ts, says how it ends.
  if (session.sessionStatus === 'complete') throw new ShopError('quote_payment_processing', 409)
  await applyPaymentState(db, order, { state: 'expired', sessionId: id }, now)
}

const isOwn = (session: CheckoutSession, snapshot: OrderSnapshot, live: boolean) => session.clientReferenceId === snapshot.orderId && session.amountTotal === snapshot.totalMinor && session.currency === snapshot.currency && session.livemode === live

// The day printed on the quote is good until it ends.
export const isExpired = ({ valid_until: until }: Pick<QuoteRow, 'valid_until'>, timezone: string, now: number) => !until || localDate(until, timezone) < localDate(now, timezone)

export interface QuoteWithAttempt extends QuoteRow {
  order_session_id: string | null
  order_snapshot: string | null
  attempt_key: string | null
  attempt_status: 'creating' | 'ready' | null
  checkout_url: string | null
  attempt_expires_at: number | null
}

export async function quoteByToken (db: D1Database, token: string): Promise<QuoteWithAttempt | null> {
  return db.prepare(`
    SELECT q.*, o.payment_status AS order_payment_status, o.session_id AS order_session_id, o.snapshot_json AS order_snapshot,
      i.idempotency_key AS attempt_key, i.status AS attempt_status, i.checkout_url, i.expires_at AS attempt_expires_at
    FROM quotes q LEFT JOIN orders o ON o.id = q.order_id LEFT JOIN commerce_idempotency i ON i.order_id = o.id
    WHERE q.token_hash = ?
  `).bind(await sha256Hex(token)).first<QuoteWithAttempt>()
}

export interface Attempt { snapshot: OrderSnapshot, key: string, checkoutUrl: string | null }

// The attempt of this version, while it is good. Without a page yet, it is asked for again with the same key.
export function reusableAttempt (row: QuoteWithAttempt, env: ShopEnv, now: number): Attempt | null {
  if (row.order_payment_status !== 'pending' || !row.order_snapshot || !row.attempt_key) return null
  const snapshot = JSON.parse(row.order_snapshot) as OrderSnapshot
  if (snapshot.quote?.version !== row.version || snapshot.paymentMethod !== 'card' || Boolean(snapshot.test) !== (env.COMMERCE_ENV !== 'live')) return null
  const attempt = { snapshot, key: row.attempt_key }
  if (row.order_session_id) return row.attempt_status === 'ready' && row.checkout_url && row.attempt_expires_at! > now + 60 ? { ...attempt, checkoutUrl: row.checkout_url } : null
  return snapshot.sessionExpiresAt - now >= SESSION_MIN_SECONDS + 30 ? { ...attempt, checkoutUrl: null } : null
}

// The order of a quote, only if the quote is still as it was read (`where`, over `quotes`). Everything after the first
// row depends on it.
async function saleStatements (db: D1Database, env: ShopEnv, snapshot: OrderSnapshot, { customer }: QuoteData, expiresAt: number, where: string, args: unknown[]): Promise<D1PreparedStatement[]> {
  const { orderId, idempotencyKey: key, createdAt: now } = snapshot
  const json = JSON.stringify(snapshot)
  return [
    db.prepare(`
      INSERT INTO commerce_idempotency (idempotency_key, request_hash, order_id, snapshot_json, status, created_at, updated_at, expires_at)
      SELECT ?, ?, ?, ?, 'creating', ?, ?, ? WHERE EXISTS (SELECT 1 FROM quotes WHERE id = ? AND ${where})
    `).bind(key, `quote-${snapshot.paymentMethod}`, orderId, json, now, now, snapshot.sessionExpiresAt, snapshot.quote!.id, ...args),
    db.prepare(`
      INSERT INTO orders (id, idempotency_key, catalog_release, currency, amount_total_minor, snapshot_json, payment_status, fulfillment_status, reservation_state, created_at, updated_at, expires_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'pending', 'awaiting_payment', 'unreserved', ?7, ?7, ?8 WHERE EXISTS (SELECT 1 FROM commerce_idempotency WHERE idempotency_key = ?2)
    `).bind(orderId, key, snapshot.catalogRelease, snapshot.currency, snapshot.totalMinor, json, now, expiresAt),
    // The company of the quote, for its invoice: Stripe's page does not ask for it.
    ...(customer.taxId
      ? [db.prepare('INSERT INTO order_billing (order_id, tax_id, name, address_json, created_at) SELECT id, ?, ?, ?, ? FROM orders WHERE id = ?').bind(customer.taxId, customer.businessName || customer.name, JSON.stringify(customerAddress(customer)), now, orderId)]
      : []),
    await buyerKeyStatement(db, env, orderId, key, now)
  ]
}

const newSale = (method: Sale['method'], now: number, sessionExpiresAt: number, rest: Pick<Sale, 'termsAccepted' | 'paymentText'>): Sale => {
  const orderId = crypto.randomUUID()
  return { orderId, key: `quote-${orderId}`, now, method, sessionExpiresAt, ...rest }
}

// The order exists only if the quote still points to the attempt that was read (and closed), and the same batch makes
// it point to this one. Null when another request got there first.
export async function createAttempt (db: D1Database, env: ShopEnv, catalog: QuotesCatalog, row: QuoteRow, data: QuoteData, termsAccepted: boolean, now: number): Promise<Attempt | null> {
  // Not beyond the day it expires, though Stripe's page lasts half an hour at least.
  const wanted = Math.min(now + catalog.checkout.sessionSeconds + 120, now + SESSION_MAX_SECONDS - 60, row.valid_until!)
  const sale = newSale('card', now, Math.max(wanted, now + SESSION_MIN_SECONDS + 120), { termsAccepted })
  const snapshot = quoteSnapshot(row, data, catalog, env, sale)
  const statements = await saleStatements(db, env, snapshot, data, sale.sessionExpiresAt + ORDER_MARGIN_SECONDS, "status = 'sent' AND version = ? AND order_id IS ?", [row.version, row.order_id])
  const results = await db.batch([
    ...statements,
    // Not `updated_at`: for the panel the quote is still the same.
    db.prepare('UPDATE quotes SET order_id = ?1 WHERE id = ?2 AND EXISTS (SELECT 1 FROM orders WHERE id = ?1)').bind(sale.orderId, row.id)
  ])
  return results.at(-1)!.meta.changes ? { snapshot, key: sale.key, checkoutUrl: null } : null
}

// The statements of a sale paid by transfer. The payment itself is added by whoever calls.
export async function transferSale (db: D1Database, env: ShopEnv, catalog: QuotesCatalog, row: QuoteRow, data: QuoteData, paymentText: string, now: number): Promise<{ snapshot: OrderSnapshot, statements: D1PreparedStatement[] }> {
  const snapshot = quoteSnapshot(row, data, catalog, env, newSale('transfer', now, now, { termsAccepted: false, paymentText }))
  return { snapshot, statements: await saleStatements(db, env, snapshot, data, now, "status IN ('draft', 'sent') AND data_json = ? AND order_id IS ?", [row.data_json, row.order_id]) }
}
