import type { OrderRow, OrderSnapshot, ShopEnv } from '../types.ts'
import { ShopError } from './http.ts'
import { PRODUCT_ID as UUID } from './limits.ts'
import { spread } from './money.ts'
import { applyPaymentState, paymentStatements } from './orders.ts'
import { lineKey } from './quotes.ts'
import { INTENT_ID, stripeRequest } from './stripe.ts'

// Stripe remembers an idempotency key for a day: after this long the refund is looked up, never asked again.
const RESEND_SECONDS = 12 * 60 * 60
const LOOKUP_AFTER_SECONDS = 10 * 60
const LOOKUP_BATCH = 2
const SHIPPING = 'shipping'
const UNASSIGNED = 'unassigned'

export interface RefundRow {
  id: string
  order_id: string
  refunded_before_minor: number
  amount_minor: number
  status: 'requested' | 'done' | 'failed'
  provider_ref: string | null
  reason: string
  error: string | null
  created_at: number
  updated_at: number
}
export interface RefundItemRow { refund_id: string, item: string, quantity: number, amount_minor: number }

export interface RefundableLine {
  item: string
  quantity: number
  refunded: number
  // What returning 1, 2, 3… more units is worth.
  steps: number[]
}

// The price of each unit with its tax. A line that does not divide exactly spreads the cents, so returning
// it unit by unit adds up to the line, and returning everything, to the order.
export function refundableLines (snapshot: OrderSnapshot, items: Array<Pick<RefundItemRow, 'item' | 'quantity'>>): RefundableLine[] {
  const { totals } = snapshot
  // What the discount of a quote took from each line, in proportion; its cents add up to the whole discount.
  const discounts = spread((totals.discountNetMinor ?? 0) + (totals.discountTaxMinor ?? 0), totals.lines.map(line => line.totalMinor))
  const lines = totals.lines.map((line, index) => ({ item: lineKey(snapshot, line, index), quantity: line.quantity, total: line.totalMinor - discounts[index] }))
  if (totals.shippingTotalMinor > 0) lines.push({ item: SHIPPING, quantity: 1, total: totals.shippingTotalMinor })
  return lines.map(({ item, quantity, total }) => {
    const refunded = Math.min(quantity, items.filter(row => row.item === item).reduce((sum, row) => sum + row.quantity, 0))
    const upTo = (units: number) => Math.round(total * units / quantity)
    return { item, quantity, refunded, steps: Array.from({ length: quantity - refunded }, (_, index) => upTo(refunded + index + 1) - upTo(refunded)) }
  })
}

type Chosen = Omit<RefundItemRow, 'refund_id'>

function chooseItems (lines: RefundableLine[], wanted: unknown, remaining: number): Chosen[] {
  const rest = lines.filter(line => line.steps.length).map(line => ({ item: line.item, quantity: line.steps.length, amount_minor: line.steps.at(-1)! }))
  // Part was returned from Stripe, without saying for what: the rest cannot be told by item either.
  const telling = rest.reduce((sum, line) => sum + line.amount_minor, 0) === remaining
  if (wanted === 'all') {
    return telling ? rest : [{ item: UNASSIGNED, quantity: 1, amount_minor: remaining }]
  }
  if (!Array.isArray(wanted) || !wanted.length || wanted.length > lines.length) throw new ShopError('invalid_refund')
  if (!telling) throw new ShopError('refund_only_whole', 409)
  const seen = new Set<string>()
  return wanted.map(entry => {
    const line = lines.find(({ item }) => item === entry?.item)
    if (!line || seen.has(line.item) || !Number.isInteger(entry.quantity) || entry.quantity < 1) throw new ShopError('invalid_refund')
    seen.add(line.item)
    if (entry.quantity > line.steps.length) throw new ShopError('refund_state_changed', 409)
    return { item: line.item, quantity: entry.quantity, amount_minor: line.steps[entry.quantity - 1] }
  })
}

const findOrder = (db: D1Database, id: string) => db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<OrderRow>()

