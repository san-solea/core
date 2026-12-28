import type { WaitContext } from '../../server/types.ts'
import type { Catalog, OrderRow, PaymentTarget, ShopEnv } from '../types.ts'
import { PRODUCT_ID as ORDER_ID } from './limits.ts'
import { deliveryDetails } from './delivery.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, requireDatabase, sha256Hex } from './http.ts'
import { wakeNotices } from './notices.ts'
import { WEBHOOK_CLAIMED_AT, paymentStatements } from './orders.ts'
import { retrieveSession } from './payment.ts'
import { verifyStripeSignature } from './signature.ts'
import { INTENT_ID, SESSION_ID, webhookSecret } from './stripe.ts'

const EVENT_ID = /^evt_[A-Za-z0-9]+$/

interface StripeEvent {
  id: string
  type: string
  created: number
  livemode: boolean
  data: { object: any }
}

// Events the shop asks Stripe for. The endpoint is created with exactly these (docs/tienda.md).
export const WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.refunded'
]

const intentOf = (object: any): string | null => {
  const id = typeof object.payment_intent === 'string' ? object.payment_intent : object.payment_intent?.id
  return typeof id === 'string' && INTENT_ID.test(id) ? id : null
}

// What an event says about its order, or null when it says nothing the shop acts on. A declined card
// (`payment_intent.payment_failed`) is one of those: the page stays open and the buyer tries another.
function eventTarget (event: StripeEvent): PaymentTarget | null {
  const { object } = event.data
  const session = {
    sessionId: typeof object.id === 'string' ? object.id : null,
    paymentIntentId: intentOf(object),
    ...(typeof object.recovered_from === 'string' ? { recoveredFrom: object.recovered_from } : {})
  }
  switch (event.type) {
    case 'checkout.session.completed':
      return { state: ['paid', 'no_payment_required'].includes(object.payment_status) ? 'paid' : 'pending', ...session, deliveryDetails: deliveryDetails(object) }
    case 'checkout.session.async_payment_succeeded':
      return { state: 'paid', ...session, deliveryDetails: deliveryDetails(object) }
    case 'checkout.session.async_payment_failed':
      return { state: 'failed', ...session, sessionClosed: true }
    case 'checkout.session.expired':
      return { state: 'expired', ...session }
    case 'payment_intent.succeeded':
      return { state: 'paid', paymentIntentId: object.id }
    case 'charge.refunded':
      if (!Number.isSafeInteger(object.amount) || !Number.isSafeInteger(object.amount_refunded) || object.amount_refunded < 1 || object.amount_refunded > object.amount) throw new ShopError('invalid_refund_event')
      return { state: 'refund', refundAmount: object.amount_refunded, amount: object.amount, currency: object.currency, paymentIntentId: intentOf(object) }
    default:
      return null
  }
}

// The order an object names: `client_reference_id` and the metadata every payment of the shop carries.
function namedOrder (object: any): string | null {
  const names = [object.metadata?.commerce_order_id, object.client_reference_id].filter(value => value !== null && value !== undefined && value !== '')
  if (names.some(name => typeof name !== 'string' || !ORDER_ID.test(name)) || new Set(names).size > 1) return null
  return names[0] ?? null
}

// Payments of the same Stripe account that are not the shop's (a payment link, another website) carry no
// order: answering «not found» would make Stripe repeat them for days and then switch the endpoint off.
function isForeign (event: StripeEvent): boolean {
  const { object } = event.data
  const purpose = object.metadata?.purpose
  if (typeof purpose === 'string' && purpose && purpose !== 'order') return true
  return event.type !== 'charge.refunded' && !object.metadata?.commerce_order_id
}

// The same, once no order was found: a refund without our metadata, or an order of another shop of the
// account. Only then, because the shop's own address changes on the day it moves to its domain.
function isAnothers ({ data: { object } }: StripeEvent, origin: string): boolean {
  const shop = object.metadata?.commerce_shop
  return !object.metadata?.commerce_order_id || (typeof shop === 'string' && shop !== '' && shop !== origin)
}

async function findOrder (db: D1Database, event: StripeEvent, target: PaymentTarget): Promise<OrderRow | null> {
  const named = namedOrder(event.data.object)
  if (named) return db.prepare('SELECT * FROM orders WHERE id = ?').bind(named).first<OrderRow>()
  if (!target.paymentIntentId || !INTENT_ID.test(target.paymentIntentId)) return null
  return db.prepare('SELECT * FROM orders WHERE payment_intent_id = ?').bind(target.paymentIntentId).first<OrderRow>()
}

