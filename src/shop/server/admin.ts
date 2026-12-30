import { FormsError, isSameOrigin, timingSafeEqual } from '../../server/forms/http.ts'
import { authorize, isEditor } from '../../server/forms/admin.ts'
import type { Manifest, WaitContext } from '../../server/types.ts'
import type { Catalog, OrderRow, OrderSnapshot, ShopEnv } from '../types.ts'
import { trackedItems } from './catalog.ts'
import { listContacts, unsubscribeContact } from './contacts.ts'
import { euSales } from './eu-sales.ts'
import { readFiscalBuyer, validTaxId } from './fiscal-buyer.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, requireDatabase } from './http.ts'
import { InvoiceError } from './invoice-data.ts'
import { invoiceFilename, numberText, renderInvoicePdf } from './invoice-pdf.ts'
import type { InvoiceRow } from './invoice-pdf.ts'
import { deliveriesStatement, issueOrderInvoice, issuesInvoices, loadInvoice, replaceInvoice, replacedBy, requireInvoices, summaryStatement } from './invoices.ts'
import type { InvoiceSummary } from './invoices.ts'
import { PRODUCT_ID as UUID } from './limits.ts'
import { reconcile } from './maintenance.ts'
import { HELD, countDue, dispatchNotices, releaseHeld, releaseNotice, wakeNotices } from './notices.ts'
import type { NoticeContext } from './notices.ts'
import { invoiceNotice, noticeStatement } from './orders.ts'
import { refundOrder, refundableLines } from './refunds.ts'
import type { RefundItemRow, RefundRow } from './refunds.ts'
import { handleQuotesAdmin } from './quotes-admin.ts'
import { lineKey } from './quotes.ts'
import { regionName } from './regions.ts'
import { settleWithStripe } from './settle.ts'

// `/api/commerce/admin/*`: what /admin/orders/ reads and does. The same people as the rest of the panel
// (GitHub or an access session), except whoever only attends the forms.

export interface AdminContext {
  // Manifest of the site, with who may enter (`virtual:sansolea/forms`).
  forms: Manifest
  ctx?: WaitContext
}

// What the automation token may do; everything else needs a person.
const AUTOMATION = ['reconcile', 'outbox/dispatch']

async function requireAccess (request: Request, env: ShopEnv, forms: Manifest, path: string): Promise<'person' | 'automation'> {
  const [, bearer] = (request.headers.get('authorization') ?? '').match(/^Bearer\s+(\S{20,400})$/i) ?? []
  const token = env.COMMERCE_ADMIN_TOKEN
  // Never the one of the forms: each opens only its own door.
  if (bearer && token && token.length >= 32 && token !== env.FORMS_ADMIN_TOKEN && timingSafeEqual(bearer, token)) {
    if (request.method === 'POST' && AUTOMATION.includes(path)) return 'automation'
    throw new ShopError('forbidden', 403)
  }
  let actor
  try {
    actor = await authorize(request, env, { manifest: forms, fetch: (...args) => globalThis.fetch(...args), now: Date.now })
  } catch (error) {
    throw error instanceof FormsError ? new ShopError(error.code, error.status) : error
  }
  if (!isEditor(actor)) throw new ShopError('forbidden', 403)
  return 'person'
}

// --- Reading ---

const PAID = "o.payment_status IN ('paid', 'partially_refunded')"
const VIEWS: Record<string, string> = {
  todo: `${PAID} AND o.fulfillment_status IN ('awaiting_payment', 'ready', 'manufacturing', 'inventory_exception')`,
  review: `${PAID} AND o.fulfillment_status IN ('awaiting_payment', 'inventory_exception')`,
  ready: `${PAID} AND o.fulfillment_status = 'ready'`,
  manufacturing: `${PAID} AND o.fulfillment_status = 'manufacturing'`,
  shipped: "o.fulfillment_status = 'shipped'",
  refunded: "o.payment_status IN ('partially_refunded', 'refunded')",
  documents: `${PAID} AND NOT EXISTS (SELECT 1 FROM order_documents WHERE order_id = o.id)`,
  all: "o.payment_status IN ('paid', 'partially_refunded', 'refunded')",
  unpaid: "o.payment_status IN ('pending', 'failed', 'expired')"
}