const fail = (db: D1Database, refund: RefundRow, code: string, now: number) => db.prepare("UPDATE refunds SET status = 'failed', error = ?, updated_at = ? WHERE id = ? AND status = 'requested'").bind(code.slice(0, 120), now, refund.id).run()
// Stripe did not have it when asked. Only if nobody has asked for it since (`updated_at`): one on its way
// would be given for not made, and another could be asked for.
const failUnmade = (db: D1Database, refund: RefundRow, now: number) => db.prepare("UPDATE refunds SET status = 'failed', error = 'refund_not_made', updated_at = ? WHERE id = ? AND status = 'requested' AND updated_at = ?").bind(now, refund.id, refund.updated_at).run()

// Stripe has done it. In one batch: the units go back, the refund is closed and the order changes as with
// the event of Stripe, which then finds nothing to do (or came before, and this finds the same).
async function complete (db: D1Database, order: OrderRow, refund: RefundRow, reference: string, now: number): Promise<void> {
  const open = "EXISTS (SELECT 1 FROM refunds WHERE id = ?1 AND status <> 'done')"
  const units = '(SELECT quantity FROM refund_items WHERE refund_id = ?1 AND item = stock_reservations.product_id)'
  const unsent = "EXISTS (SELECT 1 FROM orders WHERE id = ?2 AND fulfillment_status <> 'shipped')"
  await db.batch([
    db.prepare(`UPDATE stock_reservations SET status = 'released', updated_at = ?3 WHERE order_id = ?2 AND status IN ('held', 'committed') AND quantity <= ${units} AND ${open} AND ${unsent}`).bind(refund.id, order.id, now),
    db.prepare(`UPDATE stock_reservations SET quantity = quantity - ${units}, updated_at = ?3 WHERE order_id = ?2 AND status IN ('held', 'committed') AND quantity > ${units} AND ${open} AND ${unsent}`).bind(refund.id, order.id, now),
    db.prepare("UPDATE refunds SET status = 'done', provider_ref = ?, error = NULL, updated_at = ? WHERE id = ? AND status <> 'done'").bind(reference, now, refund.id),
    ...paymentStatements(db, order, { state: 'refund', refundAmount: refund.refunded_before_minor + refund.amount_minor, paymentIntentId: order.payment_intent_id }, now)
  ])
}

const REFERENCE = /^(?:re|pyr)_[A-Za-z0-9]+$/

// Applies what Stripe says of a refund: done, or refused.
async function applyAnswer (db: D1Database, order: OrderRow, refund: RefundRow, answer: any, now: number): Promise<void> {
  const intent = typeof answer?.payment_intent === 'string' ? answer.payment_intent : answer?.payment_intent?.id
  if (!REFERENCE.test(answer?.id ?? '') || answer.amount !== refund.amount_minor || answer.currency !== order.currency || intent !== order.payment_intent_id) throw new ShopError('payment_provider_invalid_response', 502)
  if (['failed', 'canceled'].includes(answer.status)) await fail(db, refund, 'refund_failed', now)
  else await complete(db, order, refund, answer.id, now)
}

async function refundsInStripe (env: ShopEnv, order: OrderRow): Promise<any[]> {
  const list = await stripeRequest(env, `/refunds?payment_intent=${order.payment_intent_id}&limit=100`)
  if (!Array.isArray(list.data)) throw new ShopError('payment_provider_invalid_response', 502)
  return list.data
}

// The refund of this id in Stripe, or null when Stripe never made it.
const lookUp = async (env: ShopEnv, order: OrderRow, refund: RefundRow) => (await refundsInStripe(env, order)).find(entry => entry?.metadata?.commerce_refund === refund.id) ?? null

// Money may have gone back without this base knowing it yet: returned from Stripe, or by the engine the shop had
// before, whose event is late. Returning it again would be a second refund. The order is brought up to date and the
// person decides with the new figure.
async function requireKnown (db: D1Database, env: ShopEnv, order: OrderRow, now: number): Promise<void> {
  // A key that may not look into refunds may not make them either: said as when Stripe refuses one.
  const list = await refundsInStripe(env, order).catch(error => {
    const refused = refusal(error)
    throw refused ? new ShopError(refused, 409) : error
  })
  const returned = list.reduce((sum, entry) => sum + (['failed', 'canceled'].includes(entry?.status) ? 0 : entry?.amount), 0)
  if (!Number.isSafeInteger(returned)) throw new ShopError('payment_provider_invalid_response', 502)
  if (returned <= order.refund_amount_minor) return
  await applyPaymentState(db, order, { state: 'refund', refundAmount: returned, paymentIntentId: order.payment_intent_id }, now)
  throw new ShopError('refund_state_changed', 409)
}

