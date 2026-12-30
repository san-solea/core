import type { Catalog, OrderSnapshot } from '../types.ts'
import { formatMoney } from './money.ts'
import { compose } from './notice-mail.ts'
import type { RenderedNotice, Row } from './notice-mail.ts'
import { buyerText } from './notice-texts.ts'
import { DELAYED_PAYMENT_SECONDS } from './orders.ts'
import { Skip } from './outcomes.ts'

// One reminder of an unfinished purchase, to whoever left their address for it in the cart. The address lives only in
// `checkout_recoveries`, never in the order, and is erased after a month.

export const RECOVERY = 'buyer.recovery'
const KEEP_DAYS = 30
const QUIET_DAYS = 7
const DAY = 24 * 60 * 60

export const recoveryStatement = (db: D1Database, { orderId, locale, recovery, createdAt }: OrderSnapshot, email: string) => db.prepare(`
  INSERT OR IGNORE INTO checkout_recoveries (order_id, email, locale, consent_version, consent_at, delay_seconds, status, created_at, updated_at)
  SELECT id, ?, ?, ?, ?, ?, 'waiting', ?, ? FROM orders WHERE id = ?
`).bind(email, locale ?? null, recovery!.version, recovery!.acceptedAt, recovery!.delaySeconds, createdAt, createdAt, orderId)

// The payment page closed without a payment: the mail waits its time in the queue.
export function reminderStatements (db: D1Database, orderId: string, now: number, guard: string, guardArgs: unknown[]): D1PreparedStatement[] {
  const key = `${orderId}:${RECOVERY}`
  return [
    db.prepare(`
      UPDATE checkout_recoveries SET status = 'queued', updated_at = ?
      WHERE order_id = ? AND status = 'waiting' AND email IS NOT NULL AND EXISTS (SELECT 1 FROM orders WHERE id = checkout_recoveries.order_id AND payment_status = 'expired')${guard}
    `).bind(now, orderId, ...guardArgs),
    db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT ?, order_id, '${RECOVERY}', '{}', 'pending', 0, ? + delay_seconds, ?, ? FROM checkout_recoveries WHERE order_id = ? AND status = 'queued'${guard}
    `).bind(key, now, now, now, orderId, ...guardArgs)
  ]
}

interface RecoveryRow { email: string | null, created_at: number, payment_status: string, snapshot_json: string, currency: string, amount_total_minor: number, bought: number, later: number, recent: number, unsubscribed: number }

// The address and the mail, or `Skip` with the reason. It is decided when it leaves, so a purchase made meanwhile
// always wins. One that may have arrived counts as sent.
export async function recoveryMail (db: D1Database, catalog: Catalog, orderId: string, site: string, now: number): Promise<{ to: string, test: boolean, notice: RenderedNotice }> {
  if (!catalog.recovery) throw new Skip('disabled')
  // By the moment it was paid: an older page may be paid after leaving a newer one.
  const paidAt = "COALESCE((SELECT MIN(created_at) FROM outbox WHERE event_key >= o.id || ':payment.' AND event_key < o.id || ':payment/'), o.created_at)"
  const other = `o.id <> r.order_id AND o.created_at >= r.created_at - ${DELAYED_PAYMENT_SECONDS} AND ${paidAt} >= r.created_at`
  const theirs = '(EXISTS (SELECT 1 FROM checkout_recoveries c WHERE c.order_id = o.id AND c.email = r.email) OR EXISTS (SELECT 1 FROM order_delivery_details d WHERE d.order_id = o.id AND lower(trim(d.buyer_email)) = r.email))'
  const row = await db.prepare(`
    SELECT r.email, r.created_at, own.payment_status, own.snapshot_json, own.currency, own.amount_total_minor,
      EXISTS (SELECT 1 FROM orders o WHERE ${other} AND o.payment_status IN ('paid', 'partially_refunded', 'refunded') AND ${theirs}) AS bought,
      EXISTS (SELECT 1 FROM checkout_recoveries c WHERE c.email = r.email AND c.order_id <> r.order_id AND (c.created_at, c.order_id) > (r.created_at, r.order_id) AND c.status IN ('waiting', 'queued')) AS later,
      (EXISTS (SELECT 1 FROM checkout_recoveries c WHERE c.email = r.email AND c.status = 'sent' AND c.notified_at > ?1)
        OR EXISTS (SELECT 1 FROM checkout_recoveries c JOIN outbox n ON n.event_key = c.order_id || ':${RECOVERY}' WHERE c.email = r.email AND c.order_id <> r.order_id AND c.status = 'queued' AND n.updated_at > ?1 AND (n.last_error = 'sending' OR n.last_error LIKE 'maybe_sent:%'))) AS recent,
      EXISTS (SELECT 1 FROM contacts WHERE contacts.email = r.email AND contacts.unsubscribed_at IS NOT NULL) AS unsubscribed
    FROM checkout_recoveries r JOIN orders own ON own.id = r.order_id WHERE r.order_id = ?2
  `).bind(now - QUIET_DAYS * DAY, orderId).first<RecoveryRow>()
  if (!row?.email) throw new Skip('no_address')
  if (row.payment_status !== 'expired' || row.bought) throw new Skip('bought')
  if (row.later) throw new Skip('later_attempt')
  if (row.recent) throw new Skip('recent_reminder')
  if (row.unsubscribed) throw new Skip('unsubscribed')
  const { items, totals, locale, minorUnit, test } = JSON.parse(row.snapshot_json) as OrderSnapshot
  const language = locale ?? catalog.defaultLocale
  const t = buyerText(language)
  const r = t.recovery
  const money = (minor: number) => formatMoney(minor, row.currency, minorUnit, language)
  // The cart of the shop, not the old payment page: prices, shipping and units are looked at again.
  const link = `${catalog.origin}${catalog.returnPath}?commerce=cart&cart=${items.map(item => `${item.productId}.${item.quantity}`).join('_')}`
  return {
    to: row.email,
    test: test === true,
    notice: compose(`${r.subject} · ${site}`, [
      { text: t.greeting('') },
      { text: r.intro },
      { rows: [...items.map((item): Row => [`${item.quantity} × ${item.name}`, money(item.lineTotalMinor)]), ...(totals.shippingBaseMinor ? [[t.shipping, money(totals.shippingBaseMinor)] as Row] : []), ...(totals.addedTaxMinor ? [[t.tax, money(totals.addedTaxMinor)] as Row] : []), [t.total, money(row.amount_total_minor)]] },
      { text: `${r.button}: ${link}`, html: `<p style="margin:20px 0"><a href="${link.replaceAll('&', '&amp;')}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;font-weight:bold">${r.button}</a></p>` },
      { text: r.help },
      { text: r.why }
    ])
  }
}

export const recoveryDone = (db: D1Database, orderId: string, skipped: string | null, now: number) => db.prepare('UPDATE checkout_recoveries SET status = ?, skip_reason = ?, notified_at = ?, updated_at = ? WHERE order_id = ?').bind(skipped ? 'skipped' : 'sent', skipped, skipped ? null : now, now, orderId)

export async function purgeRecoveries (db: D1Database, now: number): Promise<number> {
  return (await db.prepare('UPDATE checkout_recoveries SET email = NULL WHERE email IS NOT NULL AND created_at < ?').bind(now - KEEP_DAYS * DAY).run()).meta.changes
}

