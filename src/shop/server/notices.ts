import { validAddress } from '../../server/forms/mime.ts'
import { DeliveryError, createMailer } from '../../server/mail/index.ts'
import { timingSafeEqual } from '../../server/forms/http.ts'
import type { MailMessage, WaitContext } from '../../server/types.ts'
import type { Catalog, NoticeKind, OrderSnapshot, ShopEnv } from '../types.ts'
import { ShopError, jsonResponse, methodNotAllowed } from './http.ts'
import { attachmentOf, deliveryStatement, documentOf, fileDocument, isFiling, isIssue, issueDocuments } from './invoice-copies.ts'
import { buyerNotice, documentNotice, merchantNotice } from './notice-mail.ts'
import type { NoticeOrder } from './notice-mail.ts'
import { isAudience, syncContact } from './contacts.ts'
import { Hold, Skip } from './outcomes.ts'
import { paymentWays, quoteFilename, quoteMail, renderQuotePdf } from './quote-document.ts'
import { currentToken, quoteUrl } from './quote-links.ts'
import { requireQuotes } from './quotes.ts'
import type { QuoteData, QuoteRow } from './quotes.ts'
import { RECOVERY, recoveryDone, recoveryMail } from './recovery.ts'
import { hmacSha256Hex } from './signature.ts'

// The outbox: each notice is a row written together with what it tells, so it is never lost nor repeated.
// Three states only (the base is SanSoul's). A notice held for a person is `pending` for the year 3000.
export const HELD = 32503680000
const ATTEMPTS = 12
const LEASE_SECONDS = 5 * 60
const SEND_TIMEOUT_MS = 20_000

export const BUYER_EVENTS: Record<string, NoticeKind> = { 'buyer.confirmation': 'paid', 'buyer.shipped': 'shipped', 'buyer.refund': 'refunded' }
const MERCHANT_EVENTS = ['payment.paid', 'payment.awaiting_address', 'payment.destination_review', 'payment.inventory_exception', 'payment.partially_refunded', 'payment.refunded']

// The mails of the quotes wait in a table of their own, which works the same.
type Queue = 'outbox' | 'quote_outbox'
const QUEUES: Queue[] = ['outbox', 'quote_outbox']

interface OutboxRow {
  queue: Queue
  event_key: string
  // Of the order, or of the quote.
  order_id: string
  quote_id?: string
  event_type: string
  payload_json: string
  attempts: number
  claimed_at: number
  created_at: number
}

export type Mailer = Pick<ReturnType<typeof createMailer>, 'resolve' | 'send' | 'driveAuthority' | 'gmail'>

export interface NoticeContext {
  env: ShopEnv
  db: D1Database
  catalog: Catalog
  mailer?: Mailer
  now?: () => number
}

const seconds = () => Math.floor(Date.now() / 1000)
export const notifyTo = (env: ShopEnv): string[] => (env.COMMERCE_NOTIFY_TO ?? '').split(',').map(address => address.trim()).filter(validAddress)

const loadOrder = (db: D1Database, orderId: string) => db.prepare(`
  SELECT o.id, o.fulfillment_status, o.currency, o.amount_total_minor, o.refund_amount_minor, o.payment_intent_id, o.snapshot_json,
    d.buyer_name, d.buyer_email, d.buyer_phone, d.recipient_name, d.address_line1, d.address_line2, d.locality, d.administrative_area,
    d.postal_code, d.country_code, d.buyer_business_name, d.buyer_tax_id, d.recipient_phone, d.delivery_notes, d.id_document, s.carrier, s.tracking,
    b.address_json AS billing_address, r.result_json AS rate_json
  FROM orders o LEFT JOIN order_delivery_details d ON d.order_id = o.id LEFT JOIN order_shipments s ON s.order_id = o.id
    LEFT JOIN order_billing b ON b.order_id = o.id LEFT JOIN order_rates r ON r.order_id = o.id
  WHERE o.id = ?
`).bind(orderId).first<NoticeOrder>()

