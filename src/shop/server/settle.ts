import type { OrderRow, OrderSnapshot, ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { DELAYED_PAYMENT_SECONDS, applyPaymentState, assertSession } from './orders.ts'
import { expireSession, retrieveSession } from './payment.ts'

// Each one is a request to Stripe and some work: few per run, within the CPU of the Free plan.
const SETTLE_BATCH = 3
const RETRY_SECONDS = 60 * 60

type Due = Pick<OrderRow, 'id' | 'session_id' | 'snapshot_json' | 'created_at'>

// What happened with an order, asked to Stripe: for when its event is late or never came. It writes the same
// as the event would, so the event finds nothing to do when it arrives.
export async function settleWithStripe (db: D1Database, env: ShopEnv, order: Due, now: number): Promise<void> {
  const sessionId = order.session_id!
  const expired = (sessionClosed = true) => applyPaymentState(db, order, { state: 'expired', sessionId, sessionClosed }, now)
  let session
  try {
    session = await retrieveSession(env, sessionId)
  } catch (error) {
    // Not known to this account: perhaps the shop changed to another one, and it was paid in the first. The
    // units wait as long as any payment could take. A quote stays blocked: nobody confirmed it was not paid.
    if (error instanceof ShopError && error.providerStatus === 404 && now - order.created_at > DELAYED_PAYMENT_SECONDS) return expired(false)
    throw error
  }
  assertSession(session, JSON.parse(order.snapshot_json) as OrderSnapshot, env.COMMERCE_ENV === 'live')
  if (session.sessionStatus === 'complete') {
    const paid = session.paymentStatus !== 'unpaid'
    // A bank debit that has not arrived in this long is hardly coming: the units go back. But only Stripe can say that it
    // failed, so a quote stays blocked.
    if (!paid && now - session.expiresAt > DELAYED_PAYMENT_SECONDS) return expired(false)
    return applyPaymentState(db, order, { state: paid ? 'paid' : 'pending', sessionId, paymentIntentId: session.paymentIntentId, deliveryDetails: session.deliveryDetails }, now)
  }
  if (session.sessionStatus === 'open' && !await expireSession(env, sessionId)) throw new ShopError('payment_provider_unavailable', 502)
  return expired()
}

// Orders past their time that had a payment page. The clock is not enough: units are given back only when
// Stripe confirms that nobody paid. Without an answer they stay reserved and it asks again later.
export async function settleDueOrders (db: D1Database, env: ShopEnv, now: number): Promise<number> {
  const { results } = await db.prepare(`
    SELECT id, session_id, snapshot_json, created_at, expires_at FROM orders INDEXED BY orders_payment_created
    WHERE payment_status = 'pending' AND session_id IS NOT NULL AND expires_at <= ?
    ORDER BY expires_at LIMIT ${SETTLE_BATCH}
  `).bind(now).all<Due & { expires_at: number }>()
  for (const order of results) {
    try {
      await settleWithStripe(db, env, order, now)
    } catch (error) {
      console.error('shop_order_not_settled', order.id, String((error as Error)?.message).slice(0, 200))
      // Only if nobody moved it meanwhile: an event may have given it more time.
      await db.prepare("UPDATE orders SET expires_at = ? WHERE id = ? AND payment_status = 'pending' AND expires_at = ?").bind(now + RETRY_SECONDS, order.id, order.expires_at).run()
    }
  }
  return results.length
}