// Page of a listing, from the newest. The cursor is the last order seen, so a new one does not move the rest.
function listing (url: URL, max: number) {
  const view = url.searchParams.get('view') ?? 'todo'
  if (!Object.hasOwn(VIEWS, view)) throw new ShopError('invalid_view')
  const limit = Math.min(max, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || max))
  const where = [VIEWS[view]]
  const args: unknown[] = []
  const cursor = url.searchParams.get('cursor')
  if (cursor) {
    const [, created, id] = cursor.match(/^(\d{1,12}):([0-9a-f-]{36})$/) ?? []
    if (!id) throw new ShopError('invalid_cursor')
    where.push('(o.created_at, o.id) < (?, ?)')
    args.push(Number(created), id)
  }
  const search = (url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 100)
  if (search) {
    // `instr`, because D1 does not admit a LIKE of more than 50 bytes.
    where.push("instr(lower(o.id || ' ' || COALESCE(d.buyer_name, '') || ' ' || COALESCE(d.buyer_email, '') || ' ' || COALESCE(d.recipient_name, '') || ' ' || COALESCE(d.buyer_business_name, '') || ' ' || COALESCE(d.postal_code, '') || ' ' || COALESCE(s.tracking, '')), ?) > 0")
    args.push(search)
  }
  return {
    limit,
    args: [...args, limit + 1],
    sql: `FROM orders o LEFT JOIN order_delivery_details d ON d.order_id = o.id LEFT JOIN order_shipments s ON s.order_id = o.id WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`
  }
}

function page <T extends { id: string, created_at: number }> (rows: T[], limit: number) {
  const orders = rows.slice(0, limit)
  const last = orders.at(-1)
  return { orders, cursor: rows.length > limit && last ? `${last.created_at}:${last.id}` : null }
}

async function listOrders (db: D1Database, catalog: Catalog, env: ShopEnv, url: URL) {
  const { sql, args, limit } = listing(url, 30)
  const [rows, counts, held] = await db.batch<any>([
    db.prepare(`
      SELECT o.id, o.created_at, o.payment_status, o.fulfillment_status, o.amount_total_minor, o.refund_amount_minor, o.currency,
        COALESCE(d.buyer_name, d.recipient_name) AS buyer, d.country_code AS country,
        (SELECT group_concat((value ->> 'quantity') || ' × ' || (value ->> 'name'), ', ') FROM json_each(o.snapshot_json, '$.items')) AS items,
        EXISTS (SELECT 1 FROM order_documents WHERE order_id = o.id) AS documents
      ${sql}
    `).bind(...args),
    db.prepare("SELECT fulfillment_status AS state, COUNT(*) AS n FROM orders WHERE fulfillment_status IN ('awaiting_payment', 'ready', 'manufacturing', 'inventory_exception') AND payment_status IN ('paid', 'partially_refunded') GROUP BY fulfillment_status"),
    db.prepare(`SELECT COUNT(*) AS n, SUM(last_error LIKE 'maybe_sent:%') AS doubtful FROM (SELECT last_error FROM outbox WHERE status = 'pending' AND next_attempt_at = ${HELD} UNION ALL SELECT last_error FROM quote_outbox WHERE status = 'pending' AND next_attempt_at = ${HELD})`)
  ])
  return {
    ...page(rows.results, limit),
    counts: Object.fromEntries(counts.results.map((row: any) => [row.state, row.n])),
    held: { total: held.results[0].n, doubtful: held.results[0].doubtful ?? 0 },
    test: env.COMMERCE_ENV !== 'live',
    documents: catalog.documents,
    drive: Boolean(catalog.invoices?.drive),
    advisor: Boolean(catalog.invoices?.advisor),
    eu_sales: catalog.euSalesLimitMinor !== undefined,
    quotes: Boolean(catalog.quotes && catalog.seller),
    contacts: Boolean(catalog.contacts),
    stock: catalog.products.some(product => product.stock !== undefined),
    minor_unit: catalog.minorUnit
  }
}

