import { escapeHtml } from '../../server/forms/render.ts'
import type { Catalog, ShopEnv } from '../types.ts'
import { ShopError, requireDatabase, requireSameOrigin, shopOrigin } from './http.ts'
import { displayDate } from './invoice-pdf.ts'
import { applyPaymentState, persistCheckoutSession } from './orders.ts'
import { createSession, expireSession, retrieveSession } from './payment.ts'
import { closeAttempt, createAttempt, discardAttempt, isCharged, isExpired, quoteByToken, reusableAttempt } from './quote-attempts.ts'
import type { QuoteWithAttempt } from './quote-attempts.ts'
import { paymentWays, quoteMoney, quoteRows, quoteText, transferRows } from './quote-document.ts'
import { QUOTE_TOKEN, quoteUrl } from './quote-links.ts'
import { quoteReference } from './quotes.ts'
import type { QuoteData, QuotesCatalog } from './quotes.ts'
import { rateLimitStatement } from './rate-limit.ts'
import { buyerCookie } from './status.ts'
import { localDate } from './time-zones.ts'

// `/api/commerce/quote/<token>`: what the buyer opens from the mail. Reading it changes nothing (mail scanners follow
// links); only its button, a POST, opens a payment page.

const PAY_LIMIT = 20
const ROUNDS = 4
const WAIT_MS = 700

const STYLE = 'body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1a1a1a;background:#f6f6f4}main{max-width:35rem;margin:0 auto;padding:2rem 1rem}h1{font-size:1.4rem;margin:0 0 1rem}h2{font-size:1rem;margin:1.5rem 0 .5rem}table{width:100%;border-collapse:collapse;margin:0 0 1rem;background:#fff}th,td{padding:.6rem .75rem;border-bottom:1px solid #e5e5e5;vertical-align:top;text-align:left;font-weight:400;overflow-wrap:break-word}td{text-align:right;overflow-wrap:anywhere}.t *{font-weight:700}label{display:flex;gap:.6rem;align-items:flex-start;margin:0 0 1rem}input{width:1.25rem;height:1.25rem;margin:.1rem 0 0;flex:none}button{font:inherit;font-weight:700;min-height:3rem;padding:.75rem 1.25rem;border:0;background:#111;color:#fff;cursor:pointer;width:100%}button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #1a73e8;outline-offset:2px}.m{color:#555;font-size:.9rem}a{color:inherit}'

function page (catalog: Catalog, language: string, title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main><h1>${escapeHtml(title)}</h1>${body}<p class="m"><a href="${escapeHtml(`${catalog.origin}/`)}">${escapeHtml(quoteText(language).page.home)}</a></p></main></body></html>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // The address is the key. Not `no-referrer`: the browser would then send the button without its origin.
      'referrer-policy': 'strict-origin',
      'x-robots-tag': 'noindex',
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://checkout.stripe.com; base-uri 'none'; frame-ancestors 'none'"
    }
  })
}

const message = (catalog: Catalog, language: string, text: string, status = 200, title = new URL(catalog.origin).hostname) => page(catalog, language, title, `<p>${escapeHtml(text)}</p>`, status)

// Why it cannot be paid now, or null if it can.
function unavailable (catalog: QuotesCatalog, row: QuoteWithAttempt | null, now: number): Response | null {
  if (!row) return message(catalog, catalog.quotes.language, quoteText(catalog.quotes.language).page.invalid, 404)
  const { language } = JSON.parse(row.data_json) as QuoteData
  const t = quoteText(language).page
  const say = (text: string, status?: number) => message(catalog, language, text, status, t.title(quoteReference(row)))
  if (row.status === 'paid' || isCharged(row.order_payment_status)) return say(t.paid)
  if (row.status === 'cancelled') return say(t.cancelled, 410)
  if (row.status !== 'sent') return say(t.draft, 409)
  const { timezone } = catalog.quotes
  return isExpired(row, timezone, now) ? say(t.expired(displayDate(localDate(row.valid_until ?? now, timezone))), 410) : null
}

function quotePage (catalog: QuotesCatalog, env: ShopEnv, row: QuoteWithAttempt, token: string, origin: string, notice = '', status = 200): Response {
  const data = JSON.parse(row.data_json) as QuoteData
  const t = quoteText(data.language)
  const { card, transfer } = paymentWays(catalog, env, data)
  const reference = quoteReference(row)
  const { termsPath, timezone } = catalog.quotes
  const table = (rows: Array<[string, string]>, strong = '') => `<table>${rows.map(([label, value]) => `<tr${label === strong ? ' class="t"' : ''}><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`).join('')}</table>`
  const [before, link, after] = t.page.accept
  const terms = catalog.checkout.termsRequired
    ? `<label><input type="checkbox" name="terms" value="1" required><span>${escapeHtml(before)}<a href="${escapeHtml(`${origin}${termsPath}`)}" target="_blank" rel="noopener">${escapeHtml(link)}</a>${escapeHtml(after)}</span></label>`
    : ''
  return page(catalog, data.language, t.page.title(reference), [
    notice && `<p role="alert"><strong>${escapeHtml(notice)}</strong></p>`,
    table(quoteRows(data, catalog), t.total),
    data.tax.mode === 'exempt' && data.tax.note && `<p class="m">${escapeHtml(data.tax.note)}</p>`,
    table([...(data.delivery ? [[t.delivery, data.delivery] as [string, string]] : []), [t.validUntil, displayDate(localDate(row.valid_until!, timezone))]]),
    data.note && `<p>${escapeHtml(data.note).replaceAll('\n', '<br>')}</p>`,
    card
      ? `<form method="post" action="${escapeHtml(`${quoteUrl(origin, token)}/pay`)}">${terms}<button type="submit">${escapeHtml(t.pay(quoteMoney(data, data.totalMinor)))}</button></form><p class="m">${escapeHtml(t.page.secure)}</p>`
      : !transfer && `<p>${escapeHtml(t.page.cardOff)} ${escapeHtml(t.noPayment)}</p>`,
    transfer && `<h2>${escapeHtml(card ? t.transfer : t.transferAlone)}</h2>${table(transferRows(data, reference, transfer))}<p class="m">${escapeHtml([card && t.onlyOne, t.transferAfter].filter(Boolean).join(' '))}</p>`
  ].filter(Boolean).join(''), status)
}