// The event speaks of this order and of this money. Anything else is not applied: better an order to look
// at than one marked as paid by somebody else's payment.
function requireMatch (event: StripeEvent, target: PaymentTarget, order: OrderRow): void {
  const { object } = event.data
  const mismatch = (what: string): never => {
    console.error('shop_event_mismatch', event.id, event.type, order.id, what)
    throw new ShopError('payment_event_mismatch', 409)
  }
  const session = event.type.startsWith('checkout.session.')
  if (session && (object.metadata?.commerce_order_id !== order.id || object.client_reference_id !== order.id)) mismatch('order')
  if (event.type.startsWith('payment_intent.') && object.metadata?.commerce_order_id !== order.id) mismatch('order')
  if (session && (typeof target.sessionId !== 'string' || !SESSION_ID.test(target.sessionId))) mismatch('session')
  // A copy of the order's own page, from a mail of SanSoul: its payment is of this order; that it expires, of nobody.
  const copy = order.session_id !== null && target.recoveredFrom === order.session_id && ['paid', 'pending'].includes(target.state)
  if (target.sessionId && order.session_id && target.sessionId !== order.session_id && !copy) mismatch('session')
  if (target.paymentIntentId && order.payment_intent_id && target.paymentIntentId !== order.payment_intent_id) mismatch('payment')
  const amount = session ? object.amount_total : object.amount
  if (amount !== order.amount_total_minor || object.currency !== order.currency) mismatch('amount')
  if (event.type === 'payment_intent.succeeded' && object.amount_received !== order.amount_total_minor) mismatch('amount')
}

// Stored to apply later an event whose order is not there yet. No personal data: the address is asked to
// Stripe again when the order appears.
function recoveryRecord (event: StripeEvent, target: PaymentTarget): string {
  const { object } = event.data
  const integer = (value: unknown) => Number.isSafeInteger(value) ? value as number : null
  const orderId = (value: unknown) => typeof value === 'string' && ORDER_ID.test(value) ? value : null
  return JSON.stringify({
    version: 1,
    livemode: event.livemode,
    target: {
      state: target.state,
      sessionId: target.sessionId ?? null,
      paymentIntentId: target.paymentIntentId ?? null,
      recoveredFrom: target.recoveredFrom ?? null,
      refundAmount: target.refundAmount ?? null,
      amount: target.amount ?? null,
      currency: target.currency ?? null
    },
    metadataOrderId: orderId(object.metadata?.commerce_order_id),
    clientReferenceId: orderId(object.client_reference_id),
    amountTotal: integer(object.amount_total),
    amountReceived: integer(object.amount_received),
    amount: integer(object.amount),
    currency: typeof object.currency === 'string' ? object.currency : null
  })
}

// Applies an event once. The first statement claims it; the ones of the order do nothing without that claim;
// the last closes it. All in one batch, so a cut leaves the event unprocessed and Stripe sends it again.
async function applyEvent (db: D1Database, event: Pick<StripeEvent, 'id' | 'type' | 'created'>, bodyHash: string, order: OrderRow | null, target: PaymentTarget | null, now: number): Promise<boolean> {
  const [claim] = await db.batch([
    db.prepare(`
      INSERT INTO webhook_events (event_id, event_type, event_created, body_sha256, status, received_at, processed_at)
      VALUES (?, ?, ?, ?, 'processed', ?, ${WEBHOOK_CLAIMED_AT})
      ON CONFLICT(event_id) DO UPDATE SET status = 'processed', processed_at = ${WEBHOOK_CLAIMED_AT}
      WHERE webhook_events.status = 'unmatched'
    `).bind(event.id, event.type, event.created, bodyHash, now),
    ...(target && order ? paymentStatements(db, order, target, now, event.id) : []),
    db.prepare(`
      UPDATE webhook_events SET status = ?, processed_at = ?, recovery_json = NULL
      WHERE event_id = ? AND status = 'processed' AND processed_at = ${WEBHOOK_CLAIMED_AT}
    `).bind(target ? 'processed' : 'ignored', now, event.id)
  ])
  return claim.meta.changes === 1
}