// What the panel returned in the refund that reached this total, if it was the panel.
const ownRefund = async (db: D1Database, orderId: string, total: number) => (await db.prepare("SELECT amount_minor FROM refunds WHERE order_id = ? AND status <> 'failed' AND refunded_before_minor + amount_minor = ?").bind(orderId, total).first<{ amount_minor: number }>())?.amount_minor ?? null

// What went back this time, when Stripe did it: its events only tell the total so far.
const externalRefund = async (db: D1Database, orderId: string, total: number) => total - ((await db.prepare("SELECT MAX(payload_json ->> 'refundAmountMinor') AS before FROM outbox WHERE event_key >= ?1 || ':payment.refund:' AND event_key < ?1 || ':payment.refund;' AND (payload_json ->> 'refundAmountMinor') < ?2").bind(orderId, total).first<{ before: number | null }>())?.before ?? 0)

interface Built { kind: string, message: MailMessage }

// A mail to somebody who has not bought yet: a quote, or the reminder of a purchase.
function toBuyer ({ env, catalog }: NoticeContext, row: OutboxRow, to: string, { subject, text, html }: { subject: string, text: string, html: string }, test: boolean, attachments?: MailMessage['attachments']): Built {
  const shop = notifyTo(env)
  if (test && !shop.length) throw new Hold('notify_to_missing')
  if (!validAddress(to)) throw new Skip('no_address')
  return {
    kind: 'commerce.buyer',
    message: {
      fromName: catalog.notices.senderName ?? new URL(catalog.origin).hostname,
      messageId: messageId(row),
      to: test ? shop : [to],
      ...(shop[0] ? { replyTo: shop[0] } : {}),
      subject: subjectOf(subject, test),
      text,
      html,
      ...(attachments ? { attachments } : {})
    }
  }
}

// The quote as it was sent: edited, cancelled or sent again since, this mail is no longer the one to read.
async function quoteMessage (context: NoticeContext, row: OutboxRow): Promise<Built> {
  const { env, db } = context
  const catalog = requireQuotes(context.catalog)
  const quote = await db.prepare('SELECT * FROM quotes WHERE id = ?').bind(row.quote_id!).first<QuoteRow>()
  const { version, test } = JSON.parse(row.payload_json)
  if (!quote || quote.status !== 'sent' || quote.version !== version) throw new Skip('outdated')
  const token = await currentToken(env, quote)
  if (!token) throw new Hold('link_changed')
  const data = JSON.parse(quote.data_json) as QuoteData
  const ways = paymentWays(catalog, env, data)
  const notice = quoteMail(quote, data, catalog, quoteUrl(catalog.origin, token), ways, new URL(catalog.origin).hostname)
  return toBuyer(context, row, data.customer.email, notice, test === true || env.COMMERCE_ENV !== 'live', [{ name: quoteFilename(quote), type: 'application/pdf', bytes: renderQuotePdf(quote, data, catalog, quote.sent_at!, ways) }])
}

// Always the same for the same notice, whatever the attempt.
const messageId = (row: OutboxRow) => `shop.${row.event_key.replace(/[^A-Za-z0-9.-]/g, '.')}`
const subjectOf = (subject: string, test: boolean) => `${test ? '[Prueba] ' : ''}${subject}`.replace(/[\r\n]+/g, ' ').slice(0, 200)

