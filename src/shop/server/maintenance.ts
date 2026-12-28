import type { Catalog, ShopEnv } from '../types.ts'
import { KEEP_SECONDS } from './external.ts'
import { countDue, wakeNotices } from './notices.ts'
import { expirePendingCheckouts } from './orders.ts'
import { purgeRecoveries } from './recovery.ts'
import { settleRefunds } from './refunds.ts'
import { settleDueOrders } from './settle.ts'
import { replayEvent } from './webhook.ts'
import type { StoredEvent } from './webhook.ts'

const DAY = 24 * 60 * 60
// An event without order after this long belongs to no order of this shop.
const REPLAY_DAYS = 30
const PURGE_LIMIT = 50

// The next stored event, in turns: the cursor moves before the work, so one that always fails does not
// keep the others waiting, and of two simultaneous runs only one takes it.
async function nextUnmatched (db: D1Database, now: number): Promise<StoredEvent | null> {
  const cursor = await db.prepare("SELECT cursor_created_at, cursor_id, revision FROM commerce_operation_cursors WHERE operation = 'unmatched_webhooks'")
    .first<{ cursor_created_at: number, cursor_id: string, revision: number }>()
  if (!cursor) throw new Error('shop_cursor_missing')
  const select = (after: boolean) => db.prepare(`
    SELECT * FROM webhook_events INDEXED BY webhook_unmatched_rotation
    WHERE status = 'unmatched' AND recovery_json IS NOT NULL AND received_at > ? AND (received_at, event_id) ${after ? '>' : '<='} (?, ?)
    ORDER BY received_at, event_id LIMIT 1
  `).bind(now - REPLAY_DAYS * DAY, cursor.cursor_created_at, cursor.cursor_id).first<StoredEvent & { received_at: number }>()
  const row = await select(true) ?? await select(false)
  if (!row) return null
  const moved = await db.prepare(`
    UPDATE commerce_operation_cursors SET cursor_created_at = ?, cursor_id = ?, updated_at = ?, revision = revision + 1
    WHERE operation = 'unmatched_webhooks' AND revision = ?
  `).bind(row.received_at, row.event_id, now, cursor.revision).run()
  return moved.meta.changes === 1 ? row : null
}

// Address, contact and tracking of finished orders, once their time has passed. The order and its amounts stay.
export async function purgeDeliveryDetails (db: D1Database, retentionDays: number, now: number): Promise<number> {
  const due = `
    SELECT d.order_id FROM order_delivery_details d JOIN orders o ON o.id = d.order_id
    WHERE (o.fulfillment_status IN ('shipped', 'cancelled') OR o.payment_status IN ('refunded', 'expired', 'failed')) AND o.updated_at < ?
    ORDER BY d.order_id LIMIT ${PURGE_LIMIT}`
  const before = now - retentionDays * DAY
  const deleted = (await db.batch([
    db.prepare(`UPDATE order_shipments SET tracking = NULL WHERE order_id IN (${due})`).bind(before),
    db.prepare(`UPDATE order_rates SET postal_code = NULL WHERE order_id IN (${due})`).bind(before),
    db.prepare(`DELETE FROM order_billing WHERE order_id IN (${due})`).bind(before),
    db.prepare(`DELETE FROM order_delivery_details WHERE order_id IN (${due})`).bind(before)
  ])).at(-1)!
  return deleted.meta.changes
}

// What a purchase that was never paid left: a bank that ends up refusing gives its address first. A late payment
// may still arrive in this time.
const UNPAID_DAYS = 30

export async function purgeUnpaid (db: D1Database, retentionDays: number, now: number): Promise<number> {
  const before = now - Math.min(retentionDays, UNPAID_DAYS) * DAY
  const due = (table: string, where = '1') => `SELECT t.order_id FROM ${table} t JOIN orders o ON o.id = t.order_id WHERE ${where} AND o.payment_status IN ('expired', 'failed') AND o.updated_at < ? LIMIT ${PURGE_LIMIT}`
  const results = await db.batch([
    db.prepare(`UPDATE order_rates SET postal_code = NULL WHERE order_id IN (${due('order_rates', 't.postal_code IS NOT NULL')})`).bind(before),
    db.prepare(`DELETE FROM order_billing WHERE order_id IN (${due('order_billing')})`).bind(before),
    db.prepare(`DELETE FROM order_tax_evidence WHERE order_id IN (${due('order_tax_evidence')})`).bind(before),
    db.prepare(`DELETE FROM order_delivery_details WHERE order_id IN (${due('order_delivery_details')})`).bind(before)
  ])
  return results.reduce((sum, result) => sum + result.meta.changes, 0)
}

// The buyer of a quote nobody paid, or whose order already lost its details. The quote and its amounts stay.
export async function purgeQuotes (db: D1Database, retentionDays: number, now: number): Promise<number> {
  const blank = JSON.stringify(Object.fromEntries(['name', 'email', 'phone', 'businessName', 'taxId', 'line1', 'line2', 'locality', 'region', 'postalCode'].map(key => [key, ''])))
  return (await db.prepare(`
    UPDATE quotes SET data_json = json_set(data_json, '$.customer', json_patch(data_json -> '$.customer', ?1), '$.erased', json('true'))
    WHERE id IN (
      SELECT id FROM quotes WHERE updated_at < ?2 AND data_json ->> '$.erased' IS NULL
        AND (COALESCE(valid_until, 0) < ?2) AND (status <> 'paid' OR NOT EXISTS (SELECT 1 FROM order_delivery_details WHERE order_id = quotes.order_id))
      LIMIT ${PURGE_LIMIT}
    )
  `).bind(blank, now - retentionDays * DAY).run()).meta.changes
}

// Each task on its own: one that fails does not stop the rest.
async function run (tasks: Record<string, () => Promise<unknown>>): Promise<Record<string, unknown>> {
  const results: Record<string, unknown> = {}
  for (const [name, task] of Object.entries(tasks)) {
    try {
      results[name] = await task()
    } catch (error) {
      results[name] = 'error'
      console.error('shop_maintenance_error', name, (error as Error)?.name, String((error as Error)?.message).slice(0, 200))
    }
  }
  return results
}

// What the shop has pending with Stripe: payments without their event, refunds without answer.
const pendingWithStripe = (env: ShopEnv, db: D1Database, now: number) => ({
  expire: () => expirePendingCheckouts(db, now),
  settle: () => settleDueOrders(db, env, now),
  refunds: () => settleRefunds(db, env, now),
  replay: async () => {
    const row = await nextUnmatched(db, now)
    return row ? replayEvent(db, env, row, now) : null
  }
})

export const reconcile = (env: ShopEnv, db: D1Database, now: number) => run(pendingWithStripe(env, db, now))

// Every half hour, with the site's own cron.
export async function maintain (env: ShopEnv, db: D1Database, catalog: Catalog, now = Math.floor(Date.now() / 1000)): Promise<void> {
  await run({
    ...pendingWithStripe(env, db, now),
    notices: async () => await countDue(db, now) && wakeNotices({ env, db, catalog }, catalog.origin),
    purge: () => purgeDeliveryDetails(db, catalog.checkout.deliveryRetentionDays, now),
    unpaid: () => purgeUnpaid(db, catalog.checkout.deliveryRetentionDays, now),
    reminders: () => purgeRecoveries(db, now),
    quotes: () => purgeQuotes(db, catalog.checkout.deliveryRetentionDays, now),
    answers: async () => (await db.prepare('DELETE FROM external_quotes WHERE expires_at < ?').bind(now - KEEP_SECONDS).run()).meta.changes,
    limits: async () => (await db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - DAY).run()).meta.changes
  })
}