// POST /api/commerce/webhook. Only Stripe's signature opens it.
export async function handleWebhook (request: Request, env: ShopEnv, catalog: Catalog, ctx?: WaitContext): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  const db = requireDatabase(env)
  const secret = webhookSecret(env)
  const { raw, value } = await readJsonBody(request, 256 * 1024)
  if (!await verifyStripeSignature(raw, request.headers.get('stripe-signature'), secret)) throw new ShopError('invalid_signature', 400)
  const event = value as StripeEvent
  if (!event || !EVENT_ID.test(event.id || '') || typeof event.type !== 'string' || event.type.length > 120 || !Number.isSafeInteger(event.created) ||
    !event.data?.object || typeof event.data.object !== 'object' || Array.isArray(event.data.object)) throw new ShopError('invalid_event')
  if (event.livemode !== (env.COMMERCE_ENV === 'live')) throw new ShopError('payment_environment_mismatch', 409)

  const now = Math.floor(Date.now() / 1000)
  const received = (extra: Record<string, boolean> = {}) => jsonResponse({ received: true, ...extra })
  const known = await db.prepare('SELECT status FROM webhook_events WHERE event_id = ?').bind(event.id).first<{ status: string }>()
  if (known && known.status !== 'unmatched') return received({ duplicate: true })
  const bodyHash = await sha256Hex(raw)
  const target = isForeign(event) ? null : eventTarget(event)
  const ignore = async () => received(await applyEvent(db, event, bodyHash, null, null, now) ? { ignored: true } : { duplicate: true })
  if (!target) return ignore()
  const order = await findOrder(db, event, target)
  if (!order) {
    if (isAnothers(event, catalog.origin)) return ignore()
    await db.prepare(`
      INSERT INTO webhook_events (event_id, event_type, event_created, body_sha256, status, received_at, recovery_json)
      VALUES (?, ?, ?, ?, 'unmatched', ?, ?) ON CONFLICT(event_id) DO NOTHING
    `).bind(event.id, event.type, event.created, bodyHash, now, recoveryRecord(event, target)).run()
    // Not a success: Stripe tries again by itself, and the cron too.
    return jsonResponse({ error: 'order_not_found' }, 503)
  }
  requireMatch(event, target, order)
  if (!await applyEvent(db, event, bodyHash, order, target, now)) return received({ duplicate: true })
  // After answering, so a slow mail never makes Stripe repeat the event. If it is cut, the cron sends it.
  ctx?.waitUntil(wakeNotices({ env, db, catalog }, new URL(request.url).origin))
  return received()
}

export interface StoredEvent {
  event_id: string
  event_type: string
  event_created: number
  body_sha256: string
  recovery_json: string
}

// An event stored without its order, once the order exists. It passes the same checks as a fresh one.
export async function replayEvent (db: D1Database, env: ShopEnv, row: StoredEvent, now: number): Promise<boolean> {
  const stored = JSON.parse(row.recovery_json)
  if (stored?.version !== 1 || !['paid', 'pending', 'failed', 'expired', 'refund'].includes(stored.target?.state)) return false
  // A test event never moves an order of the live shop, even if they came to share a database.
  if (stored.livemode !== undefined && stored.livemode !== (env.COMMERCE_ENV === 'live')) return false
  const target: PaymentTarget = { ...stored.target }
  const event: StripeEvent = {
    id: row.event_id,
    type: row.event_type,
    created: row.event_created,
    livemode: env.COMMERCE_ENV === 'live',
    data: {
      object: {
        client_reference_id: stored.clientReferenceId,
        metadata: stored.metadataOrderId ? { commerce_order_id: stored.metadataOrderId } : {},
        amount_total: stored.amountTotal,
        amount_received: stored.amountReceived,
        amount: target.amount ?? stored.amount,
        currency: target.currency ?? stored.currency
      }
    }
  }
  const order = await findOrder(db, event, target)
  if (!order) return false
  requireMatch(event, target, order)
  const sessionId = target.sessionId ?? order.session_id
  if (sessionId && ['paid', 'pending'].includes(target.state)) {
    try {
      target.deliveryDetails = (await retrieveSession(env, sessionId)).deliveryDetails
    } catch (error) {
      // If Stripe does not answer, the event waits for another turn: applying it now would lose the address.
      // If it does not know the session, no turn will bring it: the charge is recorded and the order waits.
      if (!(error instanceof ShopError && error.providerStatus === 404)) throw error
    }
  }
  return applyEvent(db, event, row.body_sha256, order, target, now)
}
