import type { Manifest } from '../../server/types.ts'
import type { Catalog, DeliveryDetails, ShopEnv } from '../types.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, sha256Hex } from './http.ts'
import { labelsFor } from './invoice-pdf.ts'
import { PRODUCT_ID as UUID } from './limits.ts'
import { paymentStatements } from './orders.ts'
import { closeAttempt, isExpired, transferSale } from './quote-attempts.ts'
import { paymentWays, quoteFilename, renderQuotePdf } from './quote-document.ts'
import { currentToken, quoteToken, quoteUrl } from './quote-links.ts'
import { listRequests } from './quote-request.ts'
import { DAY, missingFields, quoteReference, quoteTaxes, readQuote, requireComplete, requireQuotes, taxPlaces } from './quotes.ts'
import type { QuoteData, QuoteRow, QuotesCatalog } from './quotes.ts'
import { localDate } from './time-zones.ts'

// `/api/commerce/admin/quotes*`: the quotes of the panel. Who may enter was checked by admin.ts.

interface Context { db: D1Database, env: ShopEnv, catalog: QuotesCatalog, now: number }

const PAGE = 30

async function loadQuote (db: D1Database, id: string): Promise<QuoteRow> {
  const row = UUID.test(id) && await db.prepare('SELECT q.*, o.payment_status AS order_payment_status FROM quotes q LEFT JOIN orders o ON o.id = q.order_id WHERE q.id = ?').bind(id).first<QuoteRow>()
  if (!row) throw new ShopError('quote_not_found', 404)
  return row
}

const summary = (row: QuoteRow, { quotes }: QuotesCatalog, now: number) => ({
  id: row.id,
  reference: quoteReference(row),
  submission_id: row.submission_id,
  version: row.version,
  status: row.status === 'sent' && isExpired(row, quotes.timezone, now) ? 'expired' : row.status,
  total_minor: row.total_minor,
  // Only the one it was paid with: an attempt is not an order yet.
  order_id: row.status === 'paid' ? row.order_id : null,
  payment_method: row.payment_method,
  sent_at: row.sent_at,
  valid_until: row.valid_until,
  paid_at: row.paid_at,
  created_at: row.created_at,
  updated_at: row.updated_at
})

async function quoteDetail ({ db, env, catalog, now }: Context, id: string) {
  const row = await loadQuote(db, id)
  const data = JSON.parse(row.data_json) as QuoteData
  const token = row.status === 'sent' ? await currentToken(env, row) : null
  const { results: mails } = await db.prepare('SELECT event_key, status, next_attempt_at, last_error, updated_at FROM quote_outbox WHERE quote_id = ? ORDER BY created_at DESC, event_key LIMIT 10').bind(id).all<any>()
  return {
    quote: {
      ...summary(row, catalog, now),
      data,
      missing: missingFields(data, 'send', catalog),
      link: token && quoteUrl(catalog.origin, token),
      mails
    }
  }
}

// Everything the editor needs besides the quotes.
const setup = (catalog: QuotesCatalog, env: ShopEnv) => ({
  test: env.COMMERCE_ENV !== 'live',
  currency: catalog.currency,
  minor_unit: catalog.minorUnit,
  language: catalog.quotes.language,
  validity_days: catalog.quotes.validityDays,
  card: paymentWays(catalog, env, { totalMinor: 1000 } as QuoteData).card,
  transfer: Boolean(catalog.quotes.transfer),
  invoices: Boolean(catalog.invoices),
  taxes: quoteTaxes(catalog).map(({ mode, rateBps }) => ({ mode, rate_bps: rateBps })),
  exempt_notes: catalog.quotes.exemptNotes,
  places: taxPlaces(catalog),
  products: catalog.products.filter(product => product.active).map(({ id, sku, code, names, priceMinor, weightGrams }) => ({ id, sku, ...(code ? { code } : {}), names, price_minor: priceMinor, weight_grams: weightGrams }))
})

async function listQuotes ({ db, env, catalog, now }: Context, forms: Manifest, url: URL) {
  const [, created, id] = (url.searchParams.get('cursor') ?? '').match(/^(\d{1,12}):([0-9a-f-]{36})$/) ?? []
  const { results } = await db.prepare(`
    SELECT *, data_json ->> '$.customer.name' AS customer, data_json ->> '$.customer.email' AS email FROM quotes INDEXED BY quotes_newest
    ${id ? 'WHERE (created_at, id) < (?, ?)' : ''} ORDER BY created_at DESC, id DESC LIMIT ${PAGE + 1}
  `).bind(...(id ? [Number(created), id] : [])).all<QuoteRow & { customer: string, email: string }>()
  const last = results.length > PAGE ? results[PAGE - 1] : null
  return {
    quotes: results.slice(0, PAGE).map(row => ({ ...summary(row, catalog, now), customer: row.customer, email: row.email })),
    cursor: last && `${last.created_at}:${last.id}`,
    // Only with the first page.
    ...(id ? {} : { setup: setup(catalog, env), requests: await listRequests(db, env, catalog, forms) })
  }
}