// Raw rows: the panel writes the file, with the dates and the numbers of whoever downloads it.
async function exportOrders (db: D1Database, url: URL) {
  const { sql, args, limit } = listing(url, 100)
  const { results } = await db.prepare(`
    SELECT o.id, o.created_at, o.payment_status, o.fulfillment_status, o.amount_total_minor, o.refund_amount_minor, o.currency, o.payment_intent_id,
      json_extract(o.snapshot_json, '$.items') AS items, json_extract(o.snapshot_json, '$.totals') AS totals, o.snapshot_json ->> '$.quote.reference' AS quote, o.snapshot_json ->> '$.paymentMethod' AS payment_method, COALESCE(o.snapshot_json ->> '$.minorUnit', 2) AS minor_unit,
      (SELECT json_group_array(json_object('item', i.item, 'amount_minor', i.amount_minor)) FROM refund_items i JOIN refunds r ON r.id = i.refund_id WHERE r.order_id = o.id AND r.status = 'done') AS refunded_items,
      d.buyer_name, d.buyer_email, d.buyer_phone, d.buyer_business_name, d.buyer_tax_id, d.recipient_name, d.address_line1, d.address_line2, d.postal_code, d.locality, d.administrative_area, d.country_code,
      s.carrier, s.tracking, s.shipped_at
    ${sql}
  `).bind(...args).all<any>()
  return page(results.map(row => ({ ...row, administrative_area: regionName(row.country_code, row.administrative_area) })), limit)
}

const PAID_ONCE = ['paid', 'partially_refunded', 'refunded']

// The documents of an order, which one is in force and what can still be done.
function invoicing (catalog: Catalog, order: OrderRow, refunds: RefundRow[], rows: InvoiceSummary[], deliveries: any[]) {
  const text = (row: InvoiceSummary) => numberText(row.series, row.number, row.digits ?? undefined)
  const invoice = rows.find(row => row.reference === 'order')
  const own = issuesInvoices(catalog)
  const credited = order.refund_amount_minor > 0 || refunds.some(refund => refund.status !== 'failed') || rows.some(row => row.kind === 'credit_note')
  return {
    invoices: rows.map(row => {
      const other = replacedBy(row, rows)
      return {
        id: row.id,
        number: text(row),
        // A negative full invoice is, for whoever looks, the document of a refund.
        refund: row.total_minor < 0,
        date: row.date,
        total_minor: row.total_minor,
        tax_id: row.tax_id,
        name: row.name,
        replaced_by: other ? text(other) : null,
        deliveries: deliveries.filter(({ invoice_id: id }) => id === row.id).map(({ destination, link, delivered_at }) => ({ destination, link, delivered_at }))
      }
    }),
    can_invoice: own && !invoice && PAID_ONCE.includes(order.payment_status),
    // With the data already printed, to start the form with them.
    can_add_tax_id: own && invoice && !invoice.tax_id && !replacedBy(invoice, rows) && !credited ? { name: invoice.name ?? '', address: JSON.parse(invoice.address ?? '[]') as string[] } : null
  }
}