async function acceptedTerms (request: Request): Promise<boolean> {
  if (Number(request.headers.get('content-length') ?? 0) > 1024) throw new ShopError('payload_too_large', 413)
  return (await request.formData().catch(() => null))?.get('terms') === '1'
}

async function pay (request: Request, env: ShopEnv, catalog: QuotesCatalog, token: string): Promise<Response> {
  const origin = await requireSameOrigin(request, env, catalog.origin)
  const db = requireDatabase(env)
  const accepted = await acceptedTerms(request)
  let now = Math.floor(Date.now() / 1000)
  if (!(await (await rateLimitStatement(db, request, env, now, PAY_LIMIT, 'quote:')).all()).results.length) throw new ShopError('rate_limited', 429)
  // Each round starts from what is stored; another is needed only when somebody (a second click, the panel) changed it.
  for (let round = 0; round < ROUNDS; round++) {
    now = Math.floor(Date.now() / 1000)
    const row = await quoteByToken(db, token)
    const blocked = unavailable(catalog, row, now)
    if (blocked || !row) return blocked!
    const data = JSON.parse(row.data_json) as QuoteData
    const t = quoteText(data.language).page
    if (!paymentWays(catalog, env, data).card) return quotePage(catalog, env, row, token, origin)
    if (catalog.checkout.termsRequired && !accepted) return quotePage(catalog, env, row, token, origin, t.acceptFirst, 400)

    let attempt = reusableAttempt(row, env, now)
    // Its address was stored: it is handed out again only if this account of Stripe still has it open.
    if (attempt?.checkoutUrl && (await retrieveSession(env, row.order_session_id!)).sessionStatus !== 'open') attempt = null
    if (!attempt) {
      try {
        await closeAttempt(db, env, row.order_id, now)
      } catch (error) {
        const { code } = error as ShopError
        if (code === 'quote_payment_received') return message(catalog, data.language, t.paid)
        if (code === 'quote_payment_processing') return message(catalog, data.language, t.processing)
        throw error
      }
      attempt = await createAttempt(db, env, catalog, row, data, accepted, now)
      if (!attempt) continue
    }
    const { snapshot, key, checkoutUrl } = attempt
    const toStripe = async (url: string) => new Response(null, {
      status: 303,
      headers: { location: url, 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'set-cookie': await buyerCookie(env, snapshot.orderId, key) }
    })
    if (checkoutUrl) return toStripe(checkoutUrl)

    let session
    try {
      session = await createSession(env, catalog, snapshot, origin, { email: data.customer.email, cancelUrl: quoteUrl(origin, token) })
    } catch (error) {
      if ((error as ShopError).code === 'checkout_in_progress') {
        // The other click is still opening this same page.
        await new Promise(resolve => setTimeout(resolve, WAIT_MS))
        continue
      }
      // Stripe answered with an error and would repeat it for the same key: the next click starts over. Without an
      // answer, the same key is asked again.
      if ((error as ShopError).providerStatus) await discardAttempt(db, snapshot.orderId, now)
      throw error
    }
    const stored = Math.floor(Date.now() / 1000)
    if (await persistCheckoutSession(db, key, snapshot, session, stored)) {
      await applyPaymentState(db, { id: snapshot.orderId, snapshot_json: JSON.stringify(snapshot) }, { state: 'expired', sessionId: session.id }, stored)
      continue
    }
    const order = await db.prepare('SELECT payment_status, session_closed_at FROM orders WHERE id = ?').bind(snapshot.orderId).first<{ payment_status: string, session_closed_at: number | null }>()
    if (order?.payment_status === 'pending' && !order.session_closed_at) return toStripe(session.url!)
    // Closed from the panel while Stripe was opening it: this address is never handed out.
    await expireSession(env, session.id).catch(() => false)
  }
  throw new ShopError('checkout_in_progress', 503)
}

export async function handleQuoteLink (request: Request, env: ShopEnv, catalog: Catalog, token: string, action?: string): Promise<Response> {
  const paying = action === 'pay'
  const allowed = paying ? ['POST'] : ['GET', 'HEAD']
  if (!allowed.includes(request.method)) return new Response(null, { status: 405, headers: { allow: allowed.join(', ') } })
  const language = catalog.quotes?.language ?? catalog.defaultLocale
  const t = quoteText(language).page
  if (!catalog.quotes || !catalog.seller || !QUOTE_TOKEN.test(token) || (action !== undefined && !paying)) return message(catalog, language, t.invalid, 404)
  const shop = catalog as QuotesCatalog
  try {
    if (paying) return await pay(request, env, shop, token)
    const row = await quoteByToken(requireDatabase(env), token)
    return unavailable(shop, row, Math.floor(Date.now() / 1000)) ?? quotePage(shop, env, row!, token, shopOrigin(request, env, shop.origin))
  } catch (error) {
    const { code, status } = error instanceof ShopError ? error : { code: 'internal_error', status: 500 }
    console.error('shop_quote_page_error', code, error instanceof ShopError ? '' : String((error as Error)?.message).slice(0, 200))
    // What the browser asked for is a page, not data.
    return message(catalog, language, t.retry, status === 429 || status === 403 ? status : 503)
  }
}
