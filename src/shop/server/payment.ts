import type { Catalog, CheckoutSession, DeliveryDetails, OrderSnapshot, ShopEnv } from '../types.ts'
import { deliveryDetails } from './delivery.ts'
import { ShopError } from './http.ts'
import { paymentPageText, supportedLocale } from './messages.ts'
import { assertSession } from './orders.ts'
import { SESSION_ID, parseCheckoutSession, stripeRequest } from './stripe.ts'
import { writtenPostalCode } from './totals.ts'

// What Stripe is asked to charge, line by line. Everything comes from the stored order (and its postal code, which
// was checked against it), so repeating the request sends the same bytes and Stripe answers with the same page.
export interface PageOptions {
  postalCode?: string
  // Already known: Stripe shows it and does not ask for it.
  email?: string
  // Where whoever leaves the page goes; by default, to the cart.
  cancelUrl?: string
}

export function sessionForm (catalog: Catalog, snapshot: OrderSnapshot, origin: string, { postalCode = '', email, cancelUrl }: PageOptions = {}): URLSearchParams {
  const { totals, orderId } = snapshot
  const form = new URLSearchParams()
  const locale = supportedLocale(snapshot.locale)
  const labels = paymentPageText(locale ?? supportedLocale(catalog.defaultLocale))
  const back = (result: string) => `${origin}${catalog.returnPath}?commerce=${result}&order_id=${orderId}`
  form.set('mode', 'payment')
  form.set('locale', locale ?? 'auto')
  form.set('client_reference_id', orderId)
  for (const prefix of ['metadata', 'payment_intent_data[metadata]']) {
    form.set(`${prefix}[commerce_order_id]`, orderId)
    form.set(`${prefix}[purpose]`, 'order')
    // Two shops can share a Stripe account: each one receives the events of both.
    form.set(`${prefix}[commerce_shop]`, catalog.origin)
  }
  form.set('success_url', back('success'))
  form.set('cancel_url', cancelUrl ?? back('cancel'))
  if (email) form.set('customer_email', email)
  form.set('expires_at', String(snapshot.sessionExpiresAt))
  // Only the country the price was calculated for; its postal zone is checked again when the event arrives.
  form.set('shipping_address_collection[allowed_countries][0]', totals.destination.country)
  // A quote is one line with its total: Stripe has none for a discount or for something free.
  const { quote } = snapshot
  const lines = quote
    ? [{ name: `${labels.quote} ${quote.reference}`, amount: totals.totalMinor, quantity: 1, sku: '' }]
    : snapshot.items.map(item => ({ name: item.name, amount: item.unitAmountMinor, quantity: item.quantity, sku: item.sku ?? '' }))
  // Unit prices + shipping base + tax added to prices without it = the order's total.
  if (!quote && totals.addedTaxMinor > 0) lines.push({ name: labels.tax, amount: totals.addedTaxMinor, quantity: 1, sku: '' })
  lines.forEach(({ name, amount, quantity, sku }, index) => {
    const prefix = `line_items[${index}]`
    form.set(`${prefix}[price_data][currency]`, snapshot.currency)
    form.set(`${prefix}[price_data][unit_amount]`, String(amount))
    form.set(`${prefix}[price_data][product_data][name]`, name)
    if (sku) form.set(`${prefix}[price_data][product_data][metadata][sku]`, sku)
    form.set(`${prefix}[quantity]`, String(quantity))
  })
  if (!quote && totals.shippingBaseMinor > 0) {
    const prefix = 'shipping_options[0][shipping_rate_data]'
    form.set(`${prefix}[type]`, 'fixed_amount')
    form.set(`${prefix}[display_name]`, labels.shipping)
    form.set(`${prefix}[fixed_amount][amount]`, String(totals.shippingBaseMinor))
    form.set(`${prefix}[fixed_amount][currency]`, snapshot.currency)
  }
  const { phoneRequired, fields } = catalog.checkout
  const { country, exactPostalCode, idDocument } = totals.destination
  // Tax IDs are not asked here: they change the price, so the cart does it.
  if (phoneRequired) form.set('phone_number_collection[enabled]', 'true')
  // Why the phone is mandatory, and which postal code the price is for.
  const notes = [...(exactPostalCode ? [labels.postalNote.replace('{postal}', writtenPostalCode(country, postalCode))] : []), ...(phoneRequired ? [labels.phoneNote] : [])]
  if (notes.length) form.set('custom_text[shipping_address][message]', notes.join(' '))
  // The keys are the ones delivery.ts reads.
  fields.forEach((field, index) => {
    const prefix = `custom_fields[${index}]`
    const phone = field === 'recipient_phone'
    form.set(`${prefix}[key]`, phone ? 'recipientphone' : 'deliverynotes')
    form.set(`${prefix}[label][type]`, 'custom')
    form.set(`${prefix}[label][custom]`, phone ? labels.recipientPhone : labels.deliveryNotes)
    form.set(`${prefix}[type]`, 'text')
    form.set(`${prefix}[optional]`, 'true')
    form.set(`${prefix}[text][maximum_length]`, phone ? '40' : '255')
  })
  if (idDocument) {
    const prefix = `custom_fields[${fields.length}]`
    form.set(`${prefix}[key]`, 'iddocument')
    form.set(`${prefix}[label][type]`, 'custom')
    form.set(`${prefix}[label][custom]`, labels.idDocument)
    form.set(`${prefix}[type]`, 'text')
    form.set(`${prefix}[text][minimum_length]`, '8')
    form.set(`${prefix}[text][maximum_length]`, '20')
  }
  return form
}

export async function createSession (env: ShopEnv, catalog: Catalog, snapshot: OrderSnapshot, origin: string, options: PageOptions): Promise<CheckoutSession> {
  if (snapshot.totals.totalMinor !== snapshot.totalMinor) throw new ShopError('order_totals_unavailable', 503)
  const payload = await stripeRequest(env, '/checkout/sessions', {
    method: 'POST',
    form: sessionForm(catalog, snapshot, origin, options),
    // One order, one payment: two clicks or a retry after a cut get the same page.
    idempotencyKey: `commerce_${snapshot.orderId}`
  })
  const session = parseCheckoutSession(payload)
  if (session.sessionStatus === 'complete') throw new ShopError('payment_provider_invalid_response', 502)
  assertSession(session, snapshot, env.COMMERCE_ENV === 'live')
  return session
}

export async function retrieveSession (env: ShopEnv, sessionId: string): Promise<CheckoutSession & { deliveryDetails: DeliveryDetails | null }> {
  if (!SESSION_ID.test(sessionId)) throw new ShopError('invalid_session_id')
  const payload = await stripeRequest(env, `/checkout/sessions/${sessionId}`)
  const session = parseCheckoutSession(payload)
  if (session.id !== sessionId) throw new ShopError('payment_provider_invalid_response', 502)
  return { ...session, deliveryDetails: deliveryDetails(payload) }
}

// Closes a payment page so nobody can pay in it any more. False when Stripe refuses because it is no
// longer open: it was paid, or it had already expired.
export async function expireSession (env: ShopEnv, sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) throw new ShopError('invalid_session_id')
  try {
    return parseCheckoutSession(await stripeRequest(env, `/checkout/sessions/${sessionId}/expire`, { method: 'POST' })).sessionStatus === 'expired'
  } catch (error) {
    if (error instanceof ShopError && error.providerStatus === 400) return false
    throw error
  }
}
