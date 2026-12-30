import { validAddress } from '../../server/forms/mime.ts'
import type { CartItem, Catalog, Destination, PricedSnapshot, ShopEnv, Totals } from '../types.ts'
import { requireOpenShop } from './approval.ts'
import { buildOrderSnapshot, normalizeCart } from './catalog.ts'
import { answer, answersStatement, externalOf, questionsFor } from './external.ts'
import type { Outside, Purchase } from './external.ts'
import { readBilling } from './fiscal-buyer.ts'
import { MAX_ORDER_MINOR, VERSION } from './limits.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, requireDatabase, requireSameOrigin } from './http.ts'
import { supportedLocale } from './messages.ts'
import type { ShopLocale } from './messages.ts'
import { applyChargedPrices, calculateOrderTotals, normalizeDestination, publicQuote } from './totals.ts'
import type { PublicQuote } from '../client/types.ts'
import { readTaxId } from './vies.ts'

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)

export interface Billing { taxId: string, name: string, address: string[] }

export interface CheckoutRequest {
  items: CartItem[]
  destination: Destination
  billing: Billing | null
  quote: { policy_version: string, total_minor: number }
  locale: ShopLocale | null
  termsAccepted: boolean
  invoiceRequested: boolean
  faceInvoice: boolean
  // Where to remind of the purchase if it is not finished. Null in a shop that does not do it.
  recoveryEmail: string | null
  promotionsAccepted: boolean
}

function requireKeys (payload: unknown, required: string[], optional: string[] = []): asserts payload is Record<string, any> {
  if (!object(payload) || !required.every(key => Object.hasOwn(payload, key)) || Object.keys(payload).some(key => !required.includes(key) && !optional.includes(key))) throw new ShopError('invalid_cart')
}

// Only in the shops that ask for it: in the rest it is one more thing the browser should not send.
function taxIdOf (payload: Record<string, any>, env: ShopEnv, catalog: Catalog): string | null {
  if (payload.tax_id === undefined || payload.tax_id === null || payload.tax_id === '') return null
  if (!catalog.checkout.taxId) throw new ShopError('invalid_cart')
  return readTaxId(payload.tax_id, env)
}

export function normalizeQuoteRequest (payload: unknown, env: ShopEnv, catalog: Catalog): Purchase {
  requireKeys(payload, ['items', 'destination'], ['tax_id'])
  return { items: normalizeCart(payload.items), destination: normalizeDestination(payload.destination), taxId: taxIdOf(payload, env, catalog) }
}

// The browser also sends back the total it showed: a price or a rate that changed meanwhile is told, never
// charged silently. That number is compared, not used.
export function normalizeCheckoutRequest (payload: unknown, env: ShopEnv, catalog: Catalog): CheckoutRequest {
  requireKeys(payload, ['items', 'destination', 'quote'], ['locale', 'terms_accepted', 'invoice_requested', 'tax_id', 'billing', 'face_invoice', 'recovery_email', 'promotions_accepted'])
  const taxId = taxIdOf(payload, env, catalog)
  const { quote } = payload
  if (!object(quote) || Object.keys(quote).length !== 2 || typeof quote.policy_version !== 'string' || !VERSION.test(quote.policy_version) ||
    !Number.isSafeInteger(quote.total_minor) || quote.total_minor < 0 || quote.total_minor > MAX_ORDER_MINOR) throw new ShopError('invalid_quote')
  for (const box of [payload.terms_accepted, payload.invoice_requested, payload.face_invoice, payload.promotions_accepted]) if (box !== undefined && typeof box !== 'boolean') throw new ShopError('invalid_cart')
  const recoveryEmail = catalog.recovery && typeof payload.recovery_email === 'string' ? payload.recovery_email.trim().toLowerCase() : ''
  if (recoveryEmail && !validAddress(recoveryEmail)) throw new ShopError('invalid_email')
  return {
    items: normalizeCart(payload.items),
    destination: normalizeDestination(payload.destination),
    quote: { policy_version: quote.policy_version, total_minor: quote.total_minor },
    // A language without texts is not an error: the shop's own is used.
    locale: supportedLocale(payload.locale),
    termsAccepted: payload.terms_accepted === true,
    invoiceRequested: payload.invoice_requested === true,
    faceInvoice: payload.face_invoice === true,
    recoveryEmail: recoveryEmail || null,
    promotionsAccepted: Boolean(catalog.contacts) && payload.promotions_accepted === true,
    billing: taxId ? { taxId, ...readBilling(payload.billing) } : null
  }
}

export function quoteOrder (catalog: Catalog, items: CartItem[], destination: Destination, orderId: string, now: number, locale: string, outside: Outside = {}): { snapshot: PricedSnapshot, totals: Totals } {
  const snapshot = buildOrderSnapshot(catalog, items, orderId, locale, now)
  const totals = calculateOrderTotals(snapshot, catalog.checkout.totalsPolicy, destination, externalOf(outside))
  return { snapshot: applyChargedPrices(snapshot, totals), totals }
}

// With what VIES said of the tax ID: without a «valid» the total has its tax, and the cart explains why.
export const shownQuote = (totals: Totals, { vat }: Outside): PublicQuote => ({ ...publicQuote(totals), ...(vat ? { tax_id: vat.value.status } : {}) })

// POST /api/commerce/quote: shipping, tax and total of a cart. Of the purchase nothing is stored; of a carrier or
// VIES, their answer, for a while.
export async function handleQuote (request: Request, env: ShopEnv, catalog: Catalog): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  await requireSameOrigin(request, env, catalog.origin)
  requireOpenShop(env)
  const purchase = normalizeQuoteRequest((await readJsonBody(request, 4096)).value, env, catalog)
  const now = Math.floor(Date.now() / 1000)
  // What is not for sale is said before asking anybody.
  buildOrderSnapshot(catalog, purchase.items, '', catalog.defaultLocale, 0)
  const questions = await questionsFor(env, catalog, purchase, now)
  let outside: Outside = {}
  if (questions.length) {
    const db = requireDatabase(env)
    outside = await answer(db, request, env, questions, (await answersStatement(db, questions, now).all<any>()).results, now)
  }
  const { totals } = quoteOrder(catalog, purchase.items, purchase.destination, '', 0, catalog.defaultLocale, outside)
  return jsonResponse({ quote: shownQuote(totals, outside) })
}