async function orderDetail (db: D1Database, catalog: Catalog, orderId: string) {
  const one = (sql: string) => db.prepare(sql).bind(orderId)
  const [orders, details, shipments, refunds, refundItems, outbox, documents, invoices, deliveries, rates, evidence, billing] = await db.batch<any>([
    one('SELECT * FROM orders WHERE id = ?'),
    one('SELECT * FROM order_delivery_details WHERE order_id = ?'),
    one('SELECT carrier, tracking, shipped_at FROM order_shipments WHERE order_id = ?'),
    one('SELECT id, amount_minor, status, reason, error, provider_ref, created_at FROM refunds WHERE order_id = ? ORDER BY created_at DESC'),
    one('SELECT i.* FROM refund_items i JOIN refunds r ON r.id = i.refund_id WHERE r.order_id = ?'),
    // By the range of its key, which starts with the order: the table has no index by order.
    db.prepare("SELECT event_key, event_type, status, attempts, next_attempt_at, last_error, updated_at FROM outbox WHERE event_key >= ?1 || ':' AND event_key < ?1 || ';' ORDER BY created_at, event_key").bind(orderId),
    one('SELECT sent_at FROM order_documents WHERE order_id = ?'),
    summaryStatement(db, orderId),
    deliveriesStatement(db, orderId),
    one('SELECT postal_code, result_json FROM order_rates WHERE order_id = ?'),
    one('SELECT country, tax_id, checked_at, request_identifier, name, address FROM order_tax_evidence WHERE order_id = ?'),
    one('SELECT tax_id, name, address_json FROM order_billing WHERE order_id = ?')
  ])
  const order: OrderRow | undefined = orders.results[0]
  if (!order) throw new ShopError('order_not_found', 404)
  const snapshot = JSON.parse(order.snapshot_json) as OrderSnapshot
  const refundRows: RefundRow[] = refunds.results
  const itemRows: RefundItemRow[] = refundItems.results
  const done = itemRows.filter(row => refundRows.some(refund => refund.id === row.refund_id && refund.status === 'done'))
  const { order_id: _order, source: _source, updated_at: _updated, ...delivery } = details.results[0] ?? {}
  const [rate] = rates.results
  const [company] = billing.results
  return {
    order: {
      id: order.id,
      created_at: order.created_at,
      payment_status: order.payment_status,
      fulfillment_status: order.fulfillment_status,
      currency: order.currency,
      minor_unit: snapshot.minorUnit ?? catalog.minorUnit,
      total_minor: order.amount_total_minor,
      refunded_minor: order.refund_amount_minor,
      payment_intent: order.payment_intent_id,
      has_session: Boolean(order.session_id),
      items: snapshot.items.map(({ productId, sku, code, name, quantity, unitAmountMinor, lineTotalMinor, weightGrams }, index) => ({ id: lineKey(snapshot, { productId }, index), sku, code, name, quantity, unit_minor: unitAmountMinor, total_minor: lineTotalMinor, weight_grams: weightGrams, dimensions_cm: catalog.products.find(product => product.id === productId)?.dimensionsCm })),
      discount_minor: snapshot.totals.discountMinor ?? 0,
      shipping_minor: snapshot.totals.shippingBaseMinor,
      added_tax_minor: snapshot.totals.addedTaxMinor,
      tax_minor: snapshot.totals.taxMinor,
      terms: snapshot.terms ?? null,
      quote: snapshot.quote ? { id: snapshot.quote.id, reference: snapshot.quote.reference } : null,
      transfer: snapshot.paymentMethod === 'transfer',
      delivery: details.results.length ? { ...delivery, administrative_area: regionName(delivery.country_code, delivery.administrative_area) } : null,
      // Customs send the parcel back with a wrong one, so it is said before shipping.
      id_document: snapshot.totals.destination.idDocument ? { value: delivery.id_document ?? null, ok: Boolean(delivery.id_document && validTaxId(delivery.id_document)) } : null,
      rate: rate ? { postal_code: rate.postal_code, ...JSON.parse(rate.result_json) } : null,
      vat_check: evidence.results[0] ?? null,
      company: company ? { tax_id: company.tax_id, name: company.name, address: JSON.parse(company.address_json) } : null,
      face_invoice: snapshot.faceInvoice === true,
      shipment: shipments.results[0] ?? null,
      refundable: refundableLines(snapshot, done),
      refunds: refundRows.map(refund => ({ ...refund, items: itemRows.filter(row => row.refund_id === refund.id).map(({ item, quantity, amount_minor }) => ({ item, quantity, amount_minor })) })),
      notices: outbox.results.map(({ next_attempt_at: next, ...row }: any) => ({ ...row, next_attempt_at: next === HELD ? null : next, held: row.status === 'pending' && next === HELD })),
      ...invoicing(catalog, order, refundRows, invoices.results, deliveries.results),
      documents_sent_at: catalog.documents ? documents.results[0]?.sent_at ?? null : undefined
    }
  }
}

// --- Orders ---

interface Action { db: D1Database, env: ShopEnv, catalog: Catalog, order: OrderRow, body: any, now: number }