// A refusal that asking again would repeat.
function refusal (error: unknown): string | null {
  // 409: the same request is being answered at this moment, to somebody else.
  if (!(error instanceof ShopError) || !error.providerStatus || error.providerStatus >= 500 || [409, 429].includes(error.providerStatus)) return null
  if ([401, 403].includes(error.providerStatus)) return 'refund_permission_missing'
  if (error.providerCode === 'charge_already_refunded' || error.providerCode === 'balance_insufficient') return error.providerCode
  return 'refund_rejected'
}

// Paid by bank transfer: the shop returns it from its bank, and here it is only written down. Nobody has to be asked.
const byTransfer = (order: OrderRow) => !order.payment_intent_id && (JSON.parse(order.snapshot_json) as OrderSnapshot).paymentMethod === 'transfer'
const writeDown = (db: D1Database, order: OrderRow, refund: RefundRow, now: number) => complete(db, order, refund, `transfer_${refund.id}`, now)

async function send (db: D1Database, env: ShopEnv, order: OrderRow, refund: RefundRow, now: number, isNew: boolean): Promise<void> {
  if (byTransfer(order)) return writeDown(db, order, refund, now)
  if (now - refund.created_at > RESEND_SECONDS) {
    const found = await lookUp(env, order, refund)
    if (found) await applyAnswer(db, order, refund, found, now)
    else await failUnmade(db, refund, now)
    return
  }
  // With the time of this instant, not of the request: the periodic task leaves alone what was asked for a moment ago.
  if (!isNew) {
    const claimed = await db.prepare("UPDATE refunds SET updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND status = 'requested'").bind(Math.floor(Date.now() / 1000), refund.id).run()
    if (!claimed.meta.changes) return
  }
  let answer
  try {
    answer = await stripeRequest(env, '/refunds', {
      method: 'POST',
      idempotencyKey: `commerce_refund_${refund.id}`,
      form: new URLSearchParams({
        payment_intent: order.payment_intent_id!,
        amount: String(refund.amount_minor),
        reason: 'requested_by_customer',
        'metadata[commerce_order_id]': order.id,
        'metadata[commerce_refund]': refund.id,
        'metadata[purpose]': 'order_refund'
      })
    })
  } catch (error) {
    const refused = refusal(error)
    if (!refused) throw error
    console.error('shop_refund_refused', order.id, refund.id, refused, (error as ShopError).providerCode)
    await fail(db, refund, refused, now)
    return
  }
  await applyAnswer(db, order, refund, answer, now)
}

export interface RefundRequest { id?: unknown, refunded_minor?: unknown, amount_minor?: unknown, items?: unknown, reason?: unknown }

