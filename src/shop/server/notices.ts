import { validAddress } from '../../server/forms/mime.ts'
import { DeliveryError, createMailer } from '../../server/mail/index.ts'
import type { MailMessage } from '../../server/types.ts'
import type { Catalog, NoticeKind, ShopEnv } from '../types.ts'
import { buyerNotice, merchantNotice } from './notice-mail.ts'
import type { NoticeOrder } from './notice-mail.ts'

// The outbox: each notice is a row written together with what it tells, so it is never lost nor repeated.
// Three states only (the base is SanSoul's). A notice held for a person is `pending` for the year 3000.
export const HELD = 32503680000
const ATTEMPTS = 12
const LEASE_SECONDS = 5 * 60
const SEND_TIMEOUT_MS = 20_000

export const BUYER_EVENTS: Record<string, NoticeKind> = { 'buyer.confirmation': 'paid', 'buyer.shipped': 'shipped', 'buyer.refund': 'refunded' }
const MERCHANT_EVENTS = ['payment.paid', 'payment.awaiting_address', 'payment.destination_review', 'payment.inventory_exception', 'payment.partially_refunded', 'payment.refunded']

interface OutboxRow {
  event_key: string
  order_id: string
  event_type: string
  payload_json: string
  attempts: number
  claimed_at: number
}

export type Mailer = Pick<ReturnType<typeof createMailer>, 'resolve' | 'send'>

export interface NoticeContext {
  env: ShopEnv
  db: D1Database
  catalog: Catalog
  mailer?: Mailer
  now?: () => number
}

const seconds = () => Math.floor(Date.now() / 1000)
export const notifyTo = (env: ShopEnv): string[] => (env.COMMERCE_NOTIFY_TO ?? '').split(',').map(address => address.trim()).filter(validAddress)

// Not to be sent: it ends here, with its reason.
class Skip extends Error {}
// Waits for a person: retrying alone would change nothing.
class Hold extends Error {}

const loadOrder = (db: D1Database, orderId: string) => db.prepare(`
  SELECT o.id, o.currency, o.amount_total_minor, o.refund_amount_minor, o.payment_intent_id, o.snapshot_json,
    d.buyer_name, d.buyer_email, d.buyer_phone, d.recipient_name, d.address_line1, d.address_line2, d.locality, d.administrative_area,
    d.postal_code, d.country_code, d.buyer_business_name, d.buyer_tax_id, d.recipient_phone, d.delivery_notes, s.carrier, s.tracking
  FROM orders o LEFT JOIN order_delivery_details d ON d.order_id = o.id LEFT JOIN order_shipments s ON s.order_id = o.id
  WHERE o.id = ?
`).bind(orderId).first<NoticeOrder>()

// What the panel returned in the refund that reached this total, if it was the panel.
const ownRefund = async (db: D1Database, orderId: string, total: number) => (await db.prepare("SELECT amount_minor FROM refunds WHERE order_id = ? AND status <> 'failed' AND refunded_before_minor + amount_minor = ?").bind(orderId, total).first<{ amount_minor: number }>())?.amount_minor ?? null

