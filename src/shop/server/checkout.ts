import { clientIp } from '../../server/edge/proxy.ts'
import type { Catalog, OrderRow, OrderSnapshot, ShopEnv } from '../types.ts'
import { requireOpenShop } from './approval.ts'
import { trackedItems } from './catalog.ts'
import { ShopError, errorResponse, jsonResponse, methodNotAllowed, readJsonBody, requireDatabase, requireSameOrigin, sha256Hex } from './http.ts'
import { ORDER_MARGIN_SECONDS, applyPaymentState, dueStatement, expireOrders, persistCheckoutSession } from './orders.ts'
import { createSession } from './payment.ts'
import { normalizeCheckoutRequest, quoteOrder } from './quote.ts'
import type { CheckoutRequest } from './quote.ts'
import { hmacSha256Hex } from './signature.ts'
import { buyerCookie, buyerKeyStatement } from './status.ts'
import { SESSION_MAX_SECONDS, SESSION_MIN_SECONDS } from './stripe.ts'
import { publicQuote, zoneOf } from './totals.ts'

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/
export const RATE_LIMIT = 20
export const RATE_WINDOW_SECONDS = 600
// Stripe counts from its own clock, a moment after ours.
const SESSION_GRACE_SECONDS = 2 * 60

interface Attempt {
  request_hash: string
  order_id: string
  snapshot_json: string
  status: 'creating' | 'ready'
  checkout_url: string | null
  expires_at: number
  payment_status: OrderRow['payment_status'] | null
}

// Attempts per connection. Only a keyed hash of the address is stored. Over the limit it writes nothing and
// returns no row: insisting does not spend the day's writes of the database.
async function rateLimitStatement (db: D1Database, request: Request, env: ShopEnv, now: number): Promise<D1PreparedStatement> {
  const salt = env.COMMERCE_RATE_LIMIT_SALT
  const ip = await clientIp(request, env)
  if (typeof salt !== 'string' || salt.length < 32 || (!ip && env.COMMERCE_ENV !== 'test')) throw new ShopError('rate_limit_unavailable', 503)
  const window = Math.floor(now / RATE_WINDOW_SECONDS) * RATE_WINDOW_SECONDS
  return db.prepare(`
    INSERT INTO rate_limits (client_key, window_start, request_count, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(client_key) DO UPDATE SET
      request_count = CASE WHEN window_start < excluded.window_start THEN 1 ELSE request_count + 1 END,
      window_start = MAX(window_start, excluded.window_start),
      updated_at = excluded.updated_at
    WHERE window_start < excluded.window_start OR request_count < ${RATE_LIMIT}
    RETURNING request_count
  `).bind(await hmacSha256Hex(ip || 'local', salt), window, now)
}

const attemptStatement = (db: D1Database, key: string) => db.prepare(`
  SELECT i.*, o.payment_status FROM commerce_idempotency i LEFT JOIN orders o ON o.id = i.order_id WHERE i.idempotency_key = ?
`).bind(key)

function newSnapshot (catalog: Catalog, env: ShopEnv, body: CheckoutRequest, key: string, now: number): OrderSnapshot | Response {
  const { checkout } = catalog
  if (checkout.termsRequired && !body.termsAccepted) throw new ShopError('terms_required')
  const { snapshot, totals } = quoteOrder(catalog, body.items, body.destination, crypto.randomUUID(), now, body.locale ?? catalog.defaultLocale)
  if (totals.policyVersion !== body.quote.policy_version || totals.totalMinor !== body.quote.total_minor) {
    return jsonResponse({ error: 'quote_changed', quote: publicQuote(totals) }, 409)
  }
  return {
    ...snapshot,
    totalMinor: totals.totalMinor,
    totals,
    idempotencyKey: key,
    ...(body.locale ? { locale: body.locale } : {}),
    // Proof of acceptance: which conditions and when.
    ...(checkout.termsRequired ? { terms: { version: checkout.legalVersion, acceptedAt: now } } : {}),
    ...(catalog.invoices ? { invoicing: 'own' as const } : {}),
    ...(catalog.invoices?.buyer === 'requested' && body.invoiceRequested ? { invoiceRequested: true as const } : {}),
    ...(env.COMMERCE_ENV !== 'live' ? { test: true as const } : {}),
    // Fixed here, so a retry sends Stripe the same request.
    sessionExpiresAt: now + Math.min(checkout.sessionSeconds + SESSION_GRACE_SECONDS, SESSION_MAX_SECONDS - 60)
  }
}

