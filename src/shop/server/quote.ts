import type { CartItem, Catalog, Destination, PricedSnapshot, ShopEnv, Totals } from '../types.ts'
import { requireOpenShop } from './approval.ts'
import { buildOrderSnapshot, normalizeCart } from './catalog.ts'
import { MAX_ORDER_MINOR, VERSION } from './limits.ts'
import { ShopError, jsonResponse, methodNotAllowed, readJsonBody, requireSameOrigin } from './http.ts'
import { supportedLocale } from './messages.ts'
import type { ShopLocale } from './messages.ts'
import { applyChargedPrices, calculateOrderTotals, normalizeDestination, publicQuote } from './totals.ts'

const object = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value)

export interface CheckoutRequest {
  items: CartItem[]
  destination: Destination
  quote: { policy_version: string, total_minor: number }
  locale: ShopLocale | null
  termsAccepted: boolean
  invoiceRequested: boolean
}

function requireKeys (payload: unknown, required: string[], optional: string[] = []): asserts payload is Record<string, any> {
  if (!object(payload) || !required.every(key => Object.hasOwn(payload, key)) || Object.keys(payload).some(key => !required.includes(key) && !optional.includes(key))) throw new ShopError('invalid_cart')
}

export function normalizeQuoteRequest (payload: unknown): { items: CartItem[], destination: Destination } {
  requireKeys(payload, ['items', 'destination'])
  return { items: normalizeCart(payload.items), destination: normalizeDestination(payload.destination) }
}

// The browser also sends back the total it showed: a price or a rate that changed meanwhile is told, never
// charged silently. That number is compared, not used.
export function normalizeCheckoutRequest (payload: unknown): CheckoutRequest {
  requireKeys(payload, ['items', 'destination', 'quote'], ['locale', 'terms_accepted', 'invoice_requested'])
  const { quote } = payload
  if (!object(quote) || Object.keys(quote).length !== 2 || typeof quote.policy_version !== 'string' || !VERSION.test(quote.policy_version) ||
    !Number.isSafeInteger(quote.total_minor) || quote.total_minor < 0 || quote.total_minor > MAX_ORDER_MINOR) throw new ShopError('invalid_quote')
  for (const box of [payload.terms_accepted, payload.invoice_requested]) if (box !== undefined && typeof box !== 'boolean') throw new ShopError('invalid_cart')
  return {
    ...normalizeQuoteRequest({ items: payload.items, destination: payload.destination }),
    quote: { policy_version: quote.policy_version, total_minor: quote.total_minor },
    // A language without texts is not an error: the shop's own is used.
    locale: supportedLocale(payload.locale),
    termsAccepted: payload.terms_accepted === true,
    invoiceRequested: payload.invoice_requested === true
  }
}

export function quoteOrder (catalog: Catalog, items: CartItem[], destination: Destination, orderId: string, now: number, locale: string): { snapshot: PricedSnapshot, totals: Totals } {
  const snapshot = buildOrderSnapshot(catalog, items, orderId, locale, now)
  const totals = calculateOrderTotals(snapshot, catalog.checkout.totalsPolicy, destination)
  return { snapshot: applyChargedPrices(snapshot, totals), totals }
}

// POST /api/commerce/quote: shipping, tax and total of a cart. Nothing is stored.
export async function handleQuote (request: Request, env: ShopEnv, catalog: Catalog): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed(['POST'])
  await requireSameOrigin(request, env, catalog.origin)
  requireOpenShop(env)
  const { items, destination } = normalizeQuoteRequest((await readJsonBody(request, 4096)).value)
  const { totals } = quoteOrder(catalog, items, destination, '', 0, catalog.defaultLocale)
  return jsonResponse({ quote: publicQuote(totals) })
}