async function buildMessage (context: NoticeContext, row: OutboxRow, now: number): Promise<Built> {
  const { env, db, catalog } = context
  if (row.queue === 'quote_outbox') return quoteMessage(context, row)
  if (row.event_type === RECOVERY) {
    const { to, test, notice } = await recoveryMail(db, catalog, row.order_id, new URL(catalog.origin).hostname, now)
    return toBuyer(context, row, to, notice, test || env.COMMERCE_ENV !== 'live')
  }
  const document = row.event_type === 'invoice.buyer' ? await documentOf(db, row) : null
  const kind = Object.hasOwn(BUYER_EVENTS, row.event_type) ? BUYER_EVENTS[row.event_type] : null
  const buyer = Boolean(kind || document)
  if (!buyer && !MERCHANT_EVENTS.includes(row.event_type)) throw new Hold('unsupported_event')
  if (!document && (kind ? !catalog.notices.buyer[kind] : catalog.notices.merchant === 'none')) throw new Skip('disabled')
  const order = await loadOrder(db, row.order_id)
  if (!order) throw new Skip('order_missing')
  const refundTotal: unknown = JSON.parse(row.payload_json).refundAmountMinor
  const own = typeof refundTotal === 'number' ? await ownRefund(db, order.id, refundTotal) : null
  const refunded = own ?? (buyer && typeof refundTotal === 'number' ? await externalRefund(db, order.id, refundTotal) : null)
  // The shop does not need to be told what it has just done in its own panel.
  if (!buyer && own !== null) throw new Skip('own_refund')
  // It waited so long that there is nothing left to prepare.
  if (!buyer && typeof refundTotal !== 'number' && ['shipped', 'cancelled'].includes(order.fulfillment_status)) throw new Skip('outdated')
  if (buyer && !validAddress(order.buyer_email)) throw new Skip('no_address')
  const shop = notifyTo(env)
  const test = env.COMMERCE_ENV !== 'live' || Boolean((JSON.parse(order.snapshot_json) as OrderSnapshot).test)
  // In test the address was typed by whoever was trying, and may belong to anybody: it goes to the shop.
  const to = buyer && !test ? [order.buyer_email!] : shop
  if (!to.length) throw new Hold('notify_to_missing')
  const site = new URL(catalog.origin).hostname
  const { subject, text, html } = document ? documentNotice(document, order, catalog, site) : kind ? buyerNotice(kind, order, catalog, site, refunded) : merchantNotice(row.event_type, order, catalog, site)
  const replyTo = buyer ? shop[0] : catalog.notices.merchant === 'full' ? order.buyer_email : null
  return {
    kind: buyer ? 'commerce.buyer' : 'commerce.merchant',
    message: {
      fromName: catalog.notices.senderName ?? site,
      messageId: messageId(row),
      to,
      ...(replyTo && validAddress(replyTo) ? { replyTo } : {}),
      subject: subjectOf(subject, test),
      text,
      html,
      ...(document ? { attachments: [attachmentOf(document, catalog)] } : {})
    }
  }
}

const finish = (db: D1Database, row: OutboxRow, status: 'pending' | 'delivered', next: number, error: string | null, now: number, extra: D1PreparedStatement[] = []) => db.batch([db.prepare(`
  UPDATE ${row.queue} SET status = ?, next_attempt_at = ?, last_error = ?, claimed_at = NULL, updated_at = ?
  WHERE event_key = ? AND status = 'processing' AND claimed_at = ? AND attempts = ?
`).bind(status, next, error?.slice(0, 200) ?? null, now, row.event_key, row.claimed_at, row.attempts), ...extra])

const HOLD_CODES = ['mail_account_missing', 'delivery_disabled']
const codeOf = (error: unknown) => String((error as { code?: unknown })?.code ?? (error as Error)?.message ?? 'unknown')