// The order and its units, or nothing: the triggers of `stock_reservations` undo the whole batch when there
// are not enough, also between two purchases at the same instant.
async function reserveOrder (db: D1Database, catalog: Catalog, snapshot: OrderSnapshot, buyerKey: D1PreparedStatement): Promise<void> {
  const { orderId, createdAt } = snapshot
  const expiresAt = snapshot.sessionExpiresAt + ORDER_MARGIN_SECONDS
  const statements = [db.prepare(`
    INSERT INTO orders (
      id, idempotency_key, catalog_release, currency, amount_total_minor, snapshot_json,
      payment_status, fulfillment_status, reservation_state, created_at, updated_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'awaiting_payment', 'reserved', ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).bind(orderId, snapshot.idempotencyKey, snapshot.catalogRelease, snapshot.currency, snapshot.totalMinor, JSON.stringify(snapshot), createdAt, createdAt, expiresAt)]
  for (const item of trackedItems(snapshot)) {
    // The first sale of a product takes its units from its file; from then on the database counts.
    const stock = catalog.products.find(product => product.id === item.productId)?.stock ?? 0
    statements.push(
      db.prepare('INSERT OR IGNORE INTO inventory (product_id, on_hand, updated_at) VALUES (?, ?, ?)').bind(item.productId, stock, createdAt),
      db.prepare(`
        INSERT INTO stock_reservations (order_id, product_id, quantity, status, expires_at, created_at, updated_at)
        SELECT ?1, ?2, ?3, 'held', ?4, ?5, ?5
        WHERE NOT EXISTS (SELECT 1 FROM stock_reservations WHERE order_id = ?1 AND product_id = ?2)
      `).bind(orderId, item.productId, item.quantity, expiresAt, createdAt)
    )
  }
  try {
    await db.batch([...statements, buyerKey])
  } catch (error) {
    if (String((error as Error)?.message).includes('insufficient_stock')) throw new ShopError('out_of_stock', 409)
    console.error('shop_order_not_stored', String((error as Error)?.message).slice(0, 300))
    throw new ShopError('order_persistence_failed', 503)
  }
}

// POST /api/commerce/checkout. One attempt (`Idempotency-Key`) is one order and one payment page, however
// many times it is asked for.
export async function handleCheckout (request: Request, env: ShopEnv, catalog: Catalog): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  const origin = await requireSameOrigin(request, env, catalog.origin)
  requireOpenShop(env)
  const db = requireDatabase(env)
  const body = normalizeCheckoutRequest((await readJsonBody(request)).value)
  const key = request.headers.get('idempotency-key') || ''
  if (!IDEMPOTENCY_KEY.test(key)) throw new ShopError('idempotency_key_required')
  // The postal code stays out: this hash must not let anybody work out where the buyer lives.
  const requestHash = await sha256Hex(JSON.stringify({ items: body.items, country: body.destination.country, quote: body.quote, locale: body.locale, terms: body.termsAccepted, invoice: body.invoiceRequested || undefined }))
  const now = Math.floor(Date.now() / 1000)
  // Few trips to the database, several statements in each: every trip costs CPU, and the Free plan gives 10 ms.
  const [allowed, due, known] = await db.batch<any>([await rateLimitStatement(db, request, env, now), dueStatement(db, now), attemptStatement(db, key)])
  if (!allowed.results.length) throw new ShopError('rate_limited', 429)
  await expireOrders(db, due.results, now)

  let attempt: Attempt | undefined = known.results[0]
  if (!attempt) {
    const snapshot = newSnapshot(catalog, env, body, key, now)
    if (snapshot instanceof Response) return snapshot
    // Read back: of two simultaneous requests, both go on with the order of the first.
    const [, stored] = await db.batch<Attempt>([db.prepare(`
      INSERT INTO commerce_idempotency (idempotency_key, request_hash, order_id, snapshot_json, status, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, 'creating', ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING
    `).bind(key, requestHash, snapshot.orderId, JSON.stringify(snapshot), now, now, snapshot.sessionExpiresAt), attemptStatement(db, key)])
    attempt = stored.results[0]
    if (!attempt) throw new ShopError('idempotency_unavailable', 503)
  }
  if (attempt.request_hash !== requestHash) throw new ShopError('idempotency_conflict', 409)
  // Finished in any way, or too late for a new page: it starts over with another key.
  if (attempt.expires_at <= now || (attempt.payment_status && attempt.payment_status !== 'pending')) throw new ShopError('checkout_expired', 409)
  const snapshot = JSON.parse(attempt.snapshot_json) as OrderSnapshot
  // Another postal code of the same zone is the same purchase; one of another zone is not.
  if (zoneOf(catalog, body.destination) !== (snapshot.totals.destination.zone ?? '')) throw new ShopError('idempotency_conflict', 409)
  const cookie = await buyerCookie(env, snapshot.orderId, key)
  const page = (url: string, status: number) => jsonResponse({ order_id: snapshot.orderId, checkout_url: url }, status, { 'referrer-policy': 'no-referrer', 'set-cookie': cookie })
  if (attempt.status === 'ready' && attempt.checkout_url) return page(attempt.checkout_url, 200)
  // No page was handed out yet: with another catalog in between, the purchase is calculated again.
  if (snapshot.sessionExpiresAt - now < SESSION_MIN_SECONDS + 30 || snapshot.catalogRelease !== catalog.release) throw new ShopError('checkout_expired', 409)

  await reserveOrder(db, catalog, snapshot, await buyerKeyStatement(db, env, snapshot.orderId, key, now))
  let response: Response
  try {
    const session = await createSession(env, catalog, snapshot, origin)
    if (await persistCheckoutSession(db, key, snapshot, session, now)) {
      await applyPaymentState(db, orderOf(snapshot), { state: 'expired', sessionId: session.id }, now)
      throw new ShopError('checkout_expired', 409)
    }
    response = page(session.url!, 201)
  } catch (error) {
    // Stripe refused the request itself, so there is no page to pay in: the units go back now. After a cut or
    // a failure of theirs there could be one, and the same key finds it.
    if (error instanceof ShopError && error.code === 'payment_provider_rejected' && error.providerStatus !== 429) await applyPaymentState(db, orderOf(snapshot), { state: 'failed' }, now)
    response = errorResponse(error)
  }
  // Also with an error: the retry of this attempt belongs to the same buyer.
  response.headers.set('set-cookie', cookie)
  return response
}

const orderOf = (snapshot: OrderSnapshot) => ({ id: snapshot.orderId, snapshot_json: JSON.stringify(snapshot) })