// Returns money of an order. The decision is stored before asking Stripe, with the id the panel gave it:
// two clicks, or the same request after a cut, are one refund. What was seen (`refunded_minor`) and what is
// to be returned (`amount_minor`) are checked again here, so an old screen never returns twice. Gives its id:
// how it ended is read with the rest of the order.
export async function refundOrder (db: D1Database, env: ShopEnv, orderId: string, body: RefundRequest, now: number): Promise<string> {
  const id = typeof body.id === 'string' ? body.id.toLowerCase() : ''
  if (!UUID.test(id)) throw new ShopError('invalid_refund')
  // Few trips to the database: each costs CPU, and the Free plan gives 10 ms for everything.
  const [orders, known, returned] = await db.batch<any>([
    db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId),
    db.prepare('SELECT * FROM refunds WHERE id = ?').bind(id),
    db.prepare("SELECT i.item, i.quantity, r.status FROM refund_items i JOIN refunds r ON r.id = i.refund_id WHERE r.order_id = ? AND r.status IN ('done', 'requested')").bind(orderId)
  ])
  const order: OrderRow | undefined = orders.results[0]
  if (!order) throw new ShopError('order_not_found', 404)
  let refund: RefundRow | undefined = known.results[0]
  let isNew = false
  if (!refund) {
    if (body.items === undefined) throw new ShopError('refund_not_found', 404)
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length > 500) throw new ShopError('invalid_refund')
    if (!['paid', 'partially_refunded'].includes(order.payment_status) || !(INTENT_ID.test(order.payment_intent_id ?? '') || byTransfer(order))) throw new ShopError('order_not_refundable', 409)
    if (body.refunded_minor !== order.refund_amount_minor) throw new ShopError('refund_state_changed', 409)
    const done: Chosen[] = returned.results.filter(({ status }) => status === 'done')
    const remaining = order.amount_total_minor - order.refund_amount_minor
    const items = chooseItems(refundableLines(JSON.parse(order.snapshot_json) as OrderSnapshot, done), body.items, remaining)
    const amount = items.reduce((sum, item) => sum + item.amount_minor, 0)
    if (amount !== body.amount_minor || amount > remaining) throw new ShopError('refund_state_changed', 409)
    if (amount < 1) throw new ShopError('invalid_refund')
    if (returned.results.length > done.length) throw new ShopError('refund_in_progress', 409)
    if (!byTransfer(order)) await requireKnown(db, env, order, now)
    const [inserted, , stored] = await db.batch<any>([
      db.prepare(`
        INSERT OR IGNORE INTO refunds (id, order_id, refunded_before_minor, amount_minor, status, reason, created_at, updated_at)
        SELECT ?1, id, refund_amount_minor, ?2, 'requested', ?3, ?4, ?4 FROM orders
        WHERE id = ?5 AND payment_status IN ('paid', 'partially_refunded') AND refund_amount_minor = ?6
      `).bind(id, amount, reason, now, order.id, order.refund_amount_minor),
      db.prepare("INSERT INTO refund_items (refund_id, item, quantity, amount_minor) SELECT ?1, value ->> 'item', value ->> 'quantity', value ->> 'amount_minor' FROM json_each(?2) WHERE changes() > 0").bind(id, JSON.stringify(items)),
      db.prepare('SELECT * FROM refunds WHERE id = ?').bind(id)
    ])
    isNew = inserted.meta.changes === 1
    refund = stored.results[0]
    if (!refund) throw new ShopError(await db.prepare("SELECT 1 FROM refunds WHERE order_id = ? AND status = 'requested'").bind(order.id).first() ? 'refund_in_progress' : 'refund_state_changed', 409)
  }
  if (refund.order_id !== order.id) throw new ShopError('invalid_refund')
  if (refund.status === 'requested') {
    try {
      await send(db, env, order, refund, now, isNew)
    } catch (error) {
      // Nobody knows yet whether it was made. It stays open: pressing again, or the cron, finds out.
      console.error('shop_refund_unconfirmed', order.id, refund.id, String((error as Error)?.message).slice(0, 200))
    }
  }
  return refund.id
}

// Refunds left open by a cut or by a Stripe that did not answer.
export async function settleRefunds (db: D1Database, env: ShopEnv, now: number): Promise<number> {
  const { results } = await db.prepare(`SELECT * FROM refunds WHERE status = 'requested' AND updated_at <= ? ORDER BY updated_at LIMIT ${LOOKUP_BATCH}`).bind(now - LOOKUP_AFTER_SECONDS).all<RefundRow>()
  for (const refund of results) {
    try {
      const order = (await findOrder(db, refund.order_id))!
      if (byTransfer(order)) {
        await writeDown(db, order, refund, now)
        continue
      }
      const found = await lookUp(env, order, refund)
      if (found) await applyAnswer(db, order, refund, found, now)
      else await failUnmade(db, refund, now)
    } catch (error) {
      console.error('shop_refund_not_settled', refund.order_id, refund.id, String((error as Error)?.message).slice(0, 200))
      // The others get their turn first.
      await db.prepare("UPDATE refunds SET updated_at = ? WHERE id = ? AND status = 'requested'").bind(now, refund.id).run()
    }
  }
  return results.length
}