// Links that came from SanSoul and were never the quote's own (quote-attempts.ts): sent again, only the new one opens.
const dropLinks = (db: D1Database, id: string) => db.prepare('DELETE FROM quote_links WHERE quote_id = ? AND changes() > 0').bind(id)

// Creates it, or changes it. The id is of the panel, so repeating the request does not make another one.
async function saveQuote ({ db, env, catalog, now }: Context, body: any): Promise<string> {
  const { id: given, seen, ...rest } = body
  const id = typeof given === 'string' ? given.toLowerCase() : ''
  if (!UUID.test(id)) throw new ShopError('invalid_quote')
  const data = readQuote(rest, catalog)
  const json = JSON.stringify(data)
  const row = await db.prepare('SELECT * FROM quotes WHERE id = ?').bind(id).first<QuoteRow>()
  if (!row) {
    if (seen) throw new ShopError('quote_not_found', 404)
    const year = Number(localDate(now, catalog.quotes.timezone).slice(0, 4))
    try {
      await db.prepare(`
        INSERT INTO quotes (id, submission_id, year, number, version, status, data_json, currency, total_minor, created_at, updated_at)
        SELECT ?1, ?2, ?3, COALESCE((SELECT MAX(number) FROM quotes WHERE year = ?3), 0) + 1, 0, 'draft', ?4, ?5, ?6, ?7, ?7
      `).bind(id, data.submissionId, year, json, data.currency, data.totalMinor, now).run()
    } catch (error) {
      if (!/UNIQUE/i.test(String((error as Error)?.message))) throw error
      throw new ShopError(data.submissionId ? 'quote_exists' : 'quote_changed', 409)
    }
    return id
  }
  // The panel saves before every action: without changes, a sent link stays valid.
  if (json === row.data_json) return id
  if (!['draft', 'sent'].includes(row.status)) throw new ShopError('quote_locked', 409)
  if (seen !== row.updated_at) throw new ShopError('quote_changed', 409)
  // An edited quote is a draft again: its link stops paying until it is sent, and a payment page already open for the
  // old amount is closed first.
  await closeAttempt(db, env, row.order_id, now)
  const [result] = await db.batch([db.prepare(`
    UPDATE quotes SET data_json = ?1, total_minor = ?2, submission_id = ?3, status = 'draft', order_id = NULL, updated_at = MAX(updated_at + 1, ?4)
    WHERE id = ?5 AND status IN ('draft', 'sent') AND version = ?6 AND updated_at = ?7 AND data_json = ?8 AND order_id IS ?9
  `).bind(json, data.totalMinor, data.submissionId, now, id, row.version, row.updated_at, row.data_json, row.order_id), dropLinks(db, id)])
  if (!result.meta.changes) throw new ShopError('quote_changed', 409)
  return id
}

// What was on the screen is what is sent, or what was paid.
function sameQuote (row: QuoteRow, body: any): void {
  if (body.seen !== row.updated_at) throw new ShopError('quote_changed', 409)
}

const open = (row: QuoteRow) => { if (!['draft', 'sent'].includes(row.status)) throw new ShopError('quote_locked', 409) }

