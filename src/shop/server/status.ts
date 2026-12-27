import type { Catalog, OrderRow, PaymentStatus, ShopEnv } from '../types.ts'
import { PRODUCT_ID as ORDER_ID } from './limits.ts'
import { ShopError, jsonResponse, methodNotAllowed, requireDatabase, requireSameOrigin, sha256Hex } from './http.ts'
import { applyPaymentState } from './orders.ts'
import { expireSession } from './payment.ts'
import { settleWithStripe } from './settle.ts'
import { hmacSha256Hex } from './signature.ts'

export const BUYER_STATUS_TTL_SECONDS = 90 * 24 * 60 * 60
const cookieName = (orderId: string) => `__Secure-commerce-status-${orderId}`

// The buyer has no account: a random key in a cookie of their browser opens the state of their order, and
// only its state. The database keeps its hash, so reading the base does not open anything.
// It is derived from the attempt's own key, which only that browser knows: if the first answer is lost, the
// retry gets the same one, and of two simultaneous requests either is good.
const buyerKey = (env: ShopEnv, orderId: string, idempotencyKey: string) => hmacSha256Hex(`buyer:${orderId}:${idempotencyKey}`, env.COMMERCE_RATE_LIMIT_SALT!)

export async function buyerCookie (env: ShopEnv, orderId: string, idempotencyKey: string): Promise<string> {
  return `${cookieName(orderId)}=${await buyerKey(env, orderId, idempotencyKey)}; Path=/api/commerce; HttpOnly; Secure; SameSite=Lax; Max-Age=${BUYER_STATUS_TTL_SECONDS}`
}

export async function buyerKeyStatement (db: D1Database, env: ShopEnv, orderId: string, idempotencyKey: string, now: number): Promise<D1PreparedStatement> {
  return db.prepare(`
    INSERT OR IGNORE INTO order_status_capabilities (capability_hash, order_id, idempotency_key, session_id, created_at, updated_at, expires_at)
    SELECT ?, id, idempotency_key, session_id, ?, ?, ? FROM orders WHERE id = ? AND idempotency_key = ?
  `).bind(await sha256Hex(await buyerKey(env, orderId, idempotencyKey)), now, now, now + BUYER_STATUS_TTL_SECONDS, orderId, idempotencyKey)
}

function readToken (request: Request, orderId: string): string | null {
  const header = request.headers.get('cookie') || ''
  if (header.length > 32768) return null
  const found = header.split(';').map(part => part.trim()).filter(part => part.startsWith(`${cookieName(orderId)}=`))
  const token = found.length === 1 ? found[0].slice(cookieName(orderId).length + 1) : ''
  return /^[a-f0-9]{64}$/.test(token) ? token : null
}

// Without the key an order does not exist, whether its number is right or not.
async function ownOrder (request: Request, db: D1Database, orderId: string): Promise<OrderRow> {
  const token = ORDER_ID.test(orderId) ? readToken(request, orderId) : null
  const row = token && await db.prepare(`
    SELECT orders.* FROM order_status_capabilities c JOIN orders ON orders.id = c.order_id AND orders.idempotency_key = c.idempotency_key
    WHERE c.order_id = ? AND c.capability_hash = ? AND c.expires_at > ? AND c.session_id IS orders.session_id
  `).bind(orderId, await sha256Hex(token), Math.floor(Date.now() / 1000)).first<OrderRow>()
  if (!row) throw new ShopError('order_not_found', 404)
  return row
}

const answer = (orderId: string, status: PaymentStatus) => jsonResponse({ order_id: orderId, payment_status: status }, 200, {
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  vary: 'cookie'
})

// GET /api/commerce/status/<order>
export async function handleStatus (request: Request, env: ShopEnv, orderId: string): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed(['GET'])
  const order = await ownOrder(request, requireDatabase(env), orderId)
  return answer(order.id, order.payment_status)
}

// POST /api/commerce/cancel/<order>: the buyer left the payment page and starts again. Closing the previous
// page gives back the units it was holding, which could be the last ones, and leaves a single way to pay.
export async function handleCancel (request: Request, env: ShopEnv, catalog: Catalog, orderId: string): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  await requireSameOrigin(request, env, catalog.origin)
  const db = requireDatabase(env)
  const order = await ownOrder(request, db, orderId)
  if (order.payment_status !== 'pending' || !order.session_id) return answer(order.id, order.payment_status)
  const now = Math.floor(Date.now() / 1000)
  if (await expireSession(env, order.session_id)) await applyPaymentState(db, order, { state: 'expired', sessionId: order.session_id }, now)
  // Stripe did not close it: perhaps it was paid a moment ago. The buyer must know before paying again.
  else await settleWithStripe(db, env, order, now)
  const { payment_status: status } = (await db.prepare('SELECT payment_status FROM orders WHERE id = ?').bind(order.id).first<OrderRow>())!
  return answer(order.id, status)
}