async function deliver (context: NoticeContext, row: OutboxRow, mailer: Mailer, now: () => number): Promise<string> {
  const { env, db } = context
  let sending = false
  let late: Skip | null = null
  try {
    if (isIssue(row.event_type)) {
      await issueDocuments(db, context.catalog, row, now())
      await finish(db, row, 'delivered', now(), null, now())
      return 'issued'
    }
    if (isFiling(row.event_type)) {
      const link = await fileDocument(env, db, context.catalog, row, mailer)
      await finish(db, row, 'delivered', now(), null, now(), [deliveryStatement(db, row, link, now())])
      return 'filed'
    }
    if (isAudience(row.event_type)) {
      await syncContact(env, db, context.catalog, row.event_type, row.order_id)
      await finish(db, row, 'delivered', now(), null, now())
      return 'synced'
    }
    const { kind, message } = await buildMessage(context, row, now())
    const authority = await mailer.resolve(env, kind, { fallback: env.COMMERCE_NOTIFY_ACCOUNT })
    if (!authority) throw new Hold('mail_unconfigured')
    await mailer.send({
      env,
      authority,
      message,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      // Written before the mail leaves: if the Worker is cut here, nobody knows whether it arrived.
      beforeSend: async () => {
        // Connecting takes a while, and in that time they may have bought.
        if (row.event_type === RECOVERY) {
          await recoveryMail(db, context.catalog, row.order_id, '', now()).catch(error => {
            if (error instanceof Skip) late = error
            throw error
          })
        }
        const mark = await db.prepare(`UPDATE ${row.queue} SET last_error = 'sending', updated_at = ? WHERE event_key = ? AND status = 'processing' AND claimed_at = ? AND attempts = ?`).bind(now(), row.event_key, row.claimed_at, row.attempts).run()
        if (!mark.meta.changes) throw new DeliveryError('claim_lost', 'hold')
        sending = true
      }
    })
    await finish(db, row, 'delivered', now(), null, now(), row.event_type === 'invoice.buyer' ? [deliveryStatement(db, row, null, now())] : row.event_type === RECOVERY ? [recoveryDone(db, row.order_id, null, now())] : [])
    return 'sent'
  } catch (caught) {
    // The mail provider may have wrapped it.
    const error = late ?? caught
    const code = codeOf(error)
    if (error instanceof Skip) {
      await finish(db, row, 'delivered', now(), `skipped:${code}`, now(), row.event_type === RECOVERY ? [recoveryDone(db, row.order_id, code, now())] : [])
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

async function claim (db: D1Database, queue: Queue, now: number): Promise<OutboxRow | null> {
  const row = await db.prepare(`
    UPDATE ${queue} SET status = 'processing', claimed_at = ?1, attempts = attempts + 1, last_error = NULL, updated_at = ?1
    WHERE status = 'pending' AND event_key = (
      SELECT event_key FROM ${queue} WHERE status = 'pending' AND next_attempt_at <= ?1
      ORDER BY next_attempt_at, event_key LIMIT 1
    )
    RETURNING *
  `).bind(now).first<OutboxRow>()
  return row && { ...row, queue, order_id: row.order_id ?? row.quote_id }
}

// Sends what is due, one by one, each claimed just before: two at once never take the same.
export async function dispatchNotices (context: NoticeContext, { limit }: { limit: number }): Promise<Record<string, number>> {
  const { db, mailer = createMailer(), now = seconds } = context
  const results: Record<string, number> = {}
  await db.batch(QUEUES.map(queue => db.prepare(`
    UPDATE ${queue} SET status = 'pending', claimed_at = NULL, updated_at = ?1,
      next_attempt_at = CASE WHEN last_error = 'sending' OR attempts >= ${ATTEMPTS} THEN ${HELD} ELSE ?1 END,
      last_error = CASE WHEN last_error = 'sending' THEN 'maybe_sent:interrupted' ELSE 'interrupted' END
    WHERE status = 'processing' AND claimed_at < ?2
  `).bind(now(), now() - LEASE_SECONDS)))
  for (let turn = 0; turn < limit; turn++) {
    const row = await claim(db, 'outbox', now()) ?? await claim(db, 'quote_outbox', now())
    if (!row) break
    const result = await deliver(context, row, mailer, now)
    results[result] = (results[result] ?? 0) + 1
  }
  return results
}

// Held for lack of a mail account or an address: once fixed, a person lets them go. The ones that may have
// arrived are not here: each is decided apart.
export async function releaseHeld (db: D1Database, now: number): Promise<number> {
  const results = await db.batch(QUEUES.map(queue => db.prepare(`
    UPDATE ${queue} SET next_attempt_at = ?1, attempts = 0, updated_at = ?1
    WHERE status = 'pending' AND next_attempt_at = ${HELD} AND COALESCE(last_error, '') NOT LIKE 'maybe_sent:%'
  `).bind(now)))
  return results.reduce((sum, result) => sum + result.meta.changes, 0)
}

export async function releaseNotice (db: D1Database, orderId: string, eventKey: string, now: number): Promise<boolean> {
  const result = await db.prepare(`
    UPDATE outbox SET next_attempt_at = ?1, attempts = 0, last_error = NULL, updated_at = ?1
    WHERE event_key = ?2 AND order_id = ?3 AND status = 'pending'
  `).bind(now, eventKey, orderId).run()
  return result.meta.changes === 1
}

// --- One mail per invocation ---
// Encrypting one mail takes most of the 10 ms of CPU of the Free plan. So who has a notice to send (Stripe's
// event, an action of the panel, the cron) only calls the shop's own address, and each of those calls sends
// one mail in its own invocation and calls the next.

const MAX_TURNS = 12
const TURN_SECONDS = 120
export const NOTICES_PATH = '/api/commerce/notices'

const turnSignature = (env: ShopEnv, turn: number, at: number) => hmacSha256Hex(`notices:${turn}:${at}`, env.COMMERCE_RATE_LIMIT_SALT!)

// Also the ones a cut left halfway, which `dispatchNotices` picks up.
export async function countDue (db: D1Database, now: number): Promise<number> {
  const count = (queue: Queue) => `(SELECT COUNT(*) FROM ${queue} WHERE (status = 'pending' AND next_attempt_at <= ?1) OR (status = 'processing' AND claimed_at < ?2))`
  return (await db.prepare(`SELECT ${QUEUES.map(count).join(' + ')} AS n`).bind(now, now - LEASE_SECONDS).first<{ n: number }>())!.n
}

async function callTurn (env: ShopEnv, origin: string, turn: number): Promise<boolean> {
  if (!env.COMMERCE_RATE_LIMIT_SALT) return false
  const at = seconds()
  try {
    const response = await fetch(`${origin}${NOTICES_PATH}`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { 'x-shop-turn': `${turn}.${at}.${await turnSignature(env, turn, at)}` }
    })
    await response.body?.cancel()
    return response.status === 202
  } catch {
    return false
  }
}

// `origin`: an address that reaches this Worker. If it does not (a domain that still points elsewhere), one
// mail goes from here and the cron sends the rest.
export async function wakeNotices (context: NoticeContext, origin: string, turn = 0): Promise<void> {
  try {
    // The first call does not look whether there is anything: it is asked right after writing it.
    if ((turn && !await countDue(context.db, seconds())) || await callTurn(context.env, origin, turn)) return
    await dispatchNotices(context, { limit: 1 })
  } catch (error) {
    console.error('shop_notices_error', String((error as Error)?.message).slice(0, 200))
  }
}

// POST /api/commerce/notices: only the shop itself, with its signature.
export async function handleNotices (request: Request, context: NoticeContext, wait?: WaitContext): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  const [, turn, at, signature] = (request.headers.get('x-shop-turn') ?? '').match(/^(\d{1,2})\.(\d{10})\.([0-9a-f]{64})$/) ?? []
  if (!signature || !context.env.COMMERCE_RATE_LIMIT_SALT || Math.abs(seconds() - Number(at)) > TURN_SECONDS ||
    !timingSafeEqual(signature, await turnSignature(context.env, Number(turn), Number(at)))) throw new ShopError('forbidden', 403)
  const work = async () => {
    const done = await dispatchNotices(context, { limit: 1 })
    if (Object.keys(done).length && Number(turn) < MAX_TURNS) await wakeNotices(context, new URL(request.url).origin, Number(turn) + 1)
  }
  const pending = work().catch(error => console.error('shop_notices_error', String((error as Error)?.message).slice(0, 200)))
  if (wait) wait.waitUntil(pending)
  else await pending
  return jsonResponse({ ok: true }, 202)
}