function optionalText (value: unknown, max: number): string | null {
  if (value === undefined || value === null || value === '') return null
  // One line: it goes to a mail and to a file.
  if (typeof value !== 'string' || value.length > max || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new ShopError('invalid_shipment')
  return value.trim() || null
}

// Part was returned after that screen was opened: what is to be sent is no longer what it shows.
function sameRefunds (order: OrderRow, body: any): void {
  if (body.refunded_minor !== order.refund_amount_minor) throw new ShopError('order_state_changed', 409)
}

const NO_OPEN_REFUND = "NOT EXISTS (SELECT 1 FROM refunds WHERE order_id = orders.id AND status = 'requested')"

// Each one writes only if the order is still in a state that admits it: two people, or two clicks, at once do
// it once. `changes() > 0` ties what follows to that first write, inside the same batch.
const ACTIONS: Record<string, (action: Action) => Promise<void>> = {
  async manufacture ({ db, order, now }) {
    const result = await db.prepare("UPDATE orders SET fulfillment_status = 'manufacturing', updated_at = ? WHERE id = ? AND fulfillment_status = 'ready' AND payment_status IN ('paid', 'partially_refunded')").bind(now, order.id).run()
    if (!result.meta.changes) throw new ShopError('order_state_changed', 409)
  },

  async ship ({ db, order, body, now }) {
    const carrier = optionalText(body.carrier, 80)
    const tracking = optionalText(body.tracking, 300)
    sameRefunds(order, body)
    const key = `${order.id}:buyer.shipped`
    const [moved] = await db.batch([
      db.prepare(`
        UPDATE orders SET fulfillment_status = 'shipped', updated_at = ?
        WHERE id = ? AND fulfillment_status IN ('ready', 'manufacturing') AND payment_status IN ('paid', 'partially_refunded') AND refund_amount_minor = ? AND ${NO_OPEN_REFUND}
      `).bind(now, order.id, order.refund_amount_minor),
      db.prepare('INSERT OR REPLACE INTO order_shipments (order_id, carrier, tracking, shipped_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?4 WHERE changes() > 0').bind(order.id, carrier, tracking, now),
      db.prepare(`
        INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
        SELECT ?1, ?2, 'buyer.shipped', ?3, 'pending', 0, ?4, ?4, ?4 WHERE changes() > 0
      `).bind(key, order.id, JSON.stringify({ eventKey: key, orderId: order.id, eventType: 'buyer.shipped' }), now)
    ])
    if (!moved.meta.changes) throw new ShopError('order_state_changed', 409)
  },

  // Corrects the tracking without another mail: one not sent yet carries the new one.
  async tracking ({ db, order, body, now }) {
    if (order.fulfillment_status !== 'shipped') throw new ShopError('order_state_changed', 409)
    // Not once the details of the buyer were erased: nothing would erase this one again.
    const saved = await db.prepare(`
      INSERT INTO order_shipments (order_id, carrier, tracking, shipped_at, updated_at)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM order_delivery_details WHERE order_id = ?1)
      ON CONFLICT(order_id) DO UPDATE SET carrier = excluded.carrier, tracking = excluded.tracking, updated_at = excluded.updated_at
    `).bind(order.id, optionalText(body.carrier, 80), optionalText(body.tracking, 300), order.updated_at, now).run()
    if (!saved.meta.changes) throw new ShopError('order_state_changed', 409)
  },

  // The shop has looked at a held order and it can go on: its units are taken for good, if there are any.
  async review ({ db, order, body, now }) {
    sameRefunds(order, body)
    const { results } = await db.prepare("SELECT i.item, SUM(i.quantity) AS quantity FROM refund_items i JOIN refunds r ON r.id = i.refund_id WHERE r.order_id = ? AND r.status = 'done' GROUP BY i.item").bind(order.id).all<{ item: string, quantity: number }>()
    const needed = trackedItems(JSON.parse(order.snapshot_json) as OrderSnapshot)
      .map(item => ({ id: item.productId, quantity: item.quantity - (results.find(row => row.item === item.productId)?.quantity ?? 0) }))
      .filter(item => item.quantity > 0)
    const [moved] = await db.batch([
      db.prepare(`
        UPDATE orders SET fulfillment_status = 'ready', updated_at = ?1
        WHERE id = ?2 AND fulfillment_status = 'inventory_exception' AND payment_status IN ('paid', 'partially_refunded') AND ${NO_OPEN_REFUND}
          AND refund_amount_minor = ?4
          AND EXISTS (SELECT 1 FROM order_delivery_details WHERE order_id = ?2 AND address_line1 IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM json_each(?3) AS wanted LEFT JOIN inventory ON inventory.product_id = wanted.value ->> 'id'
            WHERE inventory.product_id IS NULL OR inventory.on_hand < (wanted.value ->> 'quantity') + (
              SELECT COALESCE(SUM(quantity), 0) FROM stock_reservations
              WHERE product_id = wanted.value ->> 'id' AND order_id <> ?2 AND status IN ('held', 'committed')
            )
          )
      `).bind(now, order.id, JSON.stringify(needed), order.refund_amount_minor),
      db.prepare(`
        INSERT INTO stock_reservations (order_id, product_id, quantity, status, expires_at, created_at, updated_at)
        SELECT ?1, value ->> 'id', value ->> 'quantity', 'committed', ?2, ?2, ?2 FROM json_each(?3) WHERE changes() > 0
        ON CONFLICT(order_id, product_id) DO UPDATE SET status = 'committed', quantity = excluded.quantity, updated_at = excluded.updated_at
      `).bind(order.id, now, JSON.stringify(needed)),
      noticeStatement(db, order.id, invoiceNotice(order.id), now)
    ])
    if (moved.meta.changes) return
    const current = await db.prepare(`SELECT fulfillment_status = 'inventory_exception' AND payment_status IN ('paid', 'partially_refunded') AND ${NO_OPEN_REFUND} AS open, EXISTS (SELECT 1 FROM order_delivery_details WHERE order_id = orders.id AND address_line1 IS NOT NULL) AS addressed FROM orders WHERE id = ?`).bind(order.id).first<{ open: number, addressed: number }>()
    throw new ShopError(!current?.open ? 'order_state_changed' : current.addressed ? 'out_of_stock' : 'address_missing', 409)
  },

  async cancel ({ db, env, order, now }) {
    if (order.payment_status === 'pending') {
      // Without a page the buyer is still on the way to it; it ends by itself in minutes.
      if (!order.session_id) throw new ShopError('checkout_in_progress', 409)
      await settleWithStripe(db, env, order, now)
      const status = (await db.prepare('SELECT payment_status FROM orders WHERE id = ?').bind(order.id).first<OrderRow>())!.payment_status
      if (status !== 'expired') throw new ShopError(status === 'pending' ? 'payment_in_progress' : 'order_state_changed', 409)
      return
    }
    // Cancelling never keeps the money in silence: first it is returned, whole or in part.
    if (order.payment_status === 'paid') throw new ShopError('refund_first', 409)
    const [moved] = await db.batch([
      db.prepare(`
        UPDATE orders SET fulfillment_status = 'cancelled', updated_at = ?
        WHERE id = ? AND payment_status = 'partially_refunded' AND fulfillment_status IN ('awaiting_payment', 'ready', 'manufacturing', 'inventory_exception') AND ${NO_OPEN_REFUND}
      `).bind(now, order.id),
      db.prepare("UPDATE stock_reservations SET status = 'released', updated_at = ? WHERE order_id = ? AND status IN ('held', 'committed') AND changes() > 0").bind(now, order.id)
    ])
    if (!moved.meta.changes) throw new ShopError('order_state_changed', 409)
  },

  // Asks Stripe about one order: an address that did not arrive, or a payment that looks pending.
  async sync ({ db, env, order, now }) {
    // Only while something is missing: later it would bring back an address already erased.
    if (!order.session_id || !['pending', 'paid'].includes(order.payment_status) || order.fulfillment_status !== 'awaiting_payment') throw new ShopError('order_state_changed', 409)
    await settleWithStripe(db, env, order, now)
  },

  async documents ({ db, catalog, order, body, now }) {
    if (!catalog.documents) throw new ShopError('not_found', 404)
    if (typeof body.sent !== 'boolean') throw new ShopError('invalid_body')
    await (body.sent
      ? db.prepare('INSERT OR IGNORE INTO order_documents (order_id, sent_at) VALUES (?, ?)').bind(order.id, now)
      : db.prepare('DELETE FROM order_documents WHERE order_id = ?').bind(order.id)).run()
  },

  // The invoice of a sale that did not get one by itself: from before the shop issued them, or cancelled
  // without being reviewed.
  async invoice ({ db, catalog, order, now }) {
    const own = requireInvoices(catalog)
    // What was already returned gets its credit notes too. Queued first: it is not lost if this is cut.
    await db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      SELECT id || ':invoice.credit:' || refund_amount_minor, id, 'invoice.credit', json_object('refundAmountMinor', refund_amount_minor), 'pending', 0, ?1, ?1, ?1
      FROM orders WHERE id = ?2 AND refund_amount_minor > 0 AND payment_status IN ('partially_refunded', 'refunded')
    `).bind(now, order.id).run()
    await issueOrderInvoice(db, own, order.id, now)
  },

  // The buyer gives a tax ID after the purchase.
  async taxid ({ db, catalog, order, body, now }) {
    await replaceInvoice(db, requireInvoices(catalog), order.id, readFiscalBuyer(body), now)
  },

  // One more copy of a document already issued. `id` is of this request: two clicks are one copy.
  async resend ({ db, catalog, order, body, now }) {
    if (typeof body.id !== 'string' || !UUID.test(body.id) || !Number.isInteger(body.invoice_id) || !['buyer', 'drive', 'advisor'].includes(body.to)) throw new ShopError('invalid_body')
    if (body.to !== 'buyer' && !catalog.invoices?.[body.to as 'drive' | 'advisor']) throw new ShopError('drive_not_configured', 409)
    const [invoices, buyers] = await db.batch<any>([
      db.prepare('SELECT 1 FROM invoices WHERE id = ? AND order_id = ?').bind(body.invoice_id, order.id),
      db.prepare('SELECT 1 FROM order_delivery_details WHERE order_id = ? AND buyer_email IS NOT NULL').bind(order.id)
    ])
    if (!invoices.results.length) throw new ShopError('invoice_not_found', 404)
    if (body.to === 'buyer' && !buyers.results.length) throw new ShopError('buyer_without_email', 409)
    await db.prepare(`
      INSERT OR IGNORE INTO outbox (event_key, order_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, 'pending', 0, ?5, ?5, ?5)
    `).bind(`${order.id}:invoice.${body.to}:${body.invoice_id}:${body.id.toLowerCase()}`, order.id, `invoice.${body.to}`, JSON.stringify({ invoiceId: body.invoice_id }), now).run()
  },

  // One notice again: held, or one that may have arrived and somebody has checked that it did not.
  async notice ({ db, order, body, now }) {
    if (typeof body.event_key !== 'string' || !await releaseNotice(db, order.id, body.event_key, now)) throw new ShopError('notice_not_pending', 409)
  }
}

// --- Documents ---

const pdf = (row: InvoiceRow, catalog: Catalog) => new Response(renderInvoicePdf(row, catalog.invoices), {
  headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${invoiceFilename(row)}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
})

async function readInvoice (db: D1Database, catalog: Catalog, orderId: string, id: number): Promise<Response> {
  const row = await loadInvoice(db, orderId, id)
  if (!row) throw new ShopError('invoice_not_found', 404)
  return pdf(row, catalog)
}

// What the document does not allow is an answer for whoever asks, not a failure.
async function explained <T> (work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    throw error instanceof InvoiceError ? new ShopError(error.code, 409) : error
  }
}

// --- Stock ---

// Free units: what can still be sold. The database also keeps the ones reserved and the ones sold.
async function listInventory (db: D1Database, catalog: Catalog) {
  const { results } = await db.prepare(`
    SELECT i.product_id, i.on_hand, i.updated_at,
      COALESCE((SELECT SUM(quantity) FROM stock_reservations WHERE product_id = i.product_id AND status = 'held'), 0) AS held,
      COALESCE((SELECT SUM(quantity) FROM stock_reservations WHERE product_id = i.product_id AND status = 'committed'), 0) AS committed
    FROM inventory i
  `).all<{ product_id: string, on_hand: number, held: number, committed: number }>()
  return {
    products: catalog.products.filter(product => product.stock !== undefined).map(product => {
      const row = results.find(({ product_id: id }) => id === product.id)
      return {
        id: product.id,
        sku: product.sku,
        name: product.names[catalog.defaultLocale] ?? Object.values(product.names)[0],
        active: product.active,
        available: row ? row.on_hand - row.held - row.committed : product.stock!,
        held: row?.held ?? 0
      }
    })
  }
}

async function setInventory (db: D1Database, catalog: Catalog, body: any, now: number) {
  const product = catalog.products.find(({ id, stock }) => id === body.product_id && stock !== undefined)
  if (!product) throw new ShopError('product_unavailable', 404)
  if (![body.available, body.seen].every(value => Number.isInteger(value) && value >= 0 && value <= 1_000_000)) throw new ShopError('invalid_quantity')
  const taken = "(SELECT COALESCE(SUM(quantity), 0) FROM stock_reservations WHERE product_id = inventory.product_id AND status IN ('held', 'committed'))"
  const [, changed] = await db.batch([
    db.prepare('INSERT OR IGNORE INTO inventory (product_id, on_hand, updated_at) VALUES (?, ?, ?)').bind(product.id, product.stock!, now),
    // Sold meanwhile: what was on the screen is no longer true, and writing it would invent units.
    db.prepare(`UPDATE inventory SET on_hand = ? + ${taken}, updated_at = ? WHERE product_id = ? AND on_hand - ${taken} = ?`).bind(body.available, now, product.id, body.seen)
  ])
  if (!changed.meta.changes) throw new ShopError('inventory_changed', 409)
  return listInventory(db, catalog)
}

// --- Routes ---

export async function handleAdmin (request: Request, env: ShopEnv, catalog: Catalog, path: string, site?: AdminContext): Promise<Response> {
  if (!site?.forms) throw new ShopError('admin_unavailable', 503)
  const who = await requireAccess(request, env, site.forms, path)
  const db = requireDatabase(env)
  const url = new URL(request.url)
  const now = Math.floor(Date.now() / 1000)
  const notices: NoticeContext = { env, db, catalog }
  const wake = () => site.ctx?.waitUntil(wakeNotices(notices, url.origin))
  const [, orderId, action] = path.match(/^orders\/([0-9a-f-]{36})(?:\/([a-z]+))?$/) ?? []
  if (orderId && !UUID.test(orderId)) throw new ShopError('order_not_found', 404)

  const ownPage = () => {
    // The credential already goes in a header no other website can send; this stops a page that got hold of one.
    if (who === 'person' && !isSameOrigin(request, [catalog.origin, ...site.forms.origins ?? []])) throw new ShopError('origin_not_allowed', 403)
  }
  if (path === 'quotes' || path.startsWith('quotes/')) {
    if (request.method === 'POST') ownPage()
    return handleQuotesAdmin(request, env, catalog, db, path, site.forms, wake)
  }

  if (request.method === 'GET') {
    if (path === 'contacts') return jsonResponse(await listContacts(db, catalog, url))
    if (path === 'orders') return jsonResponse(await listOrders(db, catalog, env, url))
    if (path === 'eu-sales') return jsonResponse(await euSales(db, env, catalog, now))
    if (path === 'export') return jsonResponse(await exportOrders(db, url))
    if (path === 'inventory') return jsonResponse(await listInventory(db, catalog))
    const [, invoiced, invoiceId] = path.match(/^orders\/([0-9a-f-]{36})\/invoices\/(\d{1,12})$/) ?? []
    if (invoiced) return readInvoice(db, catalog, invoiced, Number(invoiceId))
    if (orderId && !action) return jsonResponse(await orderDetail(db, catalog, orderId))
    throw new ShopError('not_found', 404)
  }
  if (request.method !== 'POST') return methodNotAllowed(['GET', 'POST'])
  ownPage()
  if (path === 'reconcile') return jsonResponse(await reconcile(env, db, now))
  if (path === 'outbox/dispatch') {
    // Letting the held ones go is a decision; the automation only sends what is due.
    const released = who === 'person' ? await releaseHeld(db, now) : 0
    const results = await dispatchNotices(notices, { limit: 1 })
    // One mail per call (notices.ts); `due` says whether to call again.
    return jsonResponse({ released, results, due: await countDue(db, now) })
  }
  const { value: body } = await readJsonBody(request)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ShopError('invalid_body')
  if (path === 'inventory') return jsonResponse(await setInventory(db, catalog, body, now))
  if (path === 'contacts/unsubscribe') {
    await unsubscribeContact(db, catalog, body, now)
    wake()
    return jsonResponse({ ok: true })
  }
  if (!orderId || !action || !(action === 'refund' || Object.hasOwn(ACTIONS, action))) throw new ShopError('not_found', 404)

  let refundId: string | null = null
  if (action === 'refund') {
    refundId = await refundOrder(db, env, orderId, body, now).catch(error => {
      // It may have found money returned elsewhere, with its own notices to send.
      if (error instanceof ShopError && error.code === 'refund_state_changed') wake()
      throw error
    })
  }
  else {
    const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<OrderRow>()
    if (!order) throw new ShopError('order_not_found', 404)
    // Seen before issuing it, without number.
    if (action === 'taxid' && body.draft === true) return pdf(await explained(replaceInvoice(db, requireInvoices(catalog), orderId, readFiscalBuyer(body), now, true)), catalog)
    await explained(ACTIONS[action]({ db, env, catalog, order, body, now }))
  }
  // The mail does not make whoever pressed wait; if this is cut, the cron sends it.
  wake()
  const detail = await orderDetail(db, catalog, orderId)
  const refund = detail.order.refunds.find(({ id }) => id === refundId)
  return jsonResponse({ ...detail, ...(refund ? { refund: { id: refund.id, status: refund.status, error: refund.error } } : {}) })
}