const ACTIONS: Record<string, (context: Context, row: QuoteRow, body: any) => Promise<void>> = {
  // The link is stored in the same write that decides to send it; the mail comes after, from the queue. `id` is of
  // this request: two clicks are one mail.
  async send ({ db, env, catalog, now }, row, body) {
    if (typeof body.id !== 'string' || !UUID.test(body.id)) throw new ShopError('invalid_body')
    const key = `${row.id}:quote.send:${body.id.toLowerCase()}`
    if (await db.prepare('SELECT 1 FROM quote_outbox WHERE event_key = ?').bind(key).first()) return
    open(row)
    sameQuote(row, body)
    const data = JSON.parse(row.data_json) as QuoteData
    requireComplete(data, 'send', catalog)
    // Unchanged since it was sent: the same link, with new dates. Changed, or made with another secret, a new version.
    const again = row.status === 'sent' && await currentToken(env, row) !== null
    if (!again) await closeAttempt(db, env, row.order_id, now)
    const version = again ? row.version : row.version + 1
    const [updated] = await db.batch([
      db.prepare(`
        UPDATE quotes SET version = ?1, status = 'sent', token_hash = ?2, order_id = CASE WHEN ?3 THEN order_id END, sent_at = ?4, valid_until = ?5, updated_at = MAX(updated_at + 1, ?4)
        WHERE id = ?6 AND status = ?7 AND version = ?8 AND updated_at = ?9 AND data_json = ?10 AND (?3 OR order_id IS ?11)
      `).bind(version, await sha256Hex(await quoteToken(env, row.id, version)), again ? 1 : 0, now, now + data.validityDays * DAY, row.id, row.status, row.version, row.updated_at, row.data_json, row.order_id),
      db.prepare(`
        INSERT INTO quote_outbox (event_key, quote_id, event_type, payload_json, status, attempts, next_attempt_at, created_at, updated_at)
        SELECT ?1, ?2, 'quote.send', ?3, 'pending', 0, ?4, ?4, ?4 WHERE changes() > 0
      `).bind(key, row.id, JSON.stringify({ version, ...(env.COMMERCE_ENV !== 'live' ? { test: true } : {}) }), now),
      dropLinks(db, row.id)
    ])
    if (!updated.meta.changes) throw new ShopError('quote_changed', 409)
  },

  // The money arrived at the bank: the quote becomes a paid order, like one of the cart.
  async transfer ({ db, env, catalog, now }, row, body) {
    // Pressed twice, or repeated after a cut.
    if (row.status === 'paid' && row.payment_method === 'transfer') return
    open(row)
    sameQuote(row, body)
    const data = JSON.parse(row.data_json) as QuoteData
    requireComplete(data, 'transfer', catalog)
    await closeAttempt(db, env, row.order_id, now)
    const c = data.customer
    const deliveryDetails: DeliveryDetails = {
      buyerName: c.name,
      buyerEmail: c.email,
      buyerPhone: c.phone || null,
      recipientName: c.name,
      line1: c.line1,
      line2: c.line2 || null,
      city: c.locality,
      state: c.region || null,
      postalCode: c.postalCode || null,
      countryCode: c.country,
      businessName: c.businessName || null,
      taxId: null,
      taxIdType: null,
      recipientPhone: null,
      deliveryNotes: null,
      idDocument: null
    }
    const paymentText = catalog.quotes.transfer?.paymentText ?? labelsFor(data.language).paidTransfer
    const { snapshot, statements } = await transferSale(db, env, catalog, row, data, paymentText, now)
    await db.batch([...statements, ...paymentStatements(db, { id: snapshot.orderId, snapshot_json: JSON.stringify(snapshot) }, { state: 'paid', deliveryDetails }, now)])
    const paid = await loadQuote(db, row.id)
    if (paid.status !== 'paid' || paid.order_id !== snapshot.orderId) throw new ShopError('quote_changed', 409)
  },

  async cancel ({ db, env, now }, row, body) {
    if (row.status === 'cancelled') return
    open(row)
    sameQuote(row, body)
    await closeAttempt(db, env, row.order_id, now)
    const result = await db.prepare("UPDATE quotes SET status = 'cancelled', updated_at = MAX(updated_at + 1, ?) WHERE id = ? AND status IN ('draft', 'sent') AND updated_at = ? AND order_id IS ?").bind(now, row.id, row.updated_at, row.order_id).run()
    if (!result.meta.changes) throw new ShopError('quote_changed', 409)
  },

  // A mail that was held, or that may have arrived and somebody checked that it did not.
  async mail ({ db, now }, row, body) {
    const result = await db.prepare("UPDATE quote_outbox SET next_attempt_at = ?1, attempts = 0, last_error = NULL, updated_at = ?1 WHERE event_key = ?2 AND quote_id = ?3 AND status = 'pending'").bind(now, String(body.event_key ?? ''), row.id).run()
    if (!result.meta.changes) throw new ShopError('notice_not_pending', 409)
  }
}

// `wake`: sends the pending mails after answering.
export async function handleQuotesAdmin (request: Request, env: ShopEnv, catalog: Catalog, db: D1Database, path: string, forms: Manifest, wake: () => void): Promise<Response> {
  const context: Context = { db, env, catalog: requireQuotes(catalog), now: Math.floor(Date.now() / 1000) }
  const [, id, action] = path.match(/^quotes(?:\/([0-9a-f-]{36})(?:\/([a-z]+))?)?$/) ?? []
  if (request.method === 'GET') {
    if (path === 'quotes') return jsonResponse(await listQuotes(context, forms, new URL(request.url)))
    if (id && !action) return jsonResponse(await quoteDetail(context, id))
    if (id && action === 'pdf') {
      const row = await loadQuote(db, id)
      const data = JSON.parse(row.data_json) as QuoteData
      requireComplete(data, 'pdf', context.catalog)
      return new Response(renderQuotePdf(row, data, context.catalog, row.status === 'draft' ? context.now : row.sent_at ?? context.now, paymentWays(context.catalog, env, data)), {
        headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${quoteFilename(row)}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
      })
    }
    throw new ShopError('not_found', 404)
  }
  if (request.method !== 'POST') return methodNotAllowed(['GET', 'POST'])
  const { value: body } = await readJsonBody(request, 64 * 1024)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ShopError('invalid_body')
  if (path === 'quotes') return jsonResponse(await quoteDetail(context, await saveQuote(context, body)))
  if (!id || !action || !Object.hasOwn(ACTIONS, action)) throw new ShopError('not_found', 404)
  await ACTIONS[action](context, await loadQuote(db, id), body)
  wake()
  return jsonResponse(await quoteDetail(context, id))
}
