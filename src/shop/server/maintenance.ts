import type { ShopEnv } from '../types.ts'
import { expirePendingCheckouts } from './orders.ts'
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

// Address and contact of finished orders, once their time has passed. The order and its amounts stay.
export async function purgeDeliveryDetails (db: D1Database, retentionDays: number, now: number): Promise<number> {
  const result = await db.prepare(`
    DELETE FROM order_delivery_details WHERE order_id IN (
      SELECT d.order_id FROM order_delivery_details d JOIN orders o ON o.id = d.order_id
      WHERE (o.fulfillment_status IN ('shipped', 'cancelled') OR o.payment_status IN ('refunded', 'expired', 'failed')) AND o.updated_at < ?
      LIMIT ${PURGE_LIMIT}
    )
  `).bind(now - retentionDays * DAY).run()
  return result.meta.changes
}

// Every half hour, with the site's own cron. Each task on its own: one that fails does not stop the rest.
export async function maintain (env: ShopEnv, db: D1Database, retentionDays: number, now = Math.floor(Date.now() / 1000)): Promise<void> {
  const tasks: Record<string, () => Promise<unknown>> = {
    expire: () => expirePendingCheckouts(db, now),
    settle: () => settleDueOrders(db, env, now),
    replay: async () => {
      const row = await nextUnmatched(db, now)
      if (row) await replayEvent(db, env, row, now)
    },
    purge: () => purgeDeliveryDetails(db, retentionDays, now),
    limits: () => db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - DAY).run()
  }
  for (const [name, task] of Object.entries(tasks)) {
    try {
      await task()
    } catch (error) {
      console.error('shop_maintenance_error', name, (error as Error)?.name, String((error as Error)?.message).slice(0, 200))
    }
  }
}