async function buildMessage ({ env, db, catalog }: NoticeContext, row: OutboxRow): Promise<{ kind: string, message: MailMessage }> {
  const buyer = Object.hasOwn(BUYER_EVENTS, row.event_type) ? BUYER_EVENTS[row.event_type] : null
  if (!buyer && !MERCHANT_EVENTS.includes(row.event_type)) throw new Hold('unsupported_event')
  if (buyer ? !catalog.notices.buyer[buyer] : catalog.notices.merchant === 'none') throw new Skip('disabled')
  const order = await loadOrder(db, row.order_id)
  if (!order) throw new Skip('order_missing')
  const refundTotal: unknown = JSON.parse(row.payload_json).refundAmountMinor
  const own = typeof refundTotal === 'number' ? await ownRefund(db, order.id, refundTotal) : null
  const refunded = own ?? (typeof refundTotal === 'number' ? refundTotal : null)
  // The shop does not need to be told what it has just done in its own panel.
  if (!buyer && own !== null) throw new Skip('own_refund')
  if (buyer && !validAddress(order.buyer_email)) throw new Skip('no_address')
  const shop = notifyTo(env)
  const test = env.COMMERCE_ENV !== 'live'
  // In test the address was typed by whoever was trying, and may belong to anybody: it goes to the shop.
  const to = buyer && !test ? [order.buyer_email!] : shop
  if (!to.length) throw new Hold('notify_to_missing')
  const site = new URL(catalog.origin).hostname
  const { subject, text, html } = buyer ? buyerNotice(buyer, order, catalog, site, refunded) : merchantNotice(row.event_type, order, catalog, site)
  const replyTo = buyer ? shop[0] : order.buyer_email
  return {
    kind: buyer ? 'commerce.buyer' : 'commerce.merchant',
    message: {
      fromName: catalog.notices.senderName ?? site,
      // Always the same for the same notice, whatever the attempt.
      messageId: `shop.${row.event_key.replace(/[^A-Za-z0-9.-]/g, '.')}`,
      to,
      ...(replyTo && validAddress(replyTo) ? { replyTo } : {}),
      subject: `${test ? '[Prueba] ' : ''}${subject}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
      text,
      html
    }
  }
}

const finish = (db: D1Database, row: OutboxRow, status: 'pending' | 'delivered', next: number, error: string | null, now: number) => db.prepare(`
  UPDATE outbox SET status = ?, next_attempt_at = ?, last_error = ?, claimed_at = NULL, updated_at = ?
  WHERE event_key = ? AND status = 'processing' AND claimed_at = ? AND attempts = ?
`).bind(status, next, error?.slice(0, 200) ?? null, now, row.event_key, row.claimed_at, row.attempts).run()

const HOLD_CODES = ['mail_account_missing', 'delivery_disabled']
const codeOf = (error: unknown) => String((error as { code?: unknown })?.code ?? (error as Error)?.message ?? 'unknown')

async function deliver (context: NoticeContext, row: OutboxRow, mailer: Mailer, now: () => number): Promise<string> {
  const { env, db } = context
  let sending = false
  try {
    const { kind, message } = await buildMessage(context, row)
    const authority = await mailer.resolve(env, kind, { fallback: env.COMMERCE_NOTIFY_ACCOUNT })
    if (!authority) throw new Hold('mail_unconfigured')
    await mailer.send({
      env,
      authority,
      message,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      // Written before the mail leaves: if the Worker is cut here, nobody knows whether it arrived.
      beforeSend: async () => {
        const mark = await db.prepare("UPDATE outbox SET last_error = 'sending', updated_at = ? WHERE event_key = ? AND status = 'processing' AND claimed_at = ? AND attempts = ?").bind(now(), row.event_key, row.claimed_at, row.attempts).run()
        if (!mark.meta.changes) throw new DeliveryError('claim_lost', 'hold')
        sending = true
      }
    })
    await finish(db, row, 'delivered', now(), null, now())
    return 'sent'
  } catch (error) {
    const code = codeOf(error)
    if (error instanceof Skip) {
      await finish(db, row, 'delivered', now(), `skipped:${code}`, now())
      return 'skipped'
    }
    const kind = error instanceof DeliveryError ? error.kind : null
    if (kind === 'ambiguous' || (sending && !kind)) {
      await finish(db, row, 'pending', HELD, `maybe_sent:${code}`, now())
      return 'held'
    }
    if (error instanceof Hold || kind === 'hold' || kind === 'fatal' || HOLD_CODES.includes(code) || row.attempts >= ATTEMPTS) {
      await finish(db, row, 'pending', HELD, code, now())
      console.error('shop_notice_held', row.event_type, row.order_id, code.slice(0, 120))
      return 'held'
    }
    await finish(db, row, 'pending', now() + Math.min(3600, 30 * 2 ** (row.attempts - 1)), code, now())
    return 'retry'
  }
}

// Sends what is due, one by one, each claimed just before: two at once never take the same.
export async function dispatchNotices (context: NoticeContext, { limit, orderId = null }: { limit: number, orderId?: string | null }): Promise<Record<string, number>> {
  const { db, mailer = createMailer(), now = seconds } = context
  const results: Record<string, number> = {}
  await db.prepare(`
    UPDATE outbox SET status = 'pending', claimed_at = NULL, updated_at = ?1,
      next_attempt_at = CASE WHEN last_error = 'sending' THEN ${HELD} ELSE ?1 END,
      last_error = CASE WHEN last_error = 'sending' THEN 'maybe_sent:interrupted' ELSE 'interrupted' END
    WHERE status = 'processing' AND claimed_at < ?2
  `).bind(now(), now() - LEASE_SECONDS).run()
  for (let turn = 0; turn < limit; turn++) {
    const at = now()
    const row = await db.prepare(`
      UPDATE outbox SET status = 'processing', claimed_at = ?1, attempts = attempts + 1, last_error = NULL, updated_at = ?1
      WHERE status = 'pending' AND event_key = (
        SELECT event_key FROM outbox WHERE status = 'pending' AND next_attempt_at <= ?1 ${orderId ? 'AND order_id = ?2' : ''}
        ORDER BY next_attempt_at, event_key LIMIT 1
      )
      RETURNING event_key, order_id, event_type, payload_json, attempts, claimed_at
    `).bind(at, ...(orderId ? [orderId] : [])).first<OutboxRow>()
    if (!row) break
    const result = await deliver(context, row, mailer, now)
    results[result] = (results[result] ?? 0) + 1
  }
  return results
}

// Held for lack of a mail account or an address: once fixed, a person lets them go. The ones that may have
// arrived are not here: each is decided apart.
export async function releaseHeld (db: D1Database, now: number): Promise<number> {
  const result = await db.prepare(`
    UPDATE outbox SET next_attempt_at = ?1, attempts = 0, updated_at = ?1
    WHERE status = 'pending' AND next_attempt_at = ${HELD} AND COALESCE(last_error, '') NOT LIKE 'maybe_sent:%'
  `).bind(now).run()
  return result.meta.changes
}

export async function releaseNotice (db: D1Database, orderId: string, eventKey: string, now: number): Promise<boolean> {
  const result = await db.prepare(`
    UPDATE outbox SET next_attempt_at = ?1, attempts = 0, last_error = NULL, updated_at = ?1
    WHERE event_key = ?2 AND order_id = ?3 AND status = 'pending'
  `).bind(now, eventKey, orderId).run()
  return result.meta.changes === 1
}
